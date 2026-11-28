'use strict';

const express = require('express');
const router = express.Router();
const settings = require('../controllers/settingsController');
const authenticate = require('../middleware/authenticate');

// Every route is about the signed-in user.
router.use(authenticate);

// ─── Profile ──────────────────────────────────────────────────────────────────
router.get('/me', settings.getMe);
router.patch('/me', settings.updateMe);
router.post('/me/avatar', settings.imageUpload(settings.AVATAR_DIR), settings.uploadAvatar);
router.delete('/me/avatar', settings.deleteAvatar);
router.post('/me/email', settings.requestEmailChange);
router.post('/me/email/verify', settings.verifyEmailChange);

// ─── Security ─────────────────────────────────────────────────────────────────
router.post('/me/password', settings.changePassword);
router.patch('/me/2fa', settings.setTwoFactor);
router.get('/me/sessions', settings.listSessions);
router.delete('/me/sessions', settings.revokeOtherSessions); // ?others=true
router.delete('/me/sessions/:id', settings.revokeSession);

// ─── Permissions & notification preferences ──────────────────────────────────
router.get('/me/permissions', settings.myPermissions);
router.get('/me/notification-preferences', settings.getPreferences);
router.put('/me/notification-preferences', settings.setPreferences);

module.exports = router;
