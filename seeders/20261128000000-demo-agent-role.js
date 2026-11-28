'use strict';

/**
 * Demo RBAC data: an "Agent" role in alice@example.com's first business,
 * given to bilal@example.com. Owners and Super Admins already have every
 * permission; this lets you test a limited member. Safe to re-run.
 *   npm run seed:one -- 20261128000000-demo-agent-role.js
 */
const AGENT_PERMISSIONS = [
  'inbox.view', 'inbox.send_text', 'inbox.add_note', 'inbox.change_status',
  'contacts.view', 'tickets.view', 'tickets.create', 'tickets.edit', 'deals.view',
];

module.exports = {
  up: async () => {
    const db = require('../models');
    const { User, Business, BusinessUser, Role, Permission, RolePermission, UserRole } = db;

    const alice = await User.findOne({ where: { email: 'alice@example.com' } });
    const bilal = await User.findOne({ where: { email: 'bilal@example.com' } });
    if (!alice || !bilal) throw new Error('Run the demo-verified-users seeder first');
    const business = await Business.findOne({ where: { created_by: alice.id }, order: [['id', 'ASC']] });
    if (!business) throw new Error('Create a business for alice@example.com first');

    const [link] = await BusinessUser.findOrCreate({
      where: { business_id: business.id, user_id: bilal.id },
      defaults: { business_id: business.id, user_id: bilal.id, is_owner: false, is_active: true },
    });
    if (!link.is_active) await link.update({ is_active: true });

    const [role] = await Role.findOrCreate({ where: { name: 'Agent', business_id: business.id }, defaults: { name: 'Agent', business_id: business.id } });
    const perms = await Permission.findAll({ where: { name: AGENT_PERMISSIONS } });
    for (const p of perms) {
      await RolePermission.findOrCreate({ where: { role_id: role.id, permission_id: p.id }, defaults: { role_id: role.id, permission_id: p.id } });
    }
    await UserRole.findOrCreate({ where: { user_id: bilal.id, role_id: role.id }, defaults: { user_id: bilal.id, role_id: role.id } });
  },

  down: async () => {
    const db = require('../models');
    const roles = await db.Role.findAll({ where: { name: 'Agent' } });
    for (const r of roles) await r.destroy();
  },
};
