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
type Log = {
    warn: (msg: string) => void;
};
export declare function parseReferralProgram(raw: string | undefined, log?: Log): ReferralProgram | null;
/** Codes and claims: [startsAt, endsAt). */
export declare function isReferralProgramOpen(program: ReferralProgram, now?: Date): boolean;
/** Rewards on a friend's first stamp: [startsAt, rewardUntil). */
export declare function isReferralRewardOpen(program: ReferralProgram, now?: Date): boolean;
/**
 * The program this process runs with, decided once at boot: null unless
 * REFERRAL_PROGRAM is valid AND the referral tables exist. A missing table is
 * logged as an error and turns the program off instead of failing every stamp.
 */
export declare function loadReferralProgram(app: FastifyInstance): Promise<ReferralProgram | null>;
export {};
//# sourceMappingURL=program.d.ts.map