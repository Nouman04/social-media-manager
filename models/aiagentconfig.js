'use strict';

module.exports = (sequelize, DataTypes) => {
  const AiAgentConfig = sequelize.define('AiAgentConfig', {
    business_id: { type: DataTypes.INTEGER, allowNull: false, unique: true },
    business_name: { type: DataTypes.STRING(255), allowNull: false },
    industry: { type: DataTypes.STRING(120), allowNull: false },
    description: DataTypes.TEXT,
    ticket_categories: { type: DataTypes.JSON, allowNull: false },
    required_fields: { type: DataTypes.JSON, allowNull: false },
    is_active: { type: DataTypes.BOOLEAN, allowNull: false, defaultValue: true },
    // Optional n8n booking-system link (services/n8nService). Secret is encrypted.
    n8n_webhook_url: DataTypes.STRING(500),
    n8n_secret: DataTypes.TEXT,
    n8n_actions: DataTypes.JSON,
  }, { tableName: 'ai_agent_configs', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

  // The secret never leaves the server; the API only says whether one is saved.
  AiAgentConfig.prototype.toJSON = function toJSON() {
    const { n8n_secret, ...rest } = this.get();
    return { ...rest, n8n_secret_set: Boolean(n8n_secret) };
  };

  return AiAgentConfig;
};
