import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

// import.meta.env is inlined at build time; the feature reads it through buildEnv().
const { env } = vi.hoisted(() => ({ env: {} as Record<string, string> }));
vi.mock('../../lib/build-env', () => ({ buildEnv: () => env }));

const api = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  registerUser: vi.fn(),
}));
vi.mock('../../lib/legacy-api-adapter', () => api);

import {
  captureInviteFromUrl,
  claimPendingInvite,
  getReferralCopy,
  hasPendingInvite,
  inviteLink,
  markInviteRegistered,
} from './referral';
import { ReferralCard } from './ReferralCard';
import { AuthProvider, useAuth } from '../../hooks/use-auth';
import { queryClient } from '../../lib/queryClient';

const ENABLED = { VITE_REFERRAL_ENABLED: 'true', VITE_REFERRAL_LINK_LABEL: 'Invita', VITE_REFERRAL_LINK_DESCRIPTION: 'Riga sotto' };

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply[]>;
let fetchMock: ReturnType<typeof vi.fn>;

function installFetch() {
  fetchMock = vi.fn(async (url: string) => {
    const path = Object.keys(replies).find((p) => String(url).endsWith(p));
    const next = path ? replies[path].shift() : undefined;
    if (!next) throw new Error(`unexpected fetch ${url}`);
    return {
      ok: next.status >= 200 && next.status < 300,
      status: next.status,
      statusText: String(next.status),
      headers: new Headers({ 'Content-Type': 'application/json' }),
      json: async () => next.body ?? {},
    };
  });
  vi.stubGlobal('fetch', fetchMock);
}

function setEnv(values: Record<string, string>) {
  for (const key of Object.keys(env)) delete env[key];
  Object.assign(env, values);
}

function storageValues(): string[] {
  const out: string[] = [];
  for (let i = 0; i < sessionStorage.length; i++) out.push(sessionStorage.getItem(sessionStorage.key(i)!) ?? '');
  return out;
}

