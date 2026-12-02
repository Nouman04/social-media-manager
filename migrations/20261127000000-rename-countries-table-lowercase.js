'use strict';

/**
 * The country migration used to create `Countries`. Windows MySQL lowercases
 * table names, but Linux is case-sensitive, so the seeder and model
 * (`countries`) could not find the table there. Rename it; no-op where the
 * table is already lowercase. MySQL moves foreign keys along with the rename.
 */
const exactNames = async (queryInterface) => {
  const [rows] = await queryInterface.sequelize.query(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND LOWER(TABLE_NAME) = 'countries'"
  );
  return rows.map((r) => r.name);
};

module.exports = {
  up: async (queryInterface) => {
    const names = await exactNames(queryInterface);
    if (names.includes('Countries') && !names.includes('countries')) {
      await queryInterface.renameTable('Countries', 'countries');
    }
  },

  // Nothing to undo: lowercase is the correct name everywhere.
  down: async () => {},
};
