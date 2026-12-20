import express from 'express';
import * as portfolioController from '../controllers/portfolio.controller';
import requirePermission, { requireAnyPermission } from '../middleware/requirePermission';

const router = express.Router();

router.get('/', portfolioController.list);
router.post('/', portfolioController.create);

// Portfolio Upload - Flex (CLAUDE.md's "Portfolio Upload - Flex" section) - registered before
// /:id so "flex" is never captured as an :id.
router.post('/flex', requirePermission('portfolio_upload:flex'), portfolioController.createFlex);

// "All Portfolio" consolidated view (read-only merge of the caller's own Active portfolios) - open to
// anyone who can use either Portfolio Upload path, no permission of its own. Registered before /:id
// so "consolidated" is never captured as an :id.
router.get('/consolidated', requireAnyPermission('portfolio_upload:legacy', 'portfolio_upload:flex'), portfolioController.getConsolidated);
router.post('/consolidated/refresh-prices', requireAnyPermission('portfolio_upload:legacy', 'portfolio_upload:flex'), portfolioController.refreshConsolidatedPrices);

// CSV download of the same merged view (2026-12) - same gate as the view itself. Must stay above
// /:id/export.csv so "consolidated" is never captured as an :id.
router.get('/consolidated/export.csv', requireAnyPermission('portfolio_upload:legacy', 'portfolio_upload:flex'), portfolioController.exportConsolidated);

router.get('/:id', portfolioController.getOne);
// CSV download of one portfolio (2026-12) - ownership-only gate, like every other /:id read.
router.get('/:id/export.csv', portfolioController.exportOne);
// Transaction History tab (Holdings table, next to Major/Minor) - no extra permission, same
// ownership-only gate as every other /:id route here.
router.get('/:id/transactions', portfolioController.getTransactionHistory);
router.put('/:id', portfolioController.update);
router.delete('/:id', portfolioController.remove);
// The owner's Delete action (Lifecycle status: Active -> Soft-Delete). Hides the portfolio; nothing is removed.
router.post('/:id/soft-delete', portfolioController.softDelete);
// Portfolio Upload - Legacy - was ungated until this permission existed (migration 024);
// granted to 'user' by default so nobody loses today's working import on rollout.
router.post('/:id/import', requirePermission('portfolio_upload:legacy'), portfolioController.importHoldings);
router.post('/:id/flex-template', requirePermission('portfolio_upload:flex'), portfolioController.saveFlexTemplate);
router.put('/:id/flex-template', requirePermission('portfolio_upload:flex'), portfolioController.changeFlexTemplate);
router.post('/:id/refresh-prices', portfolioController.refreshPrices);

export default router;
