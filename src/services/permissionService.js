'use strict';

/**
 * Effective permissions of a user in one business.
 *
 *   permissions = permissions of the user's roles in that business (and global
 *                 roles) + the user's direct permissions, de-duplicated.
 *   Business owner and Super Admin → ["*"] (everything).
 *
 * Revoking = deleting the row (rbac revoke endpoints), so there is no separate
 * "revoked" list to subtract. Results are cached briefly; rbac changes call
 * invalidate() and push `permissions:updated` to the user.
 */
const { Op } = require('sequelize');
const { User, Role, Permission, Business, BusinessUser } = require('../../models');
const realtime = require('../helpers/realtime');

const TTL_MS = 30 * 1000;
const cache = new Map(); // `${userId}:${businessId}` → { at, value }

const isSuperAdmin = (roles) => roles.some((r) => r.name === 'super_admin');

/** Owner of the business (created_by or an is_owner membership). */
const isOwner = async (userId, businessId) => {
  if (!businessId) return false;
  const business = await Business.findByPk(businessId, { attributes: ['created_by'] });
  if (!business) return false;
  if (business.created_by === userId) return true;
  return Boolean(await BusinessUser.findOne({ where: { business_id: businessId, user_id: userId, is_owner: true, is_active: true }, attributes: ['id'] }));
};

/**
 * @returns {Promise<{ is_super_admin, is_owner, roles: [{id,name}], permissions: string[] }>}
 * permissions is ["*"] for owners and Super Admins.
 */
const effective = async (userId, businessId = null) => {
  const key = `${userId}:${businessId || ''}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;

  const user = await User.findByPk(userId, {
    attributes: ['id'],
    include: [
      {
        model: Role, as: 'roles', attributes: ['id', 'name', 'business_id'], through: { attributes: [] },
        include: [{ model: Permission, as: 'permissions', attributes: ['name'], through: { attributes: [] } }],
      },
      { model: Permission, as: 'permissions', attributes: ['name'], through: { attributes: [] } },
    ],
  });
  if (!user) return { is_super_admin: false, is_owner: false, roles: [], permissions: [] };

  // Roles of this business, plus global roles (business_id null).
  const roles = user.roles.filter((r) => r.business_id == null || r.business_id === Number(businessId));
  const superAdmin = isSuperAdmin(roles);
  const owner = await isOwner(userId, businessId);

  let permissions;
  if (superAdmin || owner) permissions = ['*'];
  else {
    const set = new Set(user.permissions.map((p) => p.name));
    roles.forEach((r) => r.permissions.forEach((p) => set.add(p.name)));
    permissions = [...set].sort();
  }

  const value = {
    is_super_admin: superAdmin,
    is_owner: owner,
    roles: roles.map((r) => ({ id: r.id, name: r.name })),
    permissions,
  };
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 5000) cache.delete(cache.keys().next().value);
  return value;
};

/** True if the user has ANY of the given permission keys in the business. */
const hasAny = async (userId, businessId, keys) => {
  const { permissions } = await effective(userId, businessId);
  if (permissions.includes('*')) return true;
  return [].concat(keys).some((k) => permissions.includes(k));
};

/** Drop cached results and tell the user's open apps to refetch. */
const invalidate = (userIds) => {
  const ids = [].concat(userIds).map(Number);
  for (const k of [...cache.keys()]) if (ids.includes(Number(k.split(':')[0]))) cache.delete(k);
  ids.forEach((id) => realtime.emitToUser(id, 'permissions:updated', { user_id: id }));
};

/** Active members (incl. owner) of a business who have any of `keys` (empty keys → everyone). */
const membersWith = async (businessId, keys = []) => {
  const business = await Business.findByPk(businessId, { attributes: ['created_by'] });
  if (!business) return [];
  const links = await BusinessUser.findAll({ where: { business_id: businessId, is_active: true }, attributes: ['user_id'] });
  const ids = [...new Set([business.created_by, ...links.map((l) => l.user_id)])];
  if (!keys.length) return ids;
  const out = [];
  for (const id of ids) if (await hasAny(id, businessId, keys)) out.push(id);
  return out;
};

/** Owners + members who can manage settings — "admins" for notifications. */
const admins = (businessId) => membersWith(businessId, ['settings.edit', 'company.edit']);

/** Users holding the super_admin role. */
const superAdminIds = async () => {
  const users = await User.findAll({
    attributes: ['id'],
    include: [{ model: Role, as: 'roles', where: { name: 'super_admin' }, attributes: [], through: { attributes: [] } }],
  });
  return users.map((u) => u.id);
};

module.exports = { effective, hasAny, invalidate, membersWith, admins, superAdminIds, isOwner, Op };
