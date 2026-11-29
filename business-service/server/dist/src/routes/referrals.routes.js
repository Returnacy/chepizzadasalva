import crypto from 'node:crypto';
import { z } from 'zod';
import { callerIsBrandStaff } from '../authz/tenantAccess.js';
import { isReferralProgramOpen, isReferralRewardOpen } from '../referrals/program.js';
// 32 symbols, no 0/O/1/I: read aloud or typed from a screenshot without doubt.
// 256 is a multiple of 32, so `byte % 32` is uniform.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const CODE_PATTERN = /^[A-Z0-9]{4,16}$/;
export function newReferralCode() {
    return Array.from(crypto.randomBytes(CODE_LENGTH), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}
const isUniqueViolation = (err) => err?.code === 'P2002';
/**
 * For staff at the counter: did this customer sign up through an invite?
 * 'pending' = yes, and their first stamp will still reward the inviter;
 * 'rewarded' = yes, already paid out; 'none' = no, or too late to pay.
 * Says nothing about who the inviter is.
 */
export async function friendReferralStatus(app, program, userId) {
    const referral = await app.repository.findReferralByFriend(userId);
    if (!referral)
        return 'none';
    if (referral.rewardedAt)
        return 'rewarded';
    return isReferralRewardOpen(program) ? 'pending' : 'none';
}
/**
 * Customer-facing referral routes. Not registered at all without a program
 * (REFERRAL_PROGRAM unset/invalid, or tables missing): every path here is 404.
 *
 * Both routes act on the caller only, identified by the user-service /me
 * backfill (request.selfUserId) — never by an id in the body. Staff of the
 * brand can neither invite nor be invited: their accounts are not customers.
 */
export function registerReferralRoutes(app, program) {
    if (!program)
        return;
    const active = program;
    async function customerOrRefuse(request, reply) {
        const isStaff = callerIsBrandStaff(request.userMemberships ?? [], app.repository.brandId, await app.repository.getBrandBusinessIds().catch(() => []));
        if (isStaff || !request.selfUserId) {
            reply.code(403).send({ error: 'FORBIDDEN' });
            return null;
        }
        if (!isReferralProgramOpen(active)) {
            reply.code(409).send({ error: 'REFERRAL_PROGRAM_CLOSED' });
            return null;
        }
        return String(request.selfUserId);
    }
    // The caller's personal invite code, created on first ask.
    app.post('/api/v1/referrals/code', {
        config: { allowUserAccess: true },
        handler: async (request, reply) => {
            const userId = await customerOrRefuse(request, reply);
            if (!userId)
                return reply;
            let row = await app.repository.findReferralCodeByUser(userId);
            for (let attempt = 0; !row && attempt < 5; attempt++) {
                try {
                    row = await app.repository.createReferralCode(userId, newReferralCode());
                }
                catch (err) {
                    // A taken code (retry with a new one) or a concurrent first ask by the
                    // same customer (theirs is now there).
                    if (!isUniqueViolation(err))
                        throw err;
                    row = await app.repository.findReferralCodeByUser(userId);
                }
            }
            if (!row)
                return reply.code(503).send({ error: 'REFERRAL_CODE_UNAVAILABLE' });
            return { code: row.code };
        },
    });
    // The caller, just registered through an invite link, names the code.
    app.post('/api/v1/referrals/claim', {
        config: { allowUserAccess: true },
        handler: async (request, reply) => {
            const friendUserId = await customerOrRefuse(request, reply);
            if (!friendUserId)
                return reply;
            const body = z.object({ code: z.string() }).safeParse(request.body ?? {});
            const code = body.success ? body.data.code.trim().toUpperCase() : '';
            if (!CODE_PATTERN.test(code))
                return reply.code(400).send({ error: 'INVALID_CODE' });
            const owner = await app.repository.findReferralCode(code);
            if (!owner)
                return reply.code(404).send({ error: 'REFERRAL_CODE_NOT_FOUND' });
            if (owner.userId === friendUserId)
                return reply.code(409).send({ error: 'SELF_REFERRAL' });
            if (await app.repository.findReferralByFriend(friendUserId)) {
                return reply.code(409).send({ error: 'ALREADY_CLAIMED' });
            }
            // Only people new to the brand count: anyone with a stamp was already a customer.
            if (await app.repository.hasAnyStampInBrand(friendUserId)) {
                return reply.code(409).send({ error: 'ALREADY_CUSTOMER' });
            }
            try {
                await app.repository.createReferral({ code, inviterUserId: owner.userId, friendUserId });
            }
            catch (err) {
                if (isUniqueViolation(err))
                    return reply.code(409).send({ error: 'ALREADY_CLAIMED' });
                throw err;
            }
            return { claimed: true };
        },
    });
}
