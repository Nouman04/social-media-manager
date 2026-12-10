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
  }, { tableName: 'ai_agent_configs', timestamps: true, createdAt: 'created_at', updatedAt: 'updated_at' });

  return AiAgentConfig;
};
