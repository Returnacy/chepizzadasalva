/**
 * Invite links: a customer shares <this SPA's origin>/auth?invite=<CODE>; a
 * friend who REGISTERS from it is linked to them, and the business-service
 * rewards the inviter when the friend gets a first stamp at the counter.
 *
 * Off unless the build sets VITE_REFERRAL_ENABLED=true: no capture of
 * ?invite=, no card, no request. The program window and the rewards live on the
 * business-service (REFERRAL_PROGRAM); outside it the server refuses and the
 * card simply does not show. Card wording comes from the build env
 * (VITE_REFERRAL_LINK_LABEL / _DESCRIPTION), never from this repo.
 *
 * The code is kept in sessionStorage from the first page load: the way to
 * "registered" passes through full-page redirects that drop the query string
 * (ProtectedRoute → /auth, the hard redirect after registration). The claim is
 * sent after a registration in this tab, until the server answers — a plain
 * login never claims.
 */
import { buildEnv } from '../../lib/build-env';
import { businessHttp } from '../../lib/servicesHttp';

export const INVITE_PARAM = 'invite';
const CODE_PATTERN = /^[A-Z0-9]{4,16}$/;
const STORAGE_KEY = 'pendingInvite';
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

function envValue(name: string): string {
  const raw = buildEnv()[name];
  return typeof raw === 'string' ? raw.trim() : '';
}

export function isReferralEnabled(): boolean {
  return envValue('VITE_REFERRAL_ENABLED') === 'true';
}

export type ReferralCopy = { label: string; description: string };

/** Card text for this brand; null (no card) unless enabled and labelled. */
export function getReferralCopy(): ReferralCopy | null {
  const label = envValue('VITE_REFERRAL_LINK_LABEL');
  if (!isReferralEnabled() || !label) return null;
  return { label, description: envValue('VITE_REFERRAL_LINK_DESCRIPTION') };
}

export function inviteLink(code: string): string {
  return `${window.location.origin}/auth?${INVITE_PARAM}=${encodeURIComponent(code)}`;
}

// --- pending invite ------------------------------------------------------------

type Pending = { code: string; at: number; registered?: boolean };

// Used only when sessionStorage is unavailable (some private modes): the
// invite then survives in-app navigation, not a reload.
let memoryPending: Pending | null = null;

function writePending(pending: Pending | null): void {
  memoryPending = pending;
  try {
    if (pending) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(pending));
    else sessionStorage.removeItem(STORAGE_KEY);
  } catch {}
}

function readPending(now: number = Date.now()): Pending | null {
  let pending: Pending | null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    const valid = typeof parsed?.code === 'string' && CODE_PATTERN.test(parsed.code) && typeof parsed?.at === 'number';
    pending = valid ? parsed : null;
  } catch {
    pending = memoryPending;
  }
  if (pending && (now - pending.at > PENDING_TTL_MS || now < pending.at)) {
    writePending(null);
    return null;
  }
  return pending;
}

/**
 * Reads ?invite=<code> from the current URL, remembers it, and takes it out of
 * the address bar. Called once, before the first render (main.tsx).
 */
export function captureInviteFromUrl(): void {
  if (!isReferralEnabled()) return;
  const params = new URLSearchParams(window.location.search);
  const code = (params.get(INVITE_PARAM) ?? '').trim().toUpperCase();
  if (!CODE_PATTERN.test(code)) return;
  writePending({ code, at: Date.now() });
  params.delete(INVITE_PARAM);
  const query = params.toString();
  try {
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + (query ? `?${query}` : '') + window.location.hash,
    );
  } catch {}
}

export function hasPendingInvite(): boolean {
  return isReferralEnabled() && readPending() !== null;
}

/** A registration just succeeded in this tab: the pending invite may be claimed. */
export function markInviteRegistered(): void {
  if (!isReferralEnabled()) return;
  const pending = readPending();
  if (pending) writePending({ ...pending, registered: true });
}

let claiming = false;

/**
 * Sends the claim for an invite pending since a registration. The customer
 * page first mounts BEFORE the hard redirect after registration, which cuts
 * the request off; so the invite is dropped only once the server answered
 * (2xx, or a refusal: closed program, code unknown, already claimed) and a
 * request with no answer (network, the redirect) or a 5xx is sent again on the
 * next mount. The server's 409 ALREADY_CLAIMED makes a repeat harmless.
 * Failures are silent.
 */
export async function claimPendingInvite(): Promise<void> {
  if (!isReferralEnabled() || claiming) return;
  const pending = readPending();
  if (!pending?.registered) return;
  claiming = true;
  try {
    await businessHttp.post('/api/v1/referrals/claim', { code: pending.code });
    writePending(null);
  } catch (e: any) {
    if (typeof e?.status === 'number' && e.status < 500) writePending(null);
  } finally {
    claiming = false;
  }
}

/**
 * What the staff scan screen shows for a customer who signed up through an
 * invite: 'pending' = their first stamp still rewards the inviter (the welcome
 * stamp is due), 'rewarded' = already done. Comes with the prize progression
 * the screen loads anyway (getPrizeProgression, includeReferral).
 */
export type ScanReferralStatus = 'pending' | 'rewarded';

/** The signed-in customer's own code (created on first ask). */
export async function fetchMyInviteCode(): Promise<string> {
  const res = await businessHttp.post<{ code?: unknown }>('/api/v1/referrals/code');
  if (typeof res?.code !== 'string' || !CODE_PATTERN.test(res.code)) throw new Error('Invalid referral code response');
  return res.code;
}
