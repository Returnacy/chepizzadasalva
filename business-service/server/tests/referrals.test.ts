import { describe, it, expect, beforeEach, vi } from 'vitest';
import Fastify from 'fastify';

const updateMembershipCounters = vi.fn();
vi.mock('../src/services/userServiceClient.js', () => ({
  UserServiceClient: class {
    updateMembershipCounters = updateMembershipCounters;
  },
}));
vi.mock('../src/services/tokenService.js', () => ({
  TokenService: { fromEnv: vi.fn(() => ({})) },
}));

const { parseReferralProgram, isReferralProgramOpen, isReferralRewardOpen } = await import('../src/referrals/program.js');
const { registerReferralRoutes, newReferralCode } = await import('../src/routes/referrals.routes.js');
const { registerStampsRoutes } = await import('../src/routes/stamps.routes.js');
const { registerPrizesRoutes } = await import('../src/routes/prizes.routes.js');

const BRAND_ID = 'brand-1';
const BUSINESS_ID = 'business-1';
const PRIZE = { id: 'prize-1', name: 'Prize', pointsRequired: 15 };
const NOW = Date.now();
const HOUR = 60 * 60_000;
const OPEN = {
  firstReward: 4,
  nextReward: 1,
  startsAt: new Date(NOW - 60_000),
  endsAt: new Date(NOW + HOUR),
  rewardUntil: new Date(NOW + HOUR),
};
// Claims over, rewards still payable.
const REWARDS_ONLY = { ...OPEN, startsAt: new Date(NOW - 2 * HOUR), endsAt: new Date(NOW - HOUR), rewardUntil: new Date(NOW + HOUR) };
// Both over.
const CLOSED = { ...OPEN, startsAt: new Date(NOW - 3 * HOUR), endsAt: new Date(NOW - 2 * HOUR), rewardUntil: new Date(NOW - HOUR) };

const uniqueViolation = () => Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });

function makeRepository(overrides: Record<string, unknown> = {}) {
  return {
    brandId: BRAND_ID,
    getBrandBusinessIds: vi.fn(async () => [BUSINESS_ID]),
    isBusinessInBrand: vi.fn(async () => true),
    addStamps: vi.fn(async () => ({ count: 0 })),
    countValidStamps: vi.fn(async () => 3),
    getNextNonPromotionalPrize: vi.fn(async () => PRIZE),
    getLastNonPromotionalPrize: vi.fn(async () => null),
    createCoupon: vi.fn(),
    listStamps: vi.fn(async () => []),
    redeemStamps: vi.fn(async () => ({ count: 0 })),
    getWalletScope: vi.fn(async () => 'BRAND'),
    findReferralCodeByUser: vi.fn(async () => null),
    findReferralCode: vi.fn(async () => null),
    createReferralCode: vi.fn(async (userId: string, code: string) => ({ userId, code })),
    findReferralByFriend: vi.fn(async () => null),
    hasAnyStampInBrand: vi.fn(async () => false),
    createReferral: vi.fn(async () => ({ id: 'referral-1' })),
    markReferralRewarded: vi.fn(async () => null),
    ...overrides,
  };
}

type Caller = { selfUserId?: string; roles?: string[] };

// The global gate and the /me backfill are app.ts's job; here the caller is
// whatever the test says it is.
function buildReferralApp(repository: ReturnType<typeof makeRepository>, program: any, caller: Caller) {
  const app = Fastify();
  app.decorate('repository', repository as any);
  app.addHook('preHandler', async (request: any) => {
    request.selfUserId = caller.selfUserId;
    request.userMemberships = [{ brandId: BRAND_ID, businessId: null, roles: caller.roles ?? ['user'] }];
  });
  registerReferralRoutes(app, program);
  return app;
}

const FRIEND: Caller = { selfUserId: 'friend-1' };

