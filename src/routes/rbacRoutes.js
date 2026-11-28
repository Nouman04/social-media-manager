const express = require('express');
const router = express.Router();
const rbacController = require('../controllers/rbacController');
const passport = require('passport');

router.use((req, res, next) => {
  passport.authenticate('jwt', { session: false }, (err, user, info) => {
    req.user = user;
    next();
  })(req, res, next);
});

/**
 * After a successful change to someone's roles/permissions, drop the cached
 * permission lists and push `permissions:updated` to the affected users so
 * their open app refetches without logging out.
 */
const { UserRole } = require('../../models');
const permissionService = require('../services/permissionService');
const refreshAfter = (affected) => async (req, res, next) => {
  // Resolved before the change: after deleting a role its user links are gone.
  let users = [];
  try { users = await affected(req); } catch (e) { console.warn('[rbac] affected users lookup failed:', e.message); }
  res.on('finish', () => {
    if (res.statusCode < 300 && users.length) permissionService.invalidate(users);
  });
  next();
};
const theUser = (req) => [Number(req.params.userId)];
const usersOfRole = async (req) =>
  (await UserRole.findAll({ where: { role_id: req.params.roleId || req.params.id }, attributes: ['user_id'] })).map((r) => r.user_id);

// Role CRUD
router.post('/roles', rbacController.createRole);
router.get('/roles', rbacController.getRoles);
router.get('/roles/:id', rbacController.getRoleById);
router.put('/roles/:id', rbacController.updateRole);
router.delete('/roles/:id', refreshAfter(usersOfRole), rbacController.deleteRole);

// Permission CRUD
// router.post('/permissions', rbacController.createPermission);
router.get('/permissions', rbacController.getPermissions);
router.get('/permissions/:id', rbacController.getPermissionById);
router.put('/permissions/:id', rbacController.updatePermission);
router.delete('/permissions/:id', rbacController.deletePermission);

// Role-Permission Associations
router.post('/roles/:roleId/permissions', refreshAfter(usersOfRole), rbacController.givePermissionsToRole);
router.delete('/roles/:roleId/permissions', refreshAfter(usersOfRole), rbacController.revokePermissionsFromRole);

// User Direct Permissions
router.post('/users/:userId/permissions', refreshAfter(theUser), rbacController.givePermissionsToUser);
router.delete('/users/:userId/permissions', refreshAfter(theUser), rbacController.revokePermissionsFromUser);

// User Roles Assignment
router.post('/users/:userId/roles', refreshAfter(theUser), rbacController.assignRolesToUser);
router.delete('/users/:userId/roles', refreshAfter(theUser), rbacController.removeRolesFromUser);

// Get User Roles & Permissions
router.get('/users/:userId/roles-permissions', rbacController.getUserRolesAndPermissions);

module.exports = router;
