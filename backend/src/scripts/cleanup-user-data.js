import dotenv from 'dotenv';
import mysql from 'mysql2/promise';
import { fileURLToPath } from 'node:url';

const envPath = fileURLToPath(new URL('../../.env', import.meta.url));
dotenv.config({ path: envPath });

const execute = process.argv.includes('--execute');

const preservedTables = new Set([
  'schema_migrations',
  'departments',
  'users',
  'roles',
  'permissions',
  'role_permissions',
  'user_roles',
  'user_permissions',
  'google_email_connection',
  'google_email_messages',
  'application_settings',
  'procurement_committee_members'
]);

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3307),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME,
  waitForConnections: true,
  connectionLimit: 5
});

function quoteIdentifier(identifier) {
  return `\`${String(identifier).replaceAll('`', '``')}\``;
}

try {
  const [tableRows] = await pool.query(
    `SELECT TABLE_NAME AS tableName
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_TYPE = 'BASE TABLE'
      ORDER BY TABLE_NAME`
  );

  const removableTables = tableRows
    .map((row) => row.tableName)
    .filter((tableName) => !preservedTables.has(tableName));

  const counts = [];
  for (const tableName of removableTables) {
    const [rows] = await pool.query(
      `SELECT COUNT(*) AS total FROM ${quoteIdentifier(tableName)}`
    );
    counts.push({ tableName, total: Number(rows[0].total) });
  }

  const populated = counts.filter((row) => row.total > 0);
  console.log(execute ? 'Removing user-entered data...' : 'Dry run: no data will be changed.');
  console.log(`Preserved account/system tables: ${[...preservedTables].sort().join(', ')}`);
  console.log(`Operational tables found: ${removableTables.length}`);
  console.log(`Populated operational tables: ${populated.length}`);

  for (const row of populated) {
    console.log(`  ${row.tableName}: ${row.total} row(s)`);
  }

  if (!execute) {
    console.log('Run again with --execute to apply the cleanup.');
  } else {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query('SET FOREIGN_KEY_CHECKS = 0');

      for (const { tableName } of counts) {
        await connection.query(`DELETE FROM ${quoteIdentifier(tableName)}`);
      }

      await connection.query('SET FOREIGN_KEY_CHECKS = 1');
      await connection.commit();
      console.log('Cleanup completed successfully.');
    } catch (error) {
      await connection.rollback();
      await connection.query('SET FOREIGN_KEY_CHECKS = 1');
      throw error;
    } finally {
      connection.release();
    }
  }
} finally {
  await pool.end();
}
