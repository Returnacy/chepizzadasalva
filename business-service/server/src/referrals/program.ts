import type { FastifyInstance } from 'fastify';

/**
 * Referral program configuration, per deployment (= per brand):
 *
 *   REFERRAL_PROGRAM={"firstReward":4,"nextReward":1,
 *                     "startsAt":"2026-12-01T00:00:00+01:00","endsAt":"2026-12-02T00:00:00+01:00",
 *                     "rewardUntil":"2027-01-07T00:00:00+01:00"}
 *
 * A customer who invites a friend gets `firstReward` stamps when their first
 * invited friend receives a first stamp at the counter, and `nextReward` for
 * each friend after that. Two windows:
 *  - [startsAt, endsAt): codes are handed out and invites are claimed;
 *  - [startsAt, rewardUntil): a friend's first stamp pays the inviter.
 * `rewardUntil` is optional and defaults to `endsAt`; it may not be earlier.
 * Outside both nothing new happens.
 *
 * Fail-closed: unset, invalid JSON or any invalid field means no program — the
 * referral routes are not registered and the stamp flow never looks at
 * referrals. The program also stays off when the tables of
 * db/prisma/manual/20261129_referral_program.sql are missing.
 */
export type ReferralProgram = {
  firstReward: number;
  nextReward: number;
  startsAt: Date;
  endsAt: Date;
  rewardUntil: Date;
};

// Same ceiling as POST /api/v1/stamps/apply, which adds the reward.
const MAX_REWARD = 200;

type Log = { warn: (msg: string) => void };

function isReward(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= MAX_REWARD;
}

function toDate(value: unknown): Date | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function parseReferralProgram(raw: string | undefined, log?: Log): ReferralProgram | null {
  if (!raw || raw.trim() === '') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    log?.warn('[referral] REFERRAL_PROGRAM is not valid JSON; referral program OFF');
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    log?.warn('[referral] REFERRAL_PROGRAM must be a JSON object; referral program OFF');
    return null;
  }
  const { firstReward, nextReward, startsAt, endsAt, rewardUntil } = parsed as Record<string, unknown>;
  const starts = toDate(startsAt);
  const ends = toDate(endsAt);
  if (!isReward(firstReward) || !isReward(nextReward)) {
    log?.warn(`[referral] REFERRAL_PROGRAM firstReward/nextReward must be integers 1..${MAX_REWARD}; referral program OFF`);
    return null;
  }
  if (!starts || !ends || starts.getTime() >= ends.getTime()) {
    log?.warn('[referral] REFERRAL_PROGRAM startsAt/endsAt must be dates with startsAt before endsAt; referral program OFF');
    return null;
  }
  const rewardsEnd = rewardUntil === undefined ? ends : toDate(rewardUntil);
  if (!rewardsEnd || rewardsEnd.getTime() < ends.getTime()) {
    log?.warn('[referral] REFERRAL_PROGRAM rewardUntil must be a date not before endsAt; referral program OFF');
    return null;
  }
  return { firstReward, nextReward, startsAt: starts, endsAt: ends, rewardUntil: rewardsEnd };
}

/** Codes and claims: [startsAt, endsAt). */
export function isReferralProgramOpen(program: ReferralProgram, now: Date = new Date()): boolean {
  const t = now.getTime();
  return t >= program.startsAt.getTime() && t < program.endsAt.getTime();
}

/** Rewards on a friend's first stamp: [startsAt, rewardUntil). */
export function isReferralRewardOpen(program: ReferralProgram, now: Date = new Date()): boolean {
  const t = now.getTime();
  return t >= program.startsAt.getTime() && t < program.rewardUntil.getTime();
}

/**
 * The program this process runs with, decided once at boot: null unless
 * REFERRAL_PROGRAM is valid AND the referral tables exist. A missing table is
 * logged as an error and turns the program off instead of failing every stamp.
 */
export async function loadReferralProgram(app: FastifyInstance): Promise<ReferralProgram | null> {
  const program = parseReferralProgram(process.env.REFERRAL_PROGRAM, app.log);
  if (!program) return null;
  try {
    if (!(await app.repository.referralTablesExist())) {
      app.log.error(
        '[referral] REFERRAL_PROGRAM is set but the referral tables are missing ' +
          '(db/prisma/manual/20261129_referral_program.sql not applied); referral program OFF',
      );
      return null;
    }
  } catch (err) {
    app.log.error({ err }, '[referral] could not check the referral tables; referral program OFF until restart');
    return null;
  }
  app.log.info(
    {
      firstReward: program.firstReward,
      nextReward: program.nextReward,
      startsAt: program.startsAt,
      endsAt: program.endsAt,
      rewardUntil: program.rewardUntil,
    },
    '[referral] referral program loaded',
  );
  return program;
}
