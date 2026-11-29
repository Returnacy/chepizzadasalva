import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import Fastify from 'fastify';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Against a real Postgres, because "rewarded once" and "first vs next" live in
// the DB (conditional update, transaction, advisory lock) and a mock cannot
// prove them. Opt-in: set REFERRAL_TEST_DATABASE_URL to a LOCAL scratch
// database with this schema (the pre-referral schema via `db push`, then
// db/prisma/manual/20261129_referral_program.sql). The tests TRUNCATE its
// tables, and the last one drops and recreates the referral tables.
const url = process.env.REFERRAL_TEST_DATABASE_URL ?? '';
if (url && !/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  throw new Error('REFERRAL_TEST_DATABASE_URL must point at localhost: these tests truncate tables');
}

const updateMembershipCounters = vi.fn();
vi.mock('../src/services/userServiceClient.js', () => ({
  UserServiceClient: class {
    updateMembershipCounters = updateMembershipCounters;
  },
}));
vi.mock('../src/services/tokenService.js', () => ({
  TokenService: { fromEnv: vi.fn(() => ({})) },
}));

const BRAND = '11111111-2222-4333-8444-555555555555';
const LOC_A = '66666666-7777-4888-9999-000000000000';
const LOC_B = '66666666-7777-4888-9999-000000000001';
const SQL = readFileSync(fileURLToPath(new URL('../../db/prisma/manual/20261129_referral_program.sql', import.meta.url)), 'utf8');

