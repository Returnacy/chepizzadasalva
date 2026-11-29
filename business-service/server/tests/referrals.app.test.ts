import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The real buildApp() — tenant gate, route registration, boot-time program
// load — with the three things that need infrastructure swapped out: the
// repository (container-path Prisma import), token verification (JWKS) and the
// /me backfill (user-service). The caller is chosen per request by a header.
const BRAND_ID = '11111111-2222-4333-8444-555555555555';
const BUSINESS_ID = '66666666-7777-4888-9999-000000000000';

const touched: string[] = [];
const referralTablesExist = vi.fn(async () => true);

function makeRepository() {
  const base: Record<string, unknown> = {
    brandId: BRAND_ID,
    getBrandBusinessIds: vi.fn(async () => [BUSINESS_ID]),
    isBusinessInBrand: vi.fn(async () => true),
    addStamps: vi.fn(async () => ({ count: 1 })),
    countValidStamps: vi.fn(async () => 1),
    getNextNonPromotionalPrize: vi.fn(async () => ({ id: 'prize-1', name: 'Prize', pointsRequired: 10 })),
    getLastNonPromotionalPrize: vi.fn(async () => null),
    getWalletScope: vi.fn(async () => 'BRAND'),
    referralTablesExist,
    findReferralCodeByUser: vi.fn(async () => ({ userId: 'customer-1', code: 'ABCDEFGH' })),
    markReferralRewarded: vi.fn(async () => null),
    findReferralByFriend: vi.fn(async () => ({ rewardedAt: null })),
  };
  // Records every referral method the app reaches for, at boot included.
  return new Proxy(base, {
    get(target, prop: string) {
      if (typeof prop === 'string' && /referral/i.test(prop)) touched.push(prop);
      return target[prop];
    },
  });
}

vi.mock('../src/plugins/prismaRepositoryPlugin.js', async () => {
  const { default: fp } = await import('fastify-plugin');
  return { default: fp(async (fastify: any) => fastify.decorate('repository', makeRepository())) };
});
vi.mock('../src/plugins/keycloakAuthPlugin.js', async () => {
  const { default: fp } = await import('fastify-plugin');
  return {
    default: fp(async (fastify: any) => {
      fastify.decorateRequest('auth', null);
      fastify.addHook('preHandler', async (request: any) => {
        request.auth = { sub: `sub-${request.headers['x-test-role']}`, azp: 'user-service' };
      });
    }),
  };
});
vi.mock('../src/plugins/userAuthPlugin.js', async () => {
  const { default: fp } = await import('fastify-plugin');
  return {
    default: fp(async (fastify: any) => {
      fastify.decorateRequest('userMemberships', undefined);
      fastify.decorateRequest('selfUserId', undefined);
      fastify.addHook('preHandler', async (request: any) => {
        const role = String(request.headers['x-test-role']);
        request.selfUserId = `${role}-1`;
        request.userMemberships = [{ brandId: BRAND_ID, businessId: null, roles: [role] }];
      });
    }),
  };
});
const updateMembershipCounters = vi.fn(async () => undefined);
vi.mock('../src/services/userServiceClient.js', () => ({
  UserServiceClient: class {
    updateMembershipCounters = updateMembershipCounters;
  },
}));
vi.mock('../src/services/tokenService.js', () => ({ TokenService: { fromEnv: vi.fn(() => ({})) } }));

const { buildApp } = await import('../src/app.js');

const PROGRAM = JSON.stringify({
  firstReward: 4,
  nextReward: 1,
  startsAt: new Date(Date.now() - 60_000).toISOString(),
  endsAt: new Date(Date.now() + 3_600_000).toISOString(),
});

let app: any;

async function boot(referralProgram?: string) {
  if (referralProgram === undefined) delete process.env.REFERRAL_PROGRAM;
  else process.env.REFERRAL_PROGRAM = referralProgram;
  app = await buildApp();
  await app.ready();
  return app;
}

const asCustomer = (url: string) => app.inject({ method: 'POST', url, headers: { 'x-test-role': 'user' }, payload: { code: 'ABCDEFGH' } });
const stamp = () =>
  app.inject({
    method: 'POST',
    url: '/api/v1/stamps/apply',
    headers: { 'x-test-role': 'staff' },
    payload: { userId: 'customer-1', businessId: BUSINESS_ID, stamps: 1 },
  });
const settle = () => new Promise((r) => setTimeout(r, 30));
const staffProgression = () =>
  app.inject({
    method: 'GET',
    url: `/api/v1/prizes/progression?userId=customer-1&businessId=${BUSINESS_ID}&includeReferral=1`,
    headers: { 'x-test-role': 'staff' },
  });

