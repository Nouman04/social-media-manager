'use strict';

const express = require('express');
const router = express.Router();
const subscriptionController = require('../controllers/subscriptionController');
const passport = require('passport');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const authenticate = require('../middleware/authenticate');
const authorizeBusiness = require('../middleware/authorizeBusiness');
const requestController = require('../controllers/subscriptionRequestController');

// Payment receipt: image or PDF, max 5 MB, served from /public/uploads/receipts.
const receiptUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const dir = path.join(__dirname, '../public/uploads/receipts');
      require('fs').mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) =>
      cb(null, `${Date.now()}-${crypto.randomBytes(6).toString('hex')}${path.extname(file.originalname).toLowerCase()}`),
  }),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'].includes(file.mimetype);
    cb(ok ? null : Object.assign(new Error('receipt must be a JPG, PNG, WEBP or PDF'), { status: 400 }), ok);
  },
}).single('receipt');

const handleReceipt = (req, res, next) =>
  receiptUpload(req, res, (err) => {
    if (!err) return next();
    const message = err.code === 'LIMIT_FILE_SIZE' ? 'receipt must be 5 MB or smaller' : err.message;
    return res.status(400).json({ success: false, message: 'Validation failed', details: [message] });
  });

// ─── Subscription requests (manual approval) ─────────────────────────────────
// Declared before the loose JWT middleware and `/:id` so these use the strict guards.
const can = require('../middleware/requirePermission');
router.post('/requests', authenticate, handleReceipt, authorizeBusiness, can('subscription.create'), requestController.createRequest);
router.get('/requests', authenticate, authorizeBusiness, can('billing.view'), requestController.listBusinessRequests);
router.patch('/requests/:id/cancel', authenticate, authorizeBusiness, can('subscription.cancel'), requestController.cancelRequest);

// Business-scoped routes name the business in the URL: resolve it, then run the usual member guard.
const { Business, Subscription } = require('../../models');
const businessFromParam = (req, res, next) => {
  req.query.business_uuid = req.params.businessUuid;
  return authorizeBusiness.byUuid(req, res, next);
};
const businessOfSubscription = async (req, res, next) => {
  try {
    const sub = /^[0-9a-f-]{36}$/i.test(req.params.uuid)
      ? await Subscription.findOne({ where: { uuid: req.params.uuid.toLowerCase() }, attributes: ['business_id'] })
      : null;
    if (!sub) return subscriptionController.cancelSubscription(req, res); // answers 400 / 404 itself
    const business = await Business.findByPk(sub.business_id, { attributes: ['uuid'] });
    req.query.business_uuid = business.uuid;
    return authorizeBusiness.byUuid(req, res, next);
  } catch (err) {
    return next(err);
  }
};
const requireSuperAdmin = require('./../middleware/requireSuperAdmin');
const adminOnly = [authenticate, requireSuperAdmin];

router.use((req, res, next) => {
  passport.authenticate('jwt', { session: false }, (err, user, info) => {
    req.user = user;
    next();
  })(req, res, next);
});

// ─── Subscriptions CRUD ──────────────────────────────────────────────────────
// Stripe Checkout disabled: plans now go through /subscriptions/requests (manual approval).
// router.post('/checkout', subscriptionController.createCheckoutSession);
// router.get('/checkout/confirm', subscriptionController.confirmCheckout);
// Setting / listing subscriptions of any business is a Super Admin job;
// a business member sees its own billing and can cancel.
router.post('/create', ...adminOnly, subscriptionController.createSubscription);
router.get('/', ...adminOnly, subscriptionController.getSubscriptions);
router.get('/business/:businessUuid', authenticate, businessFromParam, can('billing.view'), subscriptionController.getBusinessSubscription);
router.get('/:uuid', ...adminOnly, subscriptionController.getSubscriptionById);
router.put('/:uuid', ...adminOnly, subscriptionController.updateSubscription);
router.patch('/:uuid/cancel', authenticate, businessOfSubscription, can('subscription.cancel'), subscriptionController.cancelSubscription);

module.exports = router;
