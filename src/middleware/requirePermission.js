'use strict';

const permissions = require('../services/permissionService');

/**
 * Server-side RBAC. Run after authenticate + authorizeBusiness (needs req.businessId).
 * Passes when the user has ANY of the given permission keys in that business
 * (owner / Super Admin have all). Otherwise 403 naming what is missing.
 *
 *   router.get('/', requirePermission('tickets.view'), handler)
 */
const requirePermission = (...keys) => async (req, res, next) => {
  try {
    if (await permissions.hasAny(req.user.id, req.businessId, keys)) return next();
    return res.status(403).json({
      success: false,
      message: `Forbidden: you need the ${keys.join(' or ')} permission`,
      required: keys,
    });
  } catch (err) {
    return next(err);
  }
};

module.exports = requirePermission;