// Not registered at all. Through the gate that reads as any unknown URL: 404 for
// staff, 403 for a customer (the 404 route does not allow user access).
async function expectNoReferralRoutes() {
  for (const url of ['/api/v1/referrals/code', '/api/v1/referrals/claim']) {
    expect(app.hasRoute({ method: 'POST', url })).toBe(false);
    expect((await app.inject({ method: 'POST', url, headers: { 'x-test-role': 'staff' } })).statusCode).toBe(404);
    expect((await asCustomer(url)).statusCode).toBe(403);
  }
}

beforeEach(() => {
  touched.length = 0;
  referralTablesExist.mockReset();
  referralTablesExist.mockResolvedValue(true);
  updateMembershipCounters.mockClear();
});

afterEach(async () => {
  await app?.close();
  delete process.env.REFERRAL_PROGRAM;
});

describe('buildApp without REFERRAL_PROGRAM (every brand by default)', () => {
  it('referral routes are not registered and a stamp never reaches a referral method', async () => {
    await boot();
    await expectNoReferralRoutes();

    const res = await stamp();
    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(updateMembershipCounters).toHaveBeenCalledTimes(1));

    const progression = await staffProgression();
    expect(progression.statusCode).toBe(200);
    expect(progression.json()).toEqual({ stampsLastPrize: 0, stampsNextPrize: 10, nextPrizeName: 'Prize' });
    await settle();
    expect(touched).toEqual([]);
  });

  it('an invalid REFERRAL_PROGRAM behaves the same, without probing the DB', async () => {
    await boot('{"firstReward":4}');
    await expectNoReferralRoutes();
    expect((await stamp()).statusCode).toBe(200);
    await settle();
    expect(touched).toEqual([]);
  });
});

describe('buildApp with REFERRAL_PROGRAM', () => {
  it('tables missing: program off, no referral routes, stamps unaffected', async () => {
    referralTablesExist.mockResolvedValue(false);
    await boot(PROGRAM);
    await expectNoReferralRoutes();
    expect((await stamp()).statusCode).toBe(200);
    await settle();
    expect(touched).toEqual(['referralTablesExist']);
  });

  it('table probe failing: same as missing', async () => {
    referralTablesExist.mockRejectedValue(new Error('connection refused'));
    await boot(PROGRAM);
    await expectNoReferralRoutes();
    expect((await stamp()).statusCode).toBe(200);
  });

  it('tables present: customer routes pass the tenant gate, staff are refused, stamps check for a reward', async () => {
    await boot(PROGRAM);
    const res = await asCustomer('/api/v1/referrals/code');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ code: 'ABCDEFGH' });

    const asStaff = await app.inject({ method: 'POST', url: '/api/v1/referrals/code', headers: { 'x-test-role': 'staff' } });
    expect(asStaff.statusCode).toBe(403);

    expect((await stamp()).statusCode).toBe(200);
    await vi.waitFor(() => expect(touched).toContain('markReferralRewarded'));
  });
  it('claims over, rewards still open: program loads, routes answer 409, the stamp hook still looks', async () => {
    await boot(JSON.stringify({
      firstReward: 4,
      nextReward: 1,
      startsAt: new Date(Date.now() - 7_200_000).toISOString(),
      endsAt: new Date(Date.now() - 3_600_000).toISOString(),
      rewardUntil: new Date(Date.now() + 3_600_000).toISOString(),
    }));
    expect(app.hasRoute({ method: 'POST', url: '/api/v1/referrals/code' })).toBe(true);
    const res = await asCustomer('/api/v1/referrals/claim');
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'REFERRAL_PROGRAM_CLOSED' });
    expect((await stamp()).statusCode).toBe(200);
    await vi.waitFor(() => expect(touched).toContain('markReferralRewarded'));

    // The scan screen still learns the customer is an unpaid invitee.
    expect((await staffProgression()).json()).toMatchObject({ referralStatus: 'pending' });
  });

  it('rewardUntil before endsAt: the whole config is invalid, program off', async () => {
    await boot(JSON.stringify({
      firstReward: 4,
      nextReward: 1,
      startsAt: new Date(Date.now() - 60_000).toISOString(),
      endsAt: new Date(Date.now() + 3_600_000).toISOString(),
      rewardUntil: new Date(Date.now() + 60_000).toISOString(),
    }));
    await expectNoReferralRoutes();
    expect((await stamp()).statusCode).toBe(200);
    await settle();
    expect(touched).toEqual([]);
  });
});
