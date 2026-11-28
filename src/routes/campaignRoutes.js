'use strict';

const express = require('express');
const router = express.Router();
const campaignController = require('../controllers/campaignController');
const authenticate = require('../middleware/authenticate');
const authorizeBusiness = require('../middleware/authorizeBusiness');

// WhatsApp template campaigns. Every route needs a signed-in member of the
// business in business_id (body for POST, query for GET).
router.use(authenticate, authorizeBusiness);
const can = require('../middleware/requirePermission');

/** POST /api/v1/campaigns/audience-preview — opted-in count + sample. */
router.post('/audience-preview', can('campaigns.create', 'campaigns.view'), campaignController.previewAudience);

/** POST /api/v1/campaigns/send-text — free-form text to ≤ 50 chosen contacts. */
router.post('/send-text', can('inbox.send_text', 'broadcasts.send'), campaignController.sendText);

/** GET /api/v1/campaigns — list. POST /api/v1/campaigns — create a draft. */
router.get('/', can('campaigns.view'), campaignController.listCampaigns);
router.post('/', can('campaigns.create'), campaignController.createCampaign);

/** GET /api/v1/campaigns/:id — campaign + delivery funnel. */
router.get('/:id', can('campaigns.view', 'campaigns.reports.view'), campaignController.getCampaign);

/** POST /api/v1/campaigns/:id/send — start (or resume) sending. */
router.post('/:id/send', can('campaigns.edit', 'broadcasts.send'), campaignController.sendCampaign);

/** GET /api/v1/campaigns/:id/recipients — per-recipient results. */
router.get('/:id/recipients', can('campaigns.view', 'campaigns.reports.view'), campaignController.getRecipients);

module.exports = router;
