import { callerIsBrandStaff } from '../authz/tenantAccess.js';
import { friendReferralStatus } from './referrals.routes.js';
export function registerPrizesRoutes(app, { referralProgram = null } = {}) {
    // The prize catalogue is the same information already printed on the loyalty
    // card, and the customer app renders it.
    app.get('/api/v1/prizes', {
        config: { allowUserAccess: true },
        handler: async () => {
            const prizes = await app.repository.listPrizes();
            return { prizes };
        },
    });
    // Compute progression boundaries (last and next prize thresholds) given a user's current stamps
    // Input: { businessId: string, stamps: number }
    // Output: { stampsLastPrize: number, stampsNextPrize: number, lastPrizeName?: string, nextPrizeName?: string }
    // allowUserAccess for the same reason as GET /api/v1/coupons — see the note
    // there. A customer may only ask about their own progression.
    app.get('/api/v1/prizes/progression', {
        config: { allowUserAccess: true },
        handler: async (request, reply) => {
            let { userId } = request.query;
            const isStaff = callerIsBrandStaff(request.userMemberships ?? [], app.repository.brandId, await app.repository.getBrandBusinessIds().catch(() => []));
            if (!isStaff) {
                const self = request.selfUserId;
                if (!self)
                    return reply.code(403).send({ error: 'FORBIDDEN' });
                if (userId && String(userId) !== String(self)) {
                    return reply.code(403).send({ error: 'FORBIDDEN' });
                }
                userId = self;
            }
            // Opt-in for the staff scan screen (?includeReferral=1): whether this
            // customer came through an invite link. Rides on a call the scan already
            // makes, so it costs no extra request (and no extra user-service /me).
            // Without a loaded program, for customers, or without the parameter,
            // nothing is looked up and the response is exactly what it always was.
            // Started in parallel and never allowed to fail the progression.
            const referralLookup = referralProgram && isStaff && request.query?.includeReferral === '1'
                ? friendReferralStatus(app, referralProgram, String(userId)).catch((err) => {
                    request.log.warn({ err }, '[referral] referral status lookup failed; progression answered without it');
                    return null;
                })
                : null;
            const lastPrize = await app.repository.getLastNonPromotionalPrize(userId);
            const nextPrize = await app.repository.getNextNonPromotionalPrize(userId);
            const body = {
                stampsLastPrize: lastPrize ? Number(lastPrize.pointsRequired) : 0,
                stampsNextPrize: nextPrize ? Number(nextPrize.pointsRequired) : 0,
                lastPrizeName: lastPrize?.name,
                nextPrizeName: nextPrize?.name,
            };
            if (referralLookup) {
                const referralStatus = await referralLookup;
                if (referralStatus)
                    body.referralStatus = referralStatus;
            }
            return reply.send(body);
        },
    });
}
