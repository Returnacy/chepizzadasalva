import type { FastifyInstance } from 'fastify';
import { type ReferralProgram } from '../referrals/program.js';
export declare function newReferralCode(): string;
/**
 * Customer-facing referral routes. Not registered at all without a program
 * (REFERRAL_PROGRAM unset/invalid, or tables missing): every path here is 404.
 *
 * Both routes act on the caller only, identified by the user-service /me
 * backfill (request.selfUserId) — never by an id in the body. Staff of the
 * brand can neither invite nor be invited: their accounts are not customers.
 */
export declare function registerReferralRoutes(app: FastifyInstance, program: ReferralProgram | null): void;
//# sourceMappingURL=referrals.routes.d.ts.map