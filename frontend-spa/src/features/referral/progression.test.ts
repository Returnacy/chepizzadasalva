import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { getPrizeProgression } from '../../lib/legacy-api-adapter';

// The progression request is shared with the customer page: without the
// option it must be exactly the request it always was.
let fetchMock: ReturnType<typeof vi.fn>;

function answer(body: unknown) {
  fetchMock = vi.fn(async () => ({
    ok: true,
    status: 200,
    statusText: '200',
    headers: new Headers({ 'Content-Type': 'application/json' }),
    json: async () => body,
  }));
  vi.stubGlobal('fetch', fetchMock);
}

beforeEach(() => localStorage.setItem('accessToken', 'access-1'));
afterEach(() => vi.unstubAllGlobals());

describe('getPrizeProgression', () => {
  it('without the option: no includeReferral parameter, no referralStatus passed through', async () => {
    answer({ stampsLastPrize: 0, stampsNextPrize: 15, referralStatus: 'pending' });
    const result = await getPrizeProgression('user-1');
    const url = new URL(String(fetchMock.mock.calls[0][0]), 'http://x');
    expect(url.pathname).toMatch(/\/api\/v1\/prizes\/progression$/);
    expect(url.searchParams.has('includeReferral')).toBe(false);
    expect(result).not.toHaveProperty('referralStatus');
  });

  it('with includeReferral: asks for it and passes the status through', async () => {
    answer({ stampsLastPrize: 0, stampsNextPrize: 15, referralStatus: 'rewarded' });
    const result = await getPrizeProgression('user-1', { includeReferral: true });
    const url = new URL(String(fetchMock.mock.calls[0][0]), 'http://x');
    expect(url.searchParams.get('includeReferral')).toBe('1');
    expect(url.searchParams.get('userId')).toBe('user-1');
    expect(result.referralStatus).toBe('rewarded');
  });
});
