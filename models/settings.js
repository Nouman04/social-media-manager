'use strict';

/**
 * Sessions and in-app notifications. Exports UserSession; Notification and
 * NotificationPreference register on sequelize.models (models/index.js picks them up).
 */
module.exports = (sequelize, DataTypes) => {
  const opts = (tableName) => ({ tableName, timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

  const UserSession = sequelize.define('UserSession', {
    uuid: { type: DataTypes.UUID, defaultValue: DataTypes.UUIDV4, allowNull: false, unique: true },
    user_id: { type: DataTypes.INTEGER, allowNull: false },
    user_agent: DataTypes.TEXT,
    device: DataTypes.STRING(60),
    browser: DataTypes.STRING(60),
    ip: DataTypes.STRING(64),
    location: DataTypes.STRING(120),
    last_active_at: { type: DataTypes.DATE, allowNull: false, defaultValue: DataTypes.NOW },
    expires_at: { type: DataTypes.DATE, allowNull: false },
    revoked_at: DataTypes.DATE,
  }, opts('user_sessions'));

  const Notification = sequelize.define('Notification', {
    id: { type: DataTypes.BIGINT.UNSIGNED, primaryKey: true, autoIncrement: true },
    user_id: { type: DataTypes.INTEGER, allowNull: false },
    business_id: DataTypes.INTEGER,
    type: { type: DataTypes.STRING(60), allowNull: false },
    title: { type: DataTypes.STRING(255), allowNull: false },
    body: DataTypes.STRING(200),
    link: DataTypes.STRING(255),
    data: DataTypes.JSON,
    actor_id: DataTypes.INTEGER,
    group_key: DataTypes.STRING(100),
    read_at: DataTypes.DATE,
  }, opts('notifications'));

  const NotificationPreference = sequelize.define('NotificationPreference', {
    user_id: { type: DataTypes.INTEGER, allowNull: false },
    type: { type: DataTypes.STRING(60), allowNull: false },
    in_app: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    email: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: false },
  }, opts('notification_preferences'));

  UserSession.associate = (models) => {
    UserSession.belongsTo(models.User, { foreignKey: 'user_id', as: 'user' });
    Notification.belongsTo(models.User, { foreignKey: 'actor_id', as: 'actor' });
  };

  return UserSession;
};
