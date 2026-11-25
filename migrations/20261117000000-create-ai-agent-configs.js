'use strict';

/**
 * AI Agent config: one row per business. Read on every AI request and injected
 * into the system prompt and the create_ticket tool schema.
 */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.createTable('ai_agent_configs', {
      id: { type: Sequelize.INTEGER, primaryKey: true, autoIncrement: true, allowNull: false },
      business_id: {
        type: Sequelize.INTEGER, allowNull: false, unique: true,
        references: { model: 'businesses', key: 'id' }, onUpdate: 'CASCADE', onDelete: 'CASCADE',
      },
      business_name: { type: Sequelize.STRING(255), allowNull: false },
      industry: { type: Sequelize.STRING(120), allowNull: false, comment: 'e.g. Dental Clinic, AC Repair' },
      description: { type: Sequelize.TEXT, allowNull: true, comment: 'Services, timings, policies the AI may share' },
      ticket_categories: { type: Sequelize.JSON, allowNull: false, comment: '["Repair Request", "Appointment Booking"]' },
      required_fields: { type: Sequelize.JSON, allowNull: false, comment: '[{ key, label, description }]' },
      is_active: { type: Sequelize.BOOLEAN, allowNull: false, defaultValue: true },
      created_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP') },
      updated_at: { type: Sequelize.DATE, allowNull: false, defaultValue: Sequelize.literal('CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP') },
    });
  },

  down: async (queryInterface) => {
    await queryInterface.dropTable('ai_agent_configs');
  },
};