describe.skipIf(!url)('referral program against Postgres', async () => {
  process.env.DATABASE_URL = url;
  process.env.DEFAULT_BRAND_ID = BRAND;
  process.env.DEFAULT_BUSINESS_ID = LOC_A;
  const { prisma, RepositoryPrisma } = await import('../../db/dist/src/index.js');
  const { registerStampsRoutes } = await import('../src/routes/stamps.routes.js');
  const { registerReferralRoutes } = await import('../src/routes/referrals.routes.js');
  const { registerPrizesRoutes } = await import('../src/routes/prizes.routes.js');
  const { loadReferralProgram, parseReferralProgram } = await import('../src/referrals/program.js');

  const PROGRAM_JSON = JSON.stringify({
    firstReward: 4,
    nextReward: 1,
    startsAt: new Date(Date.now() - 60_000).toISOString(),
    endsAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  const program = parseReferralProgram(PROGRAM_JSON)!;

  function buildApp(referralProgram: any) {
    const app = Fastify();
    app.decorate('repository', new RepositoryPrisma());
    // Stand-in for the gate + /me backfill: the caller is the x-user header.
    app.addHook('preHandler', async (request: any) => {
      const user = request.headers['x-user'];
      request.selfUserId = user;
      request.userMemberships = [{ brandId: BRAND, businessId: null, roles: [user === 'staff-1' ? 'staff' : 'user'] }];
    });
    registerStampsRoutes(app, { referralProgram });
    registerReferralRoutes(app, referralProgram);
    registerPrizesRoutes(app, { referralProgram });
    return app;
  }

  let app: ReturnType<typeof buildApp>;
  const as = (user: string, path: string, payload: Record<string, unknown> = {}) =>
    app.inject({ method: 'POST', url: path, headers: { 'x-user': user }, payload });
  const codeOf = async (user: string) => (await as(user, '/api/v1/referrals/code')).json().code as string;
  const claim = (friend: string, code: string) => as(friend, '/api/v1/referrals/claim', { code });
  const stamp = (userId: string, businessId = LOC_A, stamps = 1) =>
    as('staff-1', '/api/v1/stamps/apply', { userId, businessId, stamps });
  const stampsOf = (userId: string) => prisma.stamp.count({ where: { userId } });
  const validOf = (userId: string) => prisma.stamp.count({ where: { userId, isRedeemed: false } });
  const referralOf = (friendUserId: string) => prisma.referral.findFirst({ where: { friendUserId } });
  const settle = () => new Promise((r) => setTimeout(r, 150));

  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "Stamp", "Coupon", "Prize", "Business", "Brand", "ReferralCode", "Referral" CASCADE');
    await prisma.brand.create({ data: { id: BRAND, name: 'Test brand', email: 'a@x', phone: '1', address: 'x', walletScope: 'BRAND' } });
    for (const id of [LOC_A, LOC_B]) {
      await prisma.business.create({ data: { id, brandId: BRAND, name: id, email: 'x', phone: 'x', address: 'x' } });
    }
    await prisma.prize.create({ data: { id: 'prize-10', brandId: BRAND, businessId: LOC_A, name: 'Prize', pointsRequired: 10 } });
    updateMembershipCounters.mockReset();
    updateMembershipCounters.mockResolvedValue(undefined);
    app = buildApp(program);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('first friend gives the inviter 4 stamps, the second 1, at the location the friend was stamped', async () => {
    const code = await codeOf('inviter-1');
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(await codeOf('inviter-1')).toBe(code);

    expect((await claim('friend-1', code)).statusCode).toBe(200);
    expect((await claim('friend-2', code.toLowerCase())).statusCode).toBe(200);

    expect((await stamp('friend-1')).statusCode).toBe(200);
    await vi.waitFor(() => expect(stampsOf('inviter-1')).resolves.toBe(4));
    expect(await stampsOf('friend-1')).toBe(1);

    expect((await stamp('friend-2', LOC_B)).statusCode).toBe(200);
    await vi.waitFor(() => expect(stampsOf('inviter-1')).resolves.toBe(5));
    expect(await prisma.stamp.count({ where: { userId: 'inviter-1', businessId: LOC_B } })).toBe(1);

    expect(await referralOf('friend-1')).toMatchObject({ inviterUserId: 'inviter-1', rewardStamps: 4, rewardBusinessId: LOC_A });
    expect(await referralOf('friend-2')).toMatchObject({ inviterUserId: 'inviter-1', rewardStamps: 1, rewardBusinessId: LOC_B });
    expect((await referralOf('friend-1'))?.rewardedAt).toBeInstanceOf(Date);

    // The inviter's counters are synced like any stamp.
    await vi.waitFor(() => expect(updateMembershipCounters).toHaveBeenCalledWith(expect.objectContaining({ userId: 'inviter-1', totalStampsDelta: 4 })));
  });

  it("the friend's later stamps reward nothing more", async () => {
    await claim('friend-1', await codeOf('inviter-1'));
    await stamp('friend-1');
    await vi.waitFor(() => expect(stampsOf('inviter-1')).resolves.toBe(4));
    await stamp('friend-1');
    await stamp('friend-1');
    await settle();
    expect(await stampsOf('inviter-1')).toBe(4);
    expect(await stampsOf('friend-1')).toBe(3);
  });

  it('a double tap on the first stamp rewards once', async () => {
    await claim('friend-1', await codeOf('inviter-1'));
    const results = await Promise.all([stamp('friend-1'), stamp('friend-1'), stamp('friend-1')]);
    expect(results.map((r) => r.statusCode)).toEqual([200, 200, 200]);
    await vi.waitFor(() => expect(stampsOf('inviter-1')).resolves.toBe(4));
    await settle();
    expect(await stampsOf('inviter-1')).toBe(4);
  });

  it('two friends stamped at the same moment: one counts as first (4), the other as next (1)', async () => {
    const code = await codeOf('inviter-1');
    await claim('friend-1', code);
    await claim('friend-2', code);
    await Promise.all([stamp('friend-1'), stamp('friend-2', LOC_B)]);
    await vi.waitFor(() => expect(stampsOf('inviter-1')).resolves.toBe(5));
    const rewards = (await prisma.referral.findMany({ where: { inviterUserId: 'inviter-1' } })).map((r: any) => r.rewardStamps).sort();
    expect(rewards).toEqual([1, 4]);
  });

  it('the reward goes through the normal prize progression', async () => {
    await stamp('inviter-1', LOC_A, 8);
    await claim('friend-1', await codeOf('inviter-1'));
    await stamp('friend-1');
    await vi.waitFor(() => expect(prisma.coupon.count({ where: { userId: 'inviter-1' } })).resolves.toBe(1));
    expect(await stampsOf('inviter-1')).toBe(12);
    expect(await validOf('inviter-1')).toBe(2);
  });

  it('claim refuses self-invites, second claims and people who already have a stamp', async () => {
    const code = await codeOf('inviter-1');
    expect((await claim('inviter-1', code)).json()).toEqual({ error: 'SELF_REFERRAL' });

    expect((await claim('friend-1', code)).statusCode).toBe(200);
    const other = await codeOf('inviter-2');
    expect((await claim('friend-1', other)).json()).toEqual({ error: 'ALREADY_CLAIMED' });

    await stamp('regular-1', LOC_B);
    await settle();
    expect((await claim('regular-1', code)).json()).toEqual({ error: 'ALREADY_CUSTOMER' });
    expect((await claim('friend-3', 'ZZZZZZZZ')).statusCode).toBe(404);
    expect((await as('staff-1', '/api/v1/referrals/claim', { code })).statusCode).toBe(403);
    expect(await prisma.referral.count()).toBe(1);
  });

  it('a stamp on someone with no referral leaves the referral tables alone', async () => {
    await stamp('regular-1');
    await settle();
    expect(await stampsOf('regular-1')).toBe(1);
    expect(await prisma.referral.count()).toBe(0);
    expect(await prisma.referralCode.count()).toBe(0);
  });

  it('claim window and reward deadline: invites claimed in time pay out after endsAt, until rewardUntil', async () => {
    const HOUR = 3_600_000;
    const shifted = (endsInHours: number, rewardUntilInHours: number) =>
      parseReferralProgram(JSON.stringify({
        firstReward: 4,
        nextReward: 1,
        startsAt: new Date(Date.now() - 10 * HOUR).toISOString(),
        endsAt: new Date(Date.now() + endsInHours * HOUR).toISOString(),
        rewardUntil: new Date(Date.now() + rewardUntilInHours * HOUR).toISOString(),
      }))!;

    // Claims while the claim window is open.
    app = buildApp(shifted(1, 48));
    const code = await codeOf('inviter-1');
    for (const friend of ['friend-1', 'friend-2', 'friend-3']) expect((await claim(friend, code)).statusCode).toBe(200);

    // The same program later on: claim window over, rewards still open.
    app = buildApp(shifted(-1, 24));
    expect((await claim('friend-4', code)).json()).toEqual({ error: 'REFERRAL_PROGRAM_CLOSED' });
    expect((await as('inviter-1', '/api/v1/referrals/code')).statusCode).toBe(409);
    await stamp('friend-1');
    await vi.waitFor(() => expect(stampsOf('inviter-1')).resolves.toBe(4));
    await stamp('friend-2');
    await vi.waitFor(() => expect(stampsOf('inviter-1')).resolves.toBe(5));

    // And after rewardUntil: the stamp lands, the inviter gets nothing, the referral stays unpaid.
    app = buildApp(shifted(-2, -1));
    expect((await stamp('friend-3')).statusCode).toBe(200);
    await settle();
    expect(await stampsOf('friend-3')).toBe(1);
    expect(await stampsOf('inviter-1')).toBe(5);
    expect((await referralOf('friend-3'))?.rewardedAt).toBeNull();
    expect(await prisma.referral.count()).toBe(3);
  });

  it('scan screen status: none, pending, then rewarded after the first stamp', async () => {
    const statusOf = async (userId: string) =>
      (await app.inject({
        method: 'GET',
        url: `/api/v1/prizes/progression?userId=${userId}&businessId=${LOC_A}&includeReferral=1`,
        headers: { 'x-user': 'staff-1' },
      })).json().referralStatus;

    expect(await statusOf('friend-1')).toBe('none');
    await claim('friend-1', await codeOf('inviter-1'));
    expect(await statusOf('friend-1')).toBe('pending');
    await stamp('friend-1');
    await vi.waitFor(() => expect(statusOf('friend-1')).resolves.toBe('rewarded'));
    expect(await statusOf('inviter-1')).toBe('none');

    // A customer asking about themselves gets their progression, never the status.
    const own = await app.inject({
      method: 'GET',
      url: `/api/v1/prizes/progression?userId=friend-1&includeReferral=1`,
      headers: { 'x-user': 'friend-1' },
    });
    expect(own.statusCode).toBe(200);
    expect(own.json().referralStatus).toBeUndefined();
  });

  // Last: drops the referral tables, recreates them at the end.
  it('tables missing: the program does not load, and stamps keep working with or without it', async () => {
    await prisma.$executeRawUnsafe('DROP TABLE "Referral"');
    await prisma.$executeRawUnsafe('DROP TABLE "ReferralCode"');
    try {
      const probe = Fastify();
      probe.decorate('repository', new RepositoryPrisma());
      const errors = vi.spyOn(probe.log, 'error');
      process.env.REFERRAL_PROGRAM = PROGRAM_JSON;
      expect(await loadReferralProgram(probe)).toBeNull();
      expect(errors).toHaveBeenCalledWith(expect.stringContaining('referral tables are missing'));

      // What app.ts then builds: no program.
      app = buildApp(null);
      expect((await stamp('friend-1')).statusCode).toBe(200);
      expect((await as('friend-1', '/api/v1/referrals/code')).statusCode).toBe(404);

      // A program loaded earlier whose tables vanished later: the stamp still lands.
      app = buildApp(program);
      const appErrors = vi.spyOn(app.log, 'error');
      expect((await stamp('friend-1')).statusCode).toBe(200);
      await vi.waitFor(() => expect(appErrors).toHaveBeenCalled());
      expect(await stampsOf('friend-1')).toBe(2);
    } finally {
      delete process.env.REFERRAL_PROGRAM;
      await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS "Referral"');
      await prisma.$executeRawUnsafe('DROP TABLE IF EXISTS "ReferralCode"');
      for (const statement of SQL.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) {
        await prisma.$executeRawUnsafe(statement);
      }
    }
  });
});
