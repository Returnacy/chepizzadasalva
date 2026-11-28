import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { QueryClientProvider } from '@tanstack/react-query';

const api = vi.hoisted(() => ({
  getCurrentUser: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  registerUser: vi.fn(),
}));
vi.mock('../lib/legacy-api-adapter', () => api);

// A fixed tenant, so a membership in it gives the user a role.
vi.mock('../lib/authz', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/authz')>()),
  getTenantContext: () => ({ businessId: 'business-1', brandId: null }),
}));

import { AuthProvider, useAuth } from './use-auth';
import { queryClient } from '../lib/queryClient';
import { HandoffProvider } from '../features/handoff/HandoffProvider';
import { clearPendingHandoff, resetHandoffInFlight, takeDeferredAuthRedirect } from '../features/handoff/handoff';

const USER = { id: 'user-1', profile: { name: 'Mario' }, memberships: [] };

let auth: ReturnType<typeof useAuth>;
function Probe() {
  auth = useAuth();
  return null;
}

// Returns the setTimeout calls made while logging in (timers are not run).
async function logIn(withHandoffProvider = false) {
  render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        {withHandoffProvider ? (
          <HandoffProvider>
            <Probe />
          </HandoffProvider>
        ) : (
          <Probe />
        )}
      </AuthProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(auth.isLoading).toBe(false));
  const timers = vi.spyOn(globalThis, 'setTimeout').mockImplementation((() => 0) as any);
  await act(async () => {
    await auth.loginMutation.mutateAsync({ authType: 'password', email: 'a@example.com', password: 'x' } as any);
  });
  const redirects = timers.mock.calls.filter((c: any[]) => c[1] === 500);
  timers.mockRestore();
  return redirects;
}


beforeEach(() => {
  clearPendingHandoff();
  takeDeferredAuthRedirect();
  resetHandoffInFlight();
  sessionStorage.clear();
  queryClient.clear();
  api.getCurrentUser.mockResolvedValue(null);
  api.login.mockResolvedValue(USER);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('AuthProvider — redirect after login', () => {
  it('redirects to the role page when no handoff is pending', async () => {
    // The hard redirect after login is a setTimeout(…, 500) assigning location.href.
    expect(await logIn()).toHaveLength(1);
  });

  it('leaves the page to the handoff when one is pending', async () => {
    sessionStorage.setItem('pendingHandoff', JSON.stringify({ target: 'promo-site', at: Date.now() }));
    expect(await logIn()).toHaveLength(0);
    expect(auth.user).toMatchObject({ id: 'user-1' });
  });
});

describe('AuthProvider + HandoffProvider — fresh login with a pending handoff', () => {
  const ACCEPTED = { termsOfService: true, privacyPolicy: true };
  const STAFF = { ...USER, userAgreement: ACCEPTED, memberships: [{ businessId: 'business-1', role: 'STAFF' }] };
  const CUSTOMER = { ...USER, userAgreement: ACCEPTED, memberships: [{ businessId: 'business-1', role: 'USER' }] };

  // The handoff endpoint answers `status` once; anything else is unexpected.
  function handoffReplies(status: number, body: unknown) {
    const fetchMock = vi.fn(async (url: string) => {
      if (!String(url).endsWith('/api/v1/auth/handoff')) throw new Error(`unexpected fetch ${url}`);
      return {
        ok: status >= 200 && status < 300,
        status,
        statusText: String(status),
        headers: new Headers({ 'Content-Type': 'application/json' }),
        json: async () => body,
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  let submitted: number;
  beforeEach(() => {
    localStorage.setItem('accessToken', 'access-1');
    sessionStorage.setItem('pendingHandoff', JSON.stringify({ target: 'promo-site', at: Date.now() }));
    window.history.replaceState({}, '', '/');
    submitted = 0;
    vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {
      submitted++;
    });
  });

  it('staff: a failed handoff still lands on their role page', async () => {
    api.login.mockResolvedValue(STAFF);
    const fetchMock = handoffReplies(404, { error: 'UNKNOWN_HANDOFF_TARGET' });
    expect(await logIn(true)).toHaveLength(0);
    await waitFor(() => expect(window.location.pathname).toBe('/scan-qr'));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(submitted).toBe(0);
  });

  it('customer: a failed handoff leaves them on the customer page', async () => {
    api.login.mockResolvedValue(CUSTOMER);
    const fetchMock = handoffReplies(403, { error: 'FORBIDDEN' });
    const historyLength = window.history.length;
    expect(await logIn(true)).toHaveLength(0);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(window.location.pathname).toBe('/');
    expect(window.history.length).toBe(historyLength);
    expect(submitted).toBe(0);
  });

  it('staff: a successful handoff leaves the page, no redirect of its own', async () => {
    api.login.mockResolvedValue(STAFF);
    handoffReplies(200, { token: 'tok', expiresIn: 60, url: 'https://promo.example.com/handoff' });
    expect(await logIn(true)).toHaveLength(0);
    await waitFor(() => expect(submitted).toBe(1));
    await act(async () => {});
    expect(window.location.pathname).toBe('/');
  });
});
