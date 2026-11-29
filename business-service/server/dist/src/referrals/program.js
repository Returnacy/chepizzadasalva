// Same ceiling as POST /api/v1/stamps/apply, which adds the reward.
const MAX_REWARD = 200;
function isReward(value) {
    return Number.isInteger(value) && value >= 1 && value <= MAX_REWARD;
}
function toDate(value) {
    if (typeof value !== 'string' || value.trim() === '')
        return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}
export function parseReferralProgram(raw, log) {
    if (!raw || raw.trim() === '')
        return null;
    let parsed;
    try {
        parsed = JSON.parse(raw);
    }
    catch {
        log?.warn('[referral] REFERRAL_PROGRAM is not valid JSON; referral program OFF');
        return null;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        log?.warn('[referral] REFERRAL_PROGRAM must be a JSON object; referral program OFF');
        return null;
    }
    const { firstReward, nextReward, startsAt, endsAt, rewardUntil } = parsed;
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
export function isReferralProgramOpen(program, now = new Date()) {
    const t = now.getTime();
    return t >= program.startsAt.getTime() && t < program.endsAt.getTime();
}
/** Rewards on a friend's first stamp: [startsAt, rewardUntil). */
export function isReferralRewardOpen(program, now = new Date()) {
    const t = now.getTime();
    return t >= program.startsAt.getTime() && t < program.rewardUntil.getTime();
}
/**
 * The program this process runs with, decided once at boot: null unless
 * REFERRAL_PROGRAM is valid AND the referral tables exist. A missing table is
 * logged as an error and turns the program off instead of failing every stamp.
 */
export async function loadReferralProgram(app) {
    const program = parseReferralProgram(process.env.REFERRAL_PROGRAM, app.log);
    if (!program)
        return null;
    try {
        if (!(await app.repository.referralTablesExist())) {
            app.log.error('[referral] REFERRAL_PROGRAM is set but the referral tables are missing ' +
                '(db/prisma/manual/20261129_referral_program.sql not applied); referral program OFF');
            return null;
        }
    }
    catch (err) {
        app.log.error({ err }, '[referral] could not check the referral tables; referral program OFF until restart');
        return null;
    }
    app.log.info({
        firstReward: program.firstReward,
        nextReward: program.nextReward,
        startsAt: program.startsAt,
        endsAt: program.endsAt,
        rewardUntil: program.rewardUntil,
    }, '[referral] referral program loaded');
    return program;
}
