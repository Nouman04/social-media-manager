'use strict';

/** /api/v1/ai-agent — business_id in the query (GET) or body (POST/PUT). */
const express = require('express');
const authenticate = require('../middleware/authenticate');
const authorizeBusiness = require('../middleware/authorizeBusiness');
const c = require('../controllers/aiAgentController');

const router = express.Router();
router.use(authenticate, authorizeBusiness);
router.get('/config', c.getConfig);
router.put('/config', c.saveConfig);
router.patch('/status', c.setStatus); // AI mode ON/OFF: { business_id, is_active }
router.post('/n8n/test', c.testN8n); // pings the saved n8n webhook: { business_id }
router.post('/chat', c.chat);
router.post('/resume', c.resume);
router.post('/reset', c.reset);

module.exports = router;
