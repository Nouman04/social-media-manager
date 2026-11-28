'use strict';

const express = require('express');
const router = express.Router();
const authenticate = require('../middleware/authenticate');
const authorizeBusiness = require('../middleware/authorizeBusiness');
const can = require('../middleware/requirePermission');
const ctrl = require('../controllers/inboxController');

// business_uuid in the query for GET/DELETE, in the body otherwise.
router.use(authenticate, authorizeBusiness.byUuid);

const MANAGE = can('contacts.tags.manage');

router.get('/', can('inbox.view', 'contacts.view', 'deals.view', 'tickets.view'), ctrl.listTags);
router.post('/', MANAGE, ctrl.createTag);
router.put('/:uuid', MANAGE, ctrl.updateTag);
router.delete('/:uuid', MANAGE, ctrl.deleteTag);

module.exports = router;
