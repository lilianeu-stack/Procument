import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pool from '../config/db.js';
import { roles } from '../seeds/roles.js';
import { permissions } from '../seeds/permissions.js';
import { rolePermissions } from '../seeds/role_permissions.js';

const databaseDirectory = fileURLToPath(new URL('../../database/', import.meta.url));

export async function migrateRbac(database = pool) {
  for (const migration of [
    '001_users.sql',
    '002_roles.sql',
    '003_permissions.sql',
    '004_user_roles.sql',
    '005_role_permissions.sql'
  ]) {
    const sql = await readFile(path.join(databaseDirectory, migration), 'utf8');
    for (const statement of sql.split(';').map((part) => part.trim()).filter(Boolean)) {
      await database.query(statement);
    }
  }

  await database.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name VARCHAR(100) PRIMARY KEY,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  const connection = await database.getConnection();
  try {
    await connection.beginTransaction();
    for (const [slug, name, description] of roles) {
      await connection.execute(
        'INSERT IGNORE INTO roles (slug, name, description) VALUES (?, ?, ?)',
        [slug, name, description]
      );
    }
    const [[retiredRoleCleanup]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-retired-counselor-alumni-v1'"
    );
    if (!retiredRoleCleanup) {
      await connection.execute('DELETE FROM roles WHERE slug IN (?, ?)', ['counselor', 'alumni']);
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-retired-counselor-alumni-v1')"
      );
    }
    for (const [actionSlug, action, subject, ownUserOnly, description] of permissions) {
      await connection.execute(
        `INSERT IGNORE INTO permissions
           (action_slug, action, subject, own_user_only, description)
         VALUES (?, ?, ?, ?, ?)`,
        [actionSlug, action, subject, ownUserOnly, description]
      );
    }
    const [[permissionSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-default-role-permissions-v1'"
    );
    if (!permissionSeed) {
      for (const [roleSlug, actionSlugs] of Object.entries(rolePermissions)) {
        for (const actionSlug of actionSlugs) {
          await connection.execute(
            `INSERT IGNORE INTO role_permissions (role_id, permission_id)
             SELECT r.id, p.id FROM roles r JOIN permissions p
               ON p.action_slug = ?
             WHERE r.slug = ?`,
            [actionSlug, roleSlug]
          );
        }
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-default-role-permissions-v1')"
      );
    }
    const [[userSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-user-role-backfill-v1'"
    );
    if (!userSeed) {
      await connection.execute(
        `INSERT IGNORE INTO user_roles (user_id, role_id)
         SELECT u.id, r.id FROM users u JOIN roles r ON r.slug = u.role`
      );
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-user-role-backfill-v1')"
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await migrateRbac();
    console.log('RBAC tables, roles, permissions, and existing user-role assignments are ready.');
  } finally {
    await pool.end();
  }
}
