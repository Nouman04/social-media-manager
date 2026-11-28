'use strict';

const express = require('express');
const router = express.Router();
const planController = require('../controllers/planController');
const passport = require('passport');

router.use((req, res, next) => {
  passport.authenticate('jwt', { session: false }, (err, user, info) => {
    req.user = user;
    next();
  })(req, res, next);
});

// ─── Plans CRUD ──────────────────────────────────────────────────────────────
// Plans are platform-wide: only a Super Admin may change them; anyone can read them (pricing).
const authenticate = require('../middleware/authenticate');
const requireSuperAdmin = require('../middleware/requireSuperAdmin');
const adminOnly = [authenticate, requireSuperAdmin];
router.post('/', ...adminOnly, planController.createPlan);
router.get('/', planController.getPlans);
router.get('/:uuid', planController.getPlanById);
router.put('/:uuid', ...adminOnly, planController.updatePlan);
router.delete('/:uuid', ...adminOnly, planController.deletePlan);

module.exports = router;
