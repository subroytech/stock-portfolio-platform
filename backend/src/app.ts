import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';

import quotesRoutes from './routes/quotes.routes';
import contrarianFinderRoutes from './routes/contrarianFinder.routes';
import authRoutes from './routes/auth.routes';
import portfolioRoutes from './routes/portfolio.routes';
import portfolioAdminRoutes from './routes/portfolioAdmin.routes';
import userSubscriptionRoutes from './routes/userSubscription.routes';
import momentumRoutes from './routes/momentum.routes';
import stockPreviewRoutes from './routes/stockPreview.routes';
import analysisRoutes from './routes/analysis.routes';
import usersRoutes from './routes/users.routes';
import rolesRoutes from './routes/roles.routes';
import functionMasterRoutes from './routes/functionMaster.routes';
import portfolioTemplateRoutes from './routes/portfolioTemplate.routes';
import configPropertyRoutes from './routes/configProperty.routes';
import supportTicketRoutes from './routes/supportTicket.routes';
import usageAuditRoutes from './routes/usageAudit.routes';
import flexQuotaRoutes from './routes/flexQuota.routes';
import candlestickRoutes from './routes/candlestick.routes';
import rateLimitStatusRoutes from './routes/rateLimit.routes';
import candlestickQuestionAnswerRoutes from './routes/candlestickQuestionAnswer.routes';
import errorHandler from './middleware/errorHandler';
import rateLimiters from './middleware/rateLimit';
import requireAuth from './middleware/requireAuth';
import env from './config/env';

const app = express();

// Behind Railway's edge proxy, req.ip would otherwise be the proxy's address for every user.
// Off (0) by default so local dev is unchanged; Railway sets TRUST_PROXY_HOPS=1.
if (env.trustProxyHops > 0) {
  app.set('trust proxy', env.trustProxyHops);
}

// Unauthenticated liveness probe for Railway's healthcheck - deliberately before the rate
// limiters and touches neither the DB nor any upstream service.
app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.use(helmet());
// credentials + an explicit origin (not '*', which credentialed requests
// reject) — needed for the httpOnly auth cookie to cross the frontend's
// origin (frontendOrigin defaults to localhost:3000 for local Vite dev).
app.use(cors({ origin: env.frontendOrigin, credentials: true }));
app.use(express.json({ limit: '5mb' })); // generous limit: portfolio CSV/TXT uploads (POST /portfolios/:id/import) go through this
app.use(cookieParser());

// All of these call FMP, touch auth state, or mutate user/portfolio data —
// rate-limited so one user/IP can't exhaust the shared quota / hammer
// signup-login/writes.
//
// requireAuth runs before rateLimiters so the per-user limiter (which reads
// req.user.id) actually has it populated — rateLimit.ts was written
// anticipating this back on 2026-07-08.
//
// /quotes and /contrarian-finder became auth-required on 2026-07-12, when
// they switched from the global env.fmpApiKey to each caller's own
// users_subscriptions key (they need to know who's calling to resolve it) —
// an intentional breaking change to what were previously public routes.
// /momentum and /stock-preview (2026-07-13) are new, auth-required from day
// one, same per-user-key resolution pattern.
app.use('/quotes', requireAuth, rateLimiters, quotesRoutes);
app.use('/contrarian-finder', requireAuth, rateLimiters, contrarianFinderRoutes);
app.use('/auth', rateLimiters, authRoutes);
app.use('/portfolios', requireAuth, rateLimiters, portfolioRoutes);
// Admin - Portfolio Admin - Manage Portfolio. Each route is gated by requirePermission('portfolio_admin:manage').
app.use('/portfolio-admin', requireAuth, rateLimiters, portfolioAdminRoutes);
app.use('/subscriptions', requireAuth, rateLimiters, userSubscriptionRoutes);
app.use('/momentum', requireAuth, rateLimiters, momentumRoutes);
app.use('/stock-preview', requireAuth, rateLimiters, stockPreviewRoutes);
// Node stays the sole gateway even with Python in the picture (Architecture.md
// target architecture) — this proxies to the analysis-service, requireAuth-gated
// like every other route here since it'll eventually sit in front of real
// paid analysis logic (Section 3 items 2-3), not just the health check it is today.
app.use('/analysis', requireAuth, rateLimiters, analysisRoutes);
// Admin-promotion (PUT /users/:id/role), Architecture.md Section 3 item 6 -
// requireAuth here just confirms a session exists; requirePermission on the
// route itself (users.routes.ts) is what actually restricts this to admins.
app.use('/users', requireAuth, rateLimiters, usersRoutes);
// View/Create Role + View/Edit Permission (Admin Console Phase 1 backend) - requireAuth just
// confirms a session; requirePermission on each route (roles.routes.ts) restricts to admins.
app.use('/roles', requireAuth, rateLimiters, rolesRoutes);
// View/Manage Functions (Admin Console Phase 1 backend) - same pattern as /roles above.
app.use('/functions', requireAuth, rateLimiters, functionMasterRoutes);
// Portfolio Upload - Flex - requireAuth just confirms a session; requirePermission on each
// route (portfolioTemplate.routes.ts) restricts to portfolio_upload:flex/manage_status holders.
app.use('/portfolio-templates', requireAuth, rateLimiters, portfolioTemplateRoutes);
// Config Properties (admin-configurable settings) - requireAuth just confirms a session;
// requirePermission('config_properties:manage') on every route restricts this entirely to
// admin-master (see roles.service.ts's ADMIN_MASTER_ONLY_PERMISSIONS guard).
app.use('/config-properties', requireAuth, rateLimiters, configPropertyRoutes);

// Helpdesk / Support Tickets (2026-09-05) - requireAuth only at this mount level (not gated
// further here) since the create/list-mine/reply-mine routes must be reachable by a
// status: 'pending' session, the one population with no other way to reach an admin at all;
// the admin-only routes are individually gated by requirePermission('support:manage') inside
// supportTicket.routes.ts itself.
app.use('/support', requireAuth, rateLimiters, supportTicketRoutes);
app.use('/usage-audit', requireAuth, rateLimiters, usageAuditRoutes);
app.use('/flex-quota', requireAuth, rateLimiters, flexQuotaRoutes);
// Stock Analysis - Candlestick Charts - requireAuth only, no dedicated permission, same
// precedent as /stock-preview and /momentum: the frontend's stock_analysis:view gate is what
// actually restricts visibility, this route just needs a known caller (for the per-user rate
// limit on POST .../refresh).
app.use('/candlestick', requireAuth, rateLimiters, candlestickRoutes);
// A user's own combined-rate-limit status - backs the header "(i)"/"W" indicator. requireAuth
// only, same "my own account data" boundary as /flex-quota/status.
app.use('/rate-limit', requireAuth, rateLimiters, rateLimitStatusRoutes);
// Candlestick Pattern Q&A (Phase 1) - requireAuth only at this mount level; each route inside
// is individually gated by requirePermission (candlestick_question_answer:ask/manage_content),
// same split as /portfolio-templates.
app.use('/candlestick-question-answer', requireAuth, rateLimiters, candlestickQuestionAnswerRoutes);

app.use(errorHandler);

export default app;