describe('parseReferralProgram', () => {
  const valid = { firstReward: 4, nextReward: 1, startsAt: '2026-12-01T00:00:00Z', endsAt: '2027-01-07T00:00:00Z' };
  const log = { warn: vi.fn() };

  it('parses a configuration without rewardUntil: rewards end with claims', () => {
    expect(parseReferralProgram(JSON.stringify(valid), log)).toEqual({
      firstReward: 4,
      nextReward: 1,
      startsAt: new Date('2026-12-01T00:00:00Z'),
      endsAt: new Date('2027-01-07T00:00:00Z'),
      rewardUntil: new Date('2027-01-07T00:00:00Z'),
    });
  });

  it('parses a later rewardUntil, and one equal to endsAt', () => {
    expect(parseReferralProgram(JSON.stringify({ ...valid, rewardUntil: '2027-02-01T00:00:00+01:00' }), log)?.rewardUntil)
      .toEqual(new Date('2027-01-31T23:00:00Z'));
    expect(parseReferralProgram(JSON.stringify({ ...valid, rewardUntil: valid.endsAt }), log)?.rewardUntil)
      .toEqual(new Date(valid.endsAt));
  });

  it('is off, silently, when unset or blank', () => {
    log.warn.mockClear();
    expect(parseReferralProgram(undefined, log)).toBeNull();
    expect(parseReferralProgram('  ', log)).toBeNull();
    expect(log.warn).not.toHaveBeenCalled();
  });

  it.each([
    ['not JSON', '{firstReward:4'],
    ['an array', '[]'],
    ['a missing reward', JSON.stringify({ ...valid, nextReward: undefined })],
    ['a fractional reward', JSON.stringify({ ...valid, firstReward: 1.5 })],
    ['a reward as a string', JSON.stringify({ ...valid, firstReward: '4' })],
    ['a zero reward', JSON.stringify({ ...valid, nextReward: 0 })],
    ['a reward above the apply limit', JSON.stringify({ ...valid, firstReward: 201 })],
    ['a missing window end', JSON.stringify({ ...valid, endsAt: undefined })],
    ['an invalid date', JSON.stringify({ ...valid, startsAt: 'tomorrow' })],
    ['a window that ends before it starts', JSON.stringify({ ...valid, startsAt: valid.endsAt, endsAt: valid.startsAt })],
    ['a rewardUntil before endsAt', JSON.stringify({ ...valid, rewardUntil: '2027-01-06T23:59:59Z' })],
    ['a rewardUntil that is not a date', JSON.stringify({ ...valid, rewardUntil: 'later' })],
    ['a null rewardUntil', JSON.stringify({ ...valid, rewardUntil: null })],
    ['a numeric rewardUntil', JSON.stringify({ ...valid, rewardUntil: 1798675200000 })],
  ])('fails closed on %s, with a warning', (_label, raw) => {
    log.warn.mockClear();
    expect(parseReferralProgram(raw, log)).toBeNull();
    expect(log.warn).toHaveBeenCalledTimes(1);
  });

  it('the window is [startsAt, endsAt)', () => {
    const program = parseReferralProgram(JSON.stringify(valid))!;
    expect(isReferralProgramOpen(program, new Date('2026-11-30T23:59:59Z'))).toBe(false);
    expect(isReferralProgramOpen(program, new Date('2026-12-01T00:00:00Z'))).toBe(true);
    expect(isReferralProgramOpen(program, new Date('2027-01-06T23:59:59Z'))).toBe(true);
    expect(isReferralProgramOpen(program, new Date('2027-01-07T00:00:00Z'))).toBe(false);
  });

  it('the reward window is [startsAt, rewardUntil)', () => {
    const program = parseReferralProgram(JSON.stringify({ ...valid, endsAt: '2026-12-02T00:00:00Z', rewardUntil: '2027-01-07T00:00:00Z' }))!;
    expect(isReferralRewardOpen(program, new Date('2026-11-30T23:59:59Z'))).toBe(false);
    expect(isReferralProgramOpen(program, new Date('2026-12-02T00:00:00Z'))).toBe(false);
    expect(isReferralRewardOpen(program, new Date('2026-12-02T00:00:00Z'))).toBe(true);
    expect(isReferralRewardOpen(program, new Date('2027-01-06T23:59:59Z'))).toBe(true);
    expect(isReferralRewardOpen(program, new Date('2027-01-07T00:00:00Z'))).toBe(false);
  });
});

