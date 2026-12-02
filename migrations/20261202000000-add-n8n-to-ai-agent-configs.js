'use strict';

/** Optional n8n booking-system link for the AI agent (all null = not connected). */
module.exports = {
  up: async (queryInterface, Sequelize) => {
    await queryInterface.addColumn('ai_agent_configs', 'n8n_webhook_url', { type: Sequelize.STRING(500), allowNull: true, comment: 'Production URL of the business\'s n8n Webhook node' });
    await queryInterface.addColumn('ai_agent_configs', 'n8n_secret', { type: Sequelize.TEXT, allowNull: true, comment: 'AES-256-GCM encrypted (helpers/secretBox); sent as X-SMM-Secret' });
    await queryInterface.addColumn('ai_agent_configs', 'n8n_actions', { type: Sequelize.JSON, allowNull: true, comment: '["check_availability","create_booking","get_my_bookings","cancel_booking"]' });
  },

  down: async (queryInterface) => {
    await queryInterface.removeColumn('ai_agent_configs', 'n8n_actions');
    await queryInterface.removeColumn('ai_agent_configs', 'n8n_secret');
    await queryInterface.removeColumn('ai_agent_configs', 'n8n_webhook_url');
  },
};
