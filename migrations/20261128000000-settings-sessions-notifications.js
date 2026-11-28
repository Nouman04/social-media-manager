'use strict';

/**
 * Settings, sessions and in-app notifications.
 *
 * 1. business profile: the old migration created `BusinessProfiles` (lower-cased
 *    to `businessprofiles` on Windows) while the model reads `business_profiles`,
 *    so GET/PATCH /business/:id/profile failed with 500. Rename it and add the
 *    Workspace fields (timezone, currency, business_hours).
 * 2. users: 2FA switch and verified email change.
 * 3. user_sessions: one row per login; the JWT carries its uuid as `sid` so a
 *    revoked session stops working at once.
 * 4. notifications + notification_preferences.
 */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    const ts = {
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP') },
    };
    const fk = (model, { allowNull = true, onDelete = 'SET NULL' } = {}) => ({
      type: Sequelize.INTEGER, allowNull, references: { model, key: 'id' }, onUpdate: 'CASCADE', onDelete,
    });
    const [tables] = await queryInterface.sequelize.query(
      "SELECT TABLE_NAME AS t FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) IN ('businessprofiles', 'business_profiles')"
    );
    const names = tables.map((r) => r.t);

    // ── 1. business profile ────────────────────────────────────────────────
    if (!names.some((n) => n.toLowerCase() === 'business_profiles')) {
      const old = names.find((n) => n.toLowerCase() === 'businessprofiles');
      if (old) await queryInterface.renameTable(old, 'business_profiles');
      else {
        await queryInterface.createTable('business_profiles', {
          id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
          business_id: fk('businesses', { allowNull: false, onDelete: 'CASCADE' }),
          NTN: { type: Sequelize.STRING, allowNull: true },
          logo: { type: Sequelize.TEXT, allowNull: true },
          country_id: fk('countries'),
          ...ts,
        });
      }
    }
    await queryInterface.addColumn('business_profiles', 'timezone', { type: Sequelize.STRING(64), allowNull: true });
    await queryInterface.addColumn('business_profiles', 'currency', { type: Sequelize.STRING(3), allowNull: true });
    await queryInterface.addColumn('business_profiles', 'business_hours', {
      type: Sequelize.JSON, allowNull: true, comment: '[{ day: 0-6, open: "09:00", close: "18:00", closed: false }]',
    });

    // ── 2. users ───────────────────────────────────────────────────────────
    // Login has always sent an email code, so existing users keep 2FA on.
    await queryInterface.addColumn('users', 'two_factor_enabled', { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true });
    await queryInterface.addColumn('users', 'pending_email', { type: Sequelize.STRING, allowNull: true });
    await queryInterface.addColumn('users', 'email_change_code', { type: Sequelize.STRING(6), allowNull: true });
    await queryInterface.addColumn('users', 'email_change_expires_at', { type: Sequelize.DATE, allowNull: true });

    // ── 3. sessions ────────────────────────────────────────────────────────
    await queryInterface.createTable('user_sessions', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      uuid: { type: Sequelize.CHAR(36), allowNull: false, unique: true, comment: 'Goes in the JWT as `sid`' },
      user_id: fk('users', { allowNull: false, onDelete: 'CASCADE' }),
      user_agent: { type: Sequelize.TEXT, allowNull: true },
      device: { type: Sequelize.STRING(60), allowNull: true },
      browser: { type: Sequelize.STRING(60), allowNull: true },
      ip: { type: Sequelize.STRING(64), allowNull: true },
      location: { type: Sequelize.STRING(120), allowNull: true },
      last_active_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      expires_at: { type: Sequelize.DATE, allowNull: false },
      revoked_at: { type: Sequelize.DATE, allowNull: true },
      ...ts,
    });
    await queryInterface.addIndex('user_sessions', ['user_id', 'revoked_at'], { name: 'idx_sessions_user' });

    // ── 4. notifications ───────────────────────────────────────────────────
    await queryInterface.createTable('notifications', {
      id: { type: Sequelize.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true, allowNull: false },
      user_id: fk('users', { allowNull: false, onDelete: 'CASCADE' }),
      business_id: fk('businesses', { allowNull: true, onDelete: 'CASCADE' }),
      type: { type: Sequelize.STRING(60), allowNull: false },
      title: { type: Sequelize.STRING(255), allowNull: false },
      body: { type: Sequelize.STRING(200), allowNull: true },
      link: { type: Sequelize.STRING(255), allowNull: true },
      data: { type: Sequelize.JSON, allowNull: true },
      actor_id: fk('users'),
      group_key: { type: Sequelize.STRING(100), allowNull: true, comment: 'Unread rows with the same key are updated, not duplicated (message.inbound)' },
      read_at: { type: Sequelize.DATE, allowNull: true },
      ...ts,
    });
    await queryInterface.addIndex('notifications', ['user_id', 'business_id', 'read_at', 'created_at'], { name: 'idx_notifications_feed' });
    await queryInterface.addIndex('notifications', ['user_id', 'group_key', 'read_at'], { name: 'idx_notifications_group' });
    await queryInterface.addIndex('notifications', ['created_at'], { name: 'idx_notifications_created' });

    await queryInterface.createTable('notification_preferences', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      user_id: fk('users', { allowNull: false, onDelete: 'CASCADE' }),
      type: { type: Sequelize.STRING(60), allowNull: false },
      in_app: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      email: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: false },
      ...ts,
    });
    await queryInterface.addIndex('notification_preferences', ['user_id', 'type'], { unique: true, name: 'uq_notif_pref_user_type' });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('notification_preferences');
    await queryInterface.dropTable('notifications');
    await queryInterface.dropTable('user_sessions');
    for (const col of ['two_factor_enabled', 'pending_email', 'email_change_code', 'email_change_expires_at']) {
      await queryInterface.removeColumn('users', col);
    }
    for (const col of ['timezone', 'currency', 'business_hours']) {
      await queryInterface.removeColumn('business_profiles', col);
    }
  },
};