beforeEach(() => {
  setEnv({});
  sessionStorage.clear();
  localStorage.clear();
  localStorage.setItem('accessToken', 'access-1');
  replies = {};
  installFetch();
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('without VITE_REFERRAL_ENABLED=true (every brand by default)', () => {
  it('does not capture ?invite=, keeps the URL, stores nothing and sends nothing', async () => {
    for (const values of [{}, { VITE_REFERRAL_ENABLED: 'false', VITE_REFERRAL_LINK_LABEL: 'Invita' }] as Record<string, string>[]) {
      setEnv(values);
      window.history.replaceState({}, '', '/auth?invite=ABCDEFGH');
      captureInviteFromUrl();
      expect(window.location.search).toBe('?invite=ABCDEFGH');
      expect(storageValues()).toEqual([]);
      expect(hasPendingInvite()).toBe(false);
      expect(getReferralCopy()).toBeNull();

      markInviteRegistered();
      await claimPendingInvite();
      expect(fetchMock).not.toHaveBeenCalled();
    }
  });

  it('ignores an invite stored by an earlier build', async () => {
    sessionStorage.setItem('pendingInvite', JSON.stringify({ code: 'ABCDEFGH', at: Date.now(), registered: true }));
    await claimPendingInvite();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('with VITE_REFERRAL_ENABLED=true', () => {
  beforeEach(() => setEnv(ENABLED));

  it('captures ?invite= before render and takes only it out of the address bar', () => {
    window.history.replaceState({}, '', '/auth?foo=1&invite=abcdefgh#x');
    captureInviteFromUrl();
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/auth?foo=1#x');
    expect(hasPendingInvite()).toBe(true);
    expect(JSON.parse(sessionStorage.getItem('pendingInvite')!)).toMatchObject({ code: 'ABCDEFGH' });
  });

  it('ignores a malformed code', () => {
    window.history.replaceState({}, '', '/auth?invite=<script>');
    captureInviteFromUrl();
    expect(hasPendingInvite()).toBe(false);
    expect(window.location.search).toBe('?invite=%3Cscript%3E');
  });

  it('a pending invite without a registration (plain login) is never claimed', async () => {
    window.history.replaceState({}, '', '/auth?invite=ABCDEFGH');
    captureInviteFromUrl();
    await claimPendingInvite();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(hasPendingInvite()).toBe(true);
  });

  it('after a registration, claims once with the stored code', async () => {
    replies['/api/v1/referrals/claim'] = [{ status: 200, body: { claimed: true } }];
    window.history.replaceState({}, '', '/auth?invite=ABCDEFGH');
    captureInviteFromUrl();
    markInviteRegistered();

    await claimPendingInvite();
    await claimPendingInvite();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as any[];
    expect(String(url)).toMatch(/\/api\/v1\/referrals\/claim$/);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ code: 'ABCDEFGH' });
    expect(hasPendingInvite()).toBe(false);
  });

  it('a refused claim is silent and not retried', async () => {
    replies['/api/v1/referrals/claim'] = [{ status: 409, body: { error: 'ALREADY_CUSTOMER' } }];
    sessionStorage.setItem('pendingInvite', JSON.stringify({ code: 'ABCDEFGH', at: Date.now(), registered: true }));
    await expect(claimPendingInvite()).resolves.toBeUndefined();
    await claimPendingInvite();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the invite until the server answers: a claim cut off by the redirect after registration is sent again', async () => {
    sessionStorage.setItem('pendingInvite', JSON.stringify({ code: 'ABCDEFGH', at: Date.now(), registered: true }));
    let cutOff!: (e: Error) => void;
    fetchMock.mockImplementationOnce(() => new Promise((_, reject) => { cutOff = reject; }));

    // The customer page mounts (soft navigation) and claims; it re-renders meanwhile.
    const first = claimPendingInvite();
    void claimPendingInvite();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // The hard redirect lands now, mid-request: the next page load must still find the invite.
    expect(JSON.parse(sessionStorage.getItem('pendingInvite')!).registered).toBe(true);
    cutOff(new DOMException('The user aborted a request.', 'AbortError'));
    await first;
    expect(hasPendingInvite()).toBe(true);

    // Next page load: a 5xx is not an answer either; the next 2xx drops it.
    replies['/api/v1/referrals/claim'] = [{ status: 503 }, { status: 200, body: { claimed: true } }];
    await claimPendingInvite();
    expect(hasPendingInvite()).toBe(true);
    await claimPendingInvite();
    expect(hasPendingInvite()).toBe(false);
    await claimPendingInvite();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('forgets an invite older than a day', async () => {
    sessionStorage.setItem('pendingInvite', JSON.stringify({ code: 'ABCDEFGH', at: Date.now() - 25 * 60 * 60 * 1000, registered: true }));
    expect(hasPendingInvite()).toBe(false);
    await claimPendingInvite();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the link is this SPA's own origin + /auth?invite=", () => {
    expect(inviteLink('ABCDEFGH')).toBe(`${window.location.origin}/auth?invite=ABCDEFGH`);
  });
});

describe('AuthProvider marks the invite on registration only', () => {
  const USER = { id: 'user-1', profile: { name: 'Mario' }, memberships: [] };
  let auth: ReturnType<typeof useAuth>;
  function Probe() {
    auth = useAuth();
    return null;
  }

  async function mount() {
    render(
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(auth.isLoading).toBe(false));
    // The hard redirect after auth is a setTimeout; not run here.
    vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => 0) as any);
  }

  beforeEach(() => {
    setEnv(ENABLED);
    queryClient.clear();
    api.getCurrentUser.mockResolvedValue(null);
    api.login.mockResolvedValue(USER);
    api.registerUser.mockResolvedValue(USER);
    sessionStorage.setItem('pendingInvite', JSON.stringify({ code: 'ABCDEFGH', at: Date.now() }));
  });

  it('login: the invite stays unclaimable', async () => {
    await mount();
    await act(async () => {
      await auth.loginMutation.mutateAsync({ authType: 'password', email: 'a@example.com', password: 'x' } as any);
    });
    expect(JSON.parse(sessionStorage.getItem('pendingInvite')!).registered).toBeUndefined();
  });

  it('registration: the invite becomes claimable', async () => {
    await mount();
    await act(async () => {
      await auth.registerMutation.mutateAsync({
        authType: 'password',
        email: 'a@example.com',
        password: 'x',
        acceptedTermsAndConditions: true,
        acceptedPrivacyPolicy: true,
      } as any);
    });
    expect(JSON.parse(sessionStorage.getItem('pendingInvite')!).registered).toBe(true);
  });
});

describe('ReferralCard', () => {
  function renderCard() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <ReferralCard copy={{ label: 'Invita', description: 'Riga sotto' }} />
      </QueryClientProvider>,
    );
  }

  it("shows the customer's link and copies it", async () => {
    replies['/api/v1/referrals/code'] = [{ status: 200, body: { code: 'ABCDEFGH' } }];
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });

    const page = renderCard();
    const link = await page.findByTestId('referral-link');
    expect(link.textContent).toBe(`${window.location.origin}/auth?invite=ABCDEFGH`);
    expect(page.getByText('Invita')).toBeTruthy();
    expect(page.getByText('Riga sotto')).toBeTruthy();

    page.getByText('Copia link').click();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/auth?invite=ABCDEFGH`));
    const [, init] = fetchMock.mock.calls[0] as any[];
    expect(init.method).toBe('POST');
  });

  it('offers native share only where the browser has it', async () => {
    replies['/api/v1/referrals/code'] = [{ status: 200, body: { code: 'ABCDEFGH' } }];
    const share = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, share });
    const page = renderCard();
    (await page.findByText('Condividi')).click();
    await waitFor(() => expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: `${window.location.origin}/auth?invite=ABCDEFGH` })));
  });

  it('renders nothing when the server refuses (program closed, staff, no program)', async () => {
    replies['/api/v1/referrals/code'] = [{ status: 409, body: { error: 'REFERRAL_PROGRAM_CLOSED' } }];
    const page = renderCard();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(page.container.innerHTML).toBe('');
  });
});