describe('newReferralCode', () => {
  it('is 8 unambiguous characters', () => {
    for (let i = 0; i < 200; i++) expect(newReferralCode()).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
  });
});

describe('referral routes', () => {
  it('are not registered without a program', async () => {
    const repository = makeRepository();
    const app = buildReferralApp(repository, null, FRIEND);
    for (const url of ['/api/v1/referrals/code', '/api/v1/referrals/claim']) {
      const res = await app.inject({ method: 'POST', url, payload: { code: 'ABCDEFGH' } });
      expect(res.statusCode).toBe(404);
    }
  });

  it('refuse staff, and callers the backfill did not identify', async () => {
    const repository = makeRepository();
    for (const caller of [{ selfUserId: 'staff-1', roles: ['staff'] }, { selfUserId: 'admin-1', roles: ['admin'] }, {}]) {
      const app = buildReferralApp(repository, OPEN, caller);
      for (const url of ['/api/v1/referrals/code', '/api/v1/referrals/claim']) {
        const res = await app.inject({ method: 'POST', url, payload: { code: 'ABCDEFGH' } });
        expect(res.statusCode).toBe(403);
      }
    }
    expect(repository.findReferralCodeByUser).not.toHaveBeenCalled();
    expect(repository.createReferral).not.toHaveBeenCalled();
  });

  it('refuse everything after endsAt, also while rewards are still payable', async () => {
    for (const program of [REWARDS_ONLY, CLOSED]) {
      const repository = makeRepository();
      const app = buildReferralApp(repository, program, FRIEND);
      for (const url of ['/api/v1/referrals/code', '/api/v1/referrals/claim']) {
        const res = await app.inject({ method: 'POST', url, payload: { code: 'ABCDEFGH' } });
        expect(res.statusCode).toBe(409);
        expect(res.json()).toEqual({ error: 'REFERRAL_PROGRAM_CLOSED' });
      }
      expect(repository.findReferralCodeByUser).not.toHaveBeenCalled();
      expect(repository.createReferralCode).not.toHaveBeenCalled();
      expect(repository.createReferral).not.toHaveBeenCalled();
    }
  });

  describe('POST /api/v1/referrals/code', () => {
    it("returns the caller's existing code", async () => {
      const repository = makeRepository({ findReferralCodeByUser: vi.fn(async () => ({ userId: 'friend-1', code: 'EXIST123' })) });
      const res = await buildReferralApp(repository, OPEN, FRIEND).inject({ method: 'POST', url: '/api/v1/referrals/code' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ code: 'EXIST123' });
      expect(repository.findReferralCodeByUser).toHaveBeenCalledWith('friend-1');
      expect(repository.createReferralCode).not.toHaveBeenCalled();
    });

    it('creates one on first ask, for the caller', async () => {
      const repository = makeRepository();
      const res = await buildReferralApp(repository, OPEN, FRIEND).inject({
        method: 'POST',
        url: '/api/v1/referrals/code',
        payload: { userId: 'someone-else' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
      expect(repository.createReferralCode).toHaveBeenCalledWith('friend-1', res.json().code);
    });

    it('retries with a new code when one is taken', async () => {
      const createReferralCode = vi.fn()
        .mockRejectedValueOnce(uniqueViolation())
        .mockImplementation(async (userId: string, code: string) => ({ userId, code }));
      const repository = makeRepository({ createReferralCode });
      const res = await buildReferralApp(repository, OPEN, FRIEND).inject({ method: 'POST', url: '/api/v1/referrals/code' });
      expect(res.statusCode).toBe(200);
      expect(createReferralCode).toHaveBeenCalledTimes(2);
    });

    it("returns the row a concurrent first ask created", async () => {
      const findReferralCodeByUser = vi.fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValue({ userId: 'friend-1', code: 'RACE2345' });
      const repository = makeRepository({ findReferralCodeByUser, createReferralCode: vi.fn().mockRejectedValue(uniqueViolation()) });
      const res = await buildReferralApp(repository, OPEN, FRIEND).inject({ method: 'POST', url: '/api/v1/referrals/code' });
      expect(res.json()).toEqual({ code: 'RACE2345' });
    });
  });

  describe('POST /api/v1/referrals/claim', () => {
    const claim = (repository: ReturnType<typeof makeRepository>, payload: unknown, caller: Caller = FRIEND) =>
      buildReferralApp(repository, OPEN, caller).inject({ method: 'POST', url: '/api/v1/referrals/claim', payload: payload as any });
    const INVITER_CODE = { userId: 'inviter-1', code: 'ABCDEFGH' };

    it('links the caller to the inviter, whatever user id the body names', async () => {
      const repository = makeRepository({ findReferralCode: vi.fn(async () => INVITER_CODE) });
      const res = await claim(repository, { code: ' abcdefgh ', userId: 'someone-else', friendUserId: 'someone-else' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ claimed: true });
      expect(repository.findReferralCode).toHaveBeenCalledWith('ABCDEFGH');
      expect(repository.createReferral).toHaveBeenCalledWith({ code: 'ABCDEFGH', inviterUserId: 'inviter-1', friendUserId: 'friend-1' });
    });

    it('rejects a malformed code without a lookup', async () => {
      const repository = makeRepository();
      for (const payload of [{}, { code: '' }, { code: 'ab' }, { code: 'ABC-1234' }, { code: 42 }]) {
        const res = await claim(repository, payload);
        expect(res.statusCode).toBe(400);
      }
      expect(repository.findReferralCode).not.toHaveBeenCalled();
    });

    it('rejects an unknown code', async () => {
      const res = await claim(makeRepository(), { code: 'ABCDEFGH' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: 'REFERRAL_CODE_NOT_FOUND' });
    });

    it('rejects inviting yourself', async () => {
      const repository = makeRepository({ findReferralCode: vi.fn(async () => INVITER_CODE) });
      const res = await claim(repository, { code: 'ABCDEFGH' }, { selfUserId: 'inviter-1' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'SELF_REFERRAL' });
      expect(repository.createReferral).not.toHaveBeenCalled();
    });

    it('rejects a friend who already claimed a code', async () => {
      const repository = makeRepository({
        findReferralCode: vi.fn(async () => INVITER_CODE),
        findReferralByFriend: vi.fn(async () => ({ id: 'referral-0' })),
      });
      const res = await claim(repository, { code: 'ABCDEFGH' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'ALREADY_CLAIMED' });
      expect(repository.createReferral).not.toHaveBeenCalled();
    });

    it('rejects someone who already has a stamp at the brand', async () => {
      const repository = makeRepository({
        findReferralCode: vi.fn(async () => INVITER_CODE),
        hasAnyStampInBrand: vi.fn(async () => true),
      });
      const res = await claim(repository, { code: 'ABCDEFGH' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'ALREADY_CUSTOMER' });
      expect(repository.hasAnyStampInBrand).toHaveBeenCalledWith('friend-1');
      expect(repository.createReferral).not.toHaveBeenCalled();
    });

    it('answers ALREADY_CLAIMED when a concurrent claim won the unique index', async () => {
      const repository = makeRepository({
        findReferralCode: vi.fn(async () => INVITER_CODE),
        createReferral: vi.fn().mockRejectedValue(uniqueViolation()),
      });
      const res = await claim(repository, { code: 'ABCDEFGH' });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toEqual({ error: 'ALREADY_CLAIMED' });
    });
  });
});

describe('POST /api/v1/stamps/apply — inviter reward', () => {
  function buildStampsApp(repository: ReturnType<typeof makeRepository>, referralProgram: any) {
    const app = Fastify();
    app.decorate('repository', repository as any);
    registerStampsRoutes(app, { referralProgram });
    return app;
  }
  const apply = (app: ReturnType<typeof buildStampsApp>) =>
    app.inject({ method: 'POST', url: '/api/v1/stamps/apply', payload: { userId: 'friend-1', businessId: BUSINESS_ID, stamps: 1 } });

  beforeEach(() => {
    updateMembershipCounters.mockReset();
    updateMembershipCounters.mockResolvedValue(undefined);
  });

  it('without a program, never touches a referral method', async () => {
    const touched: string[] = [];
    const repository = new Proxy(makeRepository(), {
      get(target: any, prop: string) {
        if (typeof prop === 'string' && /referral/i.test(prop)) touched.push(prop);
        return target[prop];
      },
    });
    const res = await apply(buildStampsApp(repository, null));
    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(updateMembershipCounters).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(touched).toEqual([]);
  });

  it("adds the inviter's reward through the same apply path, then syncs the inviter", async () => {
    const markReferralRewarded = vi.fn(async () => ({ referralId: 'referral-1', inviterUserId: 'inviter-1', stamps: 4 }));
    const repository = makeRepository({ markReferralRewarded });
    const res = await apply(buildStampsApp(repository, OPEN));

    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(repository.addStamps).toHaveBeenCalledWith('inviter-1', BUSINESS_ID, 4));
    expect(markReferralRewarded).toHaveBeenCalledWith({ friendUserId: 'friend-1', businessId: BUSINESS_ID, firstReward: 4, nextReward: 1 });
    expect(repository.addStamps).toHaveBeenNthCalledWith(1, 'friend-1', BUSINESS_ID, 1);
    expect(repository.getNextNonPromotionalPrize).toHaveBeenCalledWith('inviter-1');
    await vi.waitFor(() => expect(updateMembershipCounters).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'inviter-1',
      totalStampsDelta: 4,
    })));
  });

  it('adds nothing when there is nothing to reward', async () => {
    const repository = makeRepository();
    await apply(buildStampsApp(repository, OPEN));
    await vi.waitFor(() => expect(repository.markReferralRewarded).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(repository.addStamps).toHaveBeenCalledTimes(1);
  });

  it('after endsAt but before rewardUntil, still pays the inviter', async () => {
    const markReferralRewarded = vi.fn(async () => ({ referralId: 'referral-1', inviterUserId: 'inviter-1', stamps: 4 }));
    const repository = makeRepository({ markReferralRewarded });
    const res = await apply(buildStampsApp(repository, REWARDS_ONLY));
    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(repository.addStamps).toHaveBeenCalledWith('inviter-1', BUSINESS_ID, 4));
  });

  it('after rewardUntil, returns before any referral method', async () => {
    const touched: string[] = [];
    const repository = new Proxy(makeRepository(), {
      get(target: any, prop: string) {
        if (typeof prop === 'string' && /referral/i.test(prop)) touched.push(prop);
        return target[prop];
      },
    });
    const res = await apply(buildStampsApp(repository, CLOSED));
    expect(res.statusCode).toBe(200);
    await vi.waitFor(() => expect(updateMembershipCounters).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(touched).toEqual([]);
  });

  it('a failing referral check does not fail the stamp', async () => {
    const repository = makeRepository({ markReferralRewarded: vi.fn().mockRejectedValue(new Error('relation "Referral" does not exist')) });
    const res = await apply(buildStampsApp(repository, OPEN));
    expect(res.statusCode).toBe(200);
    expect(res.json().data.validStamps).toBe(3);
    await vi.waitFor(() => expect(repository.markReferralRewarded).toHaveBeenCalledTimes(1));
  });

  it('a hanging referral check does not slow the stamp', async () => {
    const repository = makeRepository({ markReferralRewarded: vi.fn(() => new Promise(() => {})) });
    const res = await apply(buildStampsApp(repository, OPEN));
    expect(res.statusCode).toBe(200);
  });
});

