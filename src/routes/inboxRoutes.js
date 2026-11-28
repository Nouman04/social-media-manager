'use strict';

const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/authenticate');
const authorizeBusiness = require('../middleware/authorizeBusiness');
const can = require('../middleware/requirePermission');
const ctrl = require('../controllers/inboxController');

// business_uuid in the query for GET, in the body otherwise.
router.use(authenticate, authorizeBusiness.byUuid);

const VIEW = can('inbox.view');
const MANAGE = can('inbox.assign', 'inbox.reassign', 'inbox.change_status');

router.get('/conversations', VIEW, ctrl.list);
router.get('/counts', VIEW, ctrl.counts);
router.post('/read-all', VIEW, ctrl.readAll);
router.post('/conversations/bulk', MANAGE, ctrl.bulk);

router.get('/conversations/:id', VIEW, ctrl.get);
router.patch('/conversations/:id', MANAGE, ctrl.update);
router.get('/conversations/:id/messages', VIEW, ctrl.messages);
router.post('/conversations/:id/read', VIEW, ctrl.read);
router.post('/conversations/:id/unread', VIEW, ctrl.unread);
router.get('/conversations/:id/notes', VIEW, ctrl.notes);
router.post('/conversations/:id/notes', can('inbox.add_note'), ctrl.addNote);
router.get('/conversations/:id/activity', VIEW, ctrl.activity);

module.exports = router;
