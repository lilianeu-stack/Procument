import 'dotenv/config';
import pool from '../config/db.js';
import { migrateGoogleRefreshTokenKey } from '../services/google-email.js';

try {
  const migrated = await migrateGoogleRefreshTokenKey();
  console.info(migrated
    ? 'Google refresh token encryption key migration completed.'
    : 'No Google refresh token required migration.');
} catch (error) {
  const code = /^[A-Z0-9_]{1,64}$/.test(error?.code || '') ? error.code : 'TOKEN_KEY_MIGRATION_FAILED';
  console.error(`Google refresh token encryption key migration failed (${code}). No token value was logged.`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