describe('GET /api/v1/prizes/progression — referral status for the scan screen', () => {
  function buildPrizesApp(repository: any, referralProgram: any, caller: Caller) {
    const app = Fastify();
    app.decorate('repository', repository);
    app.addHook('preHandler', async (request: any) => {
      request.selfUserId = caller.selfUserId;
      request.userMemberships = [{ brandId: BRAND_ID, businessId: null, roles: caller.roles ?? ['user'] }];
    });
    registerPrizesRoutes(app, { referralProgram });
    return app;
  }
  const STAFF: Caller = { selfUserId: 'staff-1', roles: ['staff'] };
  const progression = (app: ReturnType<typeof buildPrizesApp>, query: string) =>
    app.inject({ method: 'GET', url: `/api/v1/prizes/progression?userId=friend-1&businessId=${BUSINESS_ID}${query}` });

  function tracked(overrides: Record<string, unknown> = {}) {
    const touched: string[] = [];
    const repository = new Proxy(makeRepository(overrides), {
      get(target: any, prop: string) {
        if (typeof prop === 'string' && /referral/i.test(prop)) touched.push(prop);
        return target[prop];
      },
    });
    return { repository, touched };
  }

  it('the response is byte-identical whenever the status is not asked for, or not allowed', async () => {
    const baseline = (await progression(buildPrizesApp(makeRepository(), null, STAFF), '')).body;
    for (const [program, caller, query] of [
      [null, STAFF, '&includeReferral=1'],
      [OPEN, STAFF, ''],
      [OPEN, STAFF, '&includeReferral=true'],
      [OPEN, FRIEND, '&includeReferral=1'],
    ] as const) {
      const { repository, touched } = tracked({ findReferralByFriend: vi.fn(async () => ({ rewardedAt: null })) });
      const res = await progression(buildPrizesApp(repository, program, caller), query);
      expect(res.statusCode).toBe(200);
      expect(res.body).toBe(baseline);
      expect(touched).toEqual([]);
    }
    expect(baseline).not.toContain('referral');
  });

  it.each([
    ['no referral', null, OPEN, 'none'],
    ['claimed, not yet rewarded, rewards open', { rewardedAt: null }, OPEN, 'pending'],
    ['already rewarded', { rewardedAt: new Date() }, OPEN, 'rewarded'],
    ['claims closed, rewards still open', { rewardedAt: null }, REWARDS_ONLY, 'pending'],
    ['reward window over, never rewarded', { rewardedAt: null }, CLOSED, 'none'],
    ['reward window over, rewarded', { rewardedAt: new Date() }, CLOSED, 'rewarded'],
  ])('staff asking: %s → %s', async (_label, row, program, expected) => {
    const repository = makeRepository({ findReferralByFriend: vi.fn(async () => row) });
    const res = await progression(buildPrizesApp(repository, program, STAFF), '&includeReferral=1');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ stampsLastPrize: 0, stampsNextPrize: 15, nextPrizeName: 'Prize', referralStatus: expected });
    expect(repository.findReferralByFriend).toHaveBeenCalledWith('friend-1');
  });

  it('a failing lookup leaves the progression as it always was', async () => {
    const baseline = (await progression(buildPrizesApp(makeRepository(), null, STAFF), '')).body;
    const repository = makeRepository({ findReferralByFriend: vi.fn().mockRejectedValue(new Error('relation "Referral" does not exist')) });
    const res = await progression(buildPrizesApp(repository, OPEN, STAFF), '&includeReferral=1');
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(baseline);
  });

  it('a customer asking about someone else is still refused', async () => {
    const res = await buildPrizesApp(makeRepository(), OPEN, { selfUserId: 'other-1' }).inject({
      method: 'GET',
      url: '/api/v1/prizes/progression?userId=friend-1&includeReferral=1',
    });
    expect(res.statusCode).toBe(403);
  });
});
