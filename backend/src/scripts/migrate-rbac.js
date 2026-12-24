import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pool from '../config/db.js';
import { roles } from '../seeds/roles.js';
import { permissions } from '../seeds/permissions.js';
import { accessRolePermissions, rolePermissions } from '../seeds/role_permissions.js';
import { USER_ROLES } from '../utils/roles.js';

const databaseDirectory = fileURLToPath(new URL('../../database/', import.meta.url));

export async function migrateRbac(database = pool) {
  for (const migration of [
    '001_users.sql',
    '002_roles.sql',
    '003_permissions.sql',
    '004_user_roles.sql',
    '005_role_permissions.sql',
    '006_user_permissions.sql'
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
        `INSERT INTO roles (slug, name, description) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE name = VALUES(name), description = VALUES(description)`,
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
    const [[supervisorGoodsReceiptPermissionSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-supervisor-goods-receipts-v1'"
    );
    if (!supervisorGoodsReceiptPermissionSeed) {
      await connection.execute(
        `INSERT IGNORE INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM roles r
         JOIN permissions p ON p.action_slug = 'review_goods_receipts'
         WHERE r.slug = 'supervisor'`
      );
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-supervisor-goods-receipts-v1')"
      );
    }
    const [[requesterRequisitionPermissionSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-requester-own-requisitions-v2'"
    );
    if (!requesterRequisitionPermissionSeed) {
      for (const actionSlug of ['read_requisitions', 'create_requisitions']) {
        await connection.execute(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r
           JOIN permissions p ON p.action_slug = ? AND p.own_user_only = TRUE
           WHERE r.slug = 'requestor'`,
          [actionSlug]
        );
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-requester-own-requisitions-v2')"
      );
    }
    const [[notificationSelfServiceSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-notification-self-service-v1'"
    );
    if (!notificationSelfServiceSeed) {
      for (const [roleSlug, actionSlugs] of Object.entries(accessRolePermissions)) {
        if (!actionSlugs.includes('create_notifications')) continue;
        await connection.execute(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r
           JOIN permissions p ON p.action_slug = 'create_notifications' AND p.own_user_only = TRUE
           WHERE r.slug = ?`,
          [roleSlug]
        );
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-notification-self-service-v1')"
      );
    }
    const [[auditorPermissionSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-auditor-permissions-v1'"
    );
    if (!auditorPermissionSeed) {
      for (const actionSlug of rolePermissions.auditor || []) {
        await connection.execute(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r JOIN permissions p ON p.action_slug = ?
           WHERE r.slug = 'auditor'`,
          [actionSlug]
        );
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-auditor-permissions-v1')"
      );
    }
    const [[auditorAuditLogPermissionSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-auditor-audit-log-permission-v2'"
    );
    if (!auditorAuditLogPermissionSeed) {
      await connection.execute(
        `INSERT IGNORE INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM roles r
         JOIN permissions p ON p.action_slug = 'read_audit_logs'
         WHERE r.slug = 'auditor'`
      );
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-auditor-audit-log-permission-v2')"
      );
    }
    const [[auditorNotificationPermissionSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-auditor-notification-permission-v1'"
    );
    if (!auditorNotificationPermissionSeed) {
      await connection.execute(
        `INSERT IGNORE INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM roles r
         JOIN permissions p ON p.action_slug = 'read_notifications'
         WHERE r.slug = 'auditor'`
      );
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-auditor-notification-permission-v1')"
      );
    }
    const [[pettyCashPermissionSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-petty-cash-permissions-v1'"
    );
    if (!pettyCashPermissionSeed) {
      // The Petty Cash role was added after rbac-feature-access-v1 had already
      // been recorded on some databases, so it never received its documented
      // permissions. Without them every Petty Cash portal request (including
      // its personal notifications) was answered with 403. Grant only the
      // missing defaults; any permissions an administrator added stay intact.
      for (const actionSlug of rolePermissions.petty_cash || []) {
        await connection.execute(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r JOIN permissions p ON p.action_slug = ?
           WHERE r.slug = 'petty_cash'`,
          [actionSlug]
        );
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-petty-cash-permissions-v1')"
      );
    }
    const [[pettyCashEmergencyPermissionSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-petty-cash-emergency-payments-v1'"
    );
    if (!pettyCashEmergencyPermissionSeed) {
      for (const actionSlug of ['read_emergency_payments', 'manage_emergency_payments']) {
        await connection.execute(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r JOIN permissions p ON p.action_slug = ?
           WHERE r.slug = 'petty_cash'`,
          [actionSlug]
        );
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-petty-cash-emergency-payments-v1')"
      );
    }
    const [[featureAccessSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-feature-access-v1'"
    );
    if (!featureAccessSeed) {
      for (const [roleSlug, actionSlugs] of Object.entries(accessRolePermissions)) {
        for (const actionSlug of actionSlugs) {
          await connection.execute(
            `INSERT IGNORE INTO role_permissions (role_id, permission_id)
             SELECT r.id, p.id FROM roles r JOIN permissions p ON p.action_slug = ?
             WHERE r.slug = ?`,
            [actionSlug, roleSlug]
          );
        }
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-feature-access-v1')"
      );
    }
    // Document Archive is a new independent permission. Earlier RBAC seeds have
    // already been marked complete, so this marker-guarded migration grants the
    // documented default (Administrator only) without touching Finance or any
    // other role that must receive it explicitly from Access Control.
    const [[documentArchivePermissionSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-document-archive-permission-v1'"
    );
    if (!documentArchivePermissionSeed) {
      for (const [roleSlug, actionSlugs] of Object.entries(rolePermissions)) {
        if (!actionSlugs.includes('read_document_archive')) continue;
        await connection.execute(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r JOIN permissions p
             ON p.action_slug = 'read_document_archive'
           WHERE r.slug = ?`,
          [roleSlug]
        );
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-document-archive-permission-v1')"
      );
    }
    const [[procurementRequestAccessSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-procurement-request-access-v1'"
    );
    if (!procurementRequestAccessSeed) {
      for (const roleSlug of ['admin', 'procurement']) {
        await connection.execute(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r JOIN permissions p
             ON p.action_slug = 'review_procurement_requests'
           WHERE r.slug = ?`,
          [roleSlug]
        );
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-procurement-request-access-v1')"
      );
    }
    const [[departmentReviewSeedCleanup]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-department-review-seed-cleanup-v1'"
    );
    if (!departmentReviewSeedCleanup) {
      await connection.execute(
        `DELETE rp FROM role_permissions rp
         JOIN roles r ON r.id = rp.role_id
         JOIN permissions p ON p.id = rp.permission_id
         WHERE r.slug IN ('admin', 'procurement')
           AND p.action_slug = 'review_requisitions'
           AND rp.granted_by IS NULL`
      );
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-department-review-seed-cleanup-v1')"
      );
    }
    // Several roles were created or extended after their seed markers had
    // already been recorded, so some documented defaults never reached the
    // database (Petty Cash profile/notification grants, Procurement
    // read_users, Auditor notifications, Supervisor read_inventory for the
    // department stock pages). Grant every role its documented
    // defaults once more; INSERT IGNORE keeps every grant an administrator
    // added or removed through Access Control intact except for re-adding
    // the defaults listed in seeds/role_permissions.js.
    const [[roleDefaultsBackfill]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-role-defaults-backfill-v4'"
    );
    if (!roleDefaultsBackfill) {
      for (const [roleSlug, actionSlugs] of Object.entries(rolePermissions)) {
        for (const actionSlug of actionSlugs) {
          await connection.execute(
            `INSERT IGNORE INTO role_permissions (role_id, permission_id)
             SELECT r.id, p.id FROM roles r JOIN permissions p ON p.action_slug = ?
             WHERE r.slug = ?`,
            [actionSlug, roleSlug]
          );
        }
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-role-defaults-backfill-v4')"

      );
    }
    const [[meetingPermissionSeed]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-meeting-permissions-v1'"
    );
    if (!meetingPermissionSeed) {
      for (const [roleSlug, actionSlugs] of Object.entries(rolePermissions)) {
        if (!actionSlugs.includes('read_meetings') && !actionSlugs.includes('manage_meetings')) continue;
        for (const actionSlug of actionSlugs.filter((slug) =>
          slug === 'read_meetings' || slug === 'manage_meetings')) {
          await connection.execute(
            `INSERT IGNORE INTO role_permissions (role_id, permission_id)
             SELECT r.id, p.id FROM roles r JOIN permissions p ON p.action_slug = ?
             WHERE r.slug = ?`,
            [actionSlug, roleSlug]
          );
        }
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-meeting-permissions-v1')"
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

    const [[approverMigration]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-approver-department-only-v1'"
    );
    if (!approverMigration) {
      const [[approverRole]] = await connection.execute(
        "SELECT id FROM roles WHERE slug = 'approver' LIMIT 1"
      );
      if (!approverRole) throw new Error('The Approver role is required for the department-approval migration.');

      const [[legacyHodRole]] = await connection.execute(
        "SELECT id FROM roles WHERE slug = 'head_of_department' LIMIT 1"
      );
      await connection.execute(
        "UPDATE users SET role = 'approver' WHERE role = 'head_of_department'"
      );
      if (legacyHodRole) {
        await connection.execute(
          `INSERT IGNORE INTO user_roles (user_id, role_id, granted_by, created_at)
           SELECT user_id, ?, granted_by, created_at
             FROM user_roles WHERE role_id = ?`,
          [approverRole.id, legacyHodRole.id]
        );
        await connection.execute('DELETE FROM user_roles WHERE role_id = ?', [legacyHodRole.id]);
        await connection.execute('DELETE FROM role_permissions WHERE role_id = ?', [legacyHodRole.id]);
        await connection.execute('DELETE FROM roles WHERE id = ?', [legacyHodRole.id]);
      }

      await connection.execute(
        `INSERT IGNORE INTO user_roles (user_id, role_id)
         SELECT id, ? FROM users WHERE role = 'approver'`,
        [approverRole.id]
      );
      await connection.execute('DELETE FROM role_permissions WHERE role_id = ?', [approverRole.id]);
      for (const actionSlug of rolePermissions.approver || []) {
        await connection.execute(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT ?, id FROM permissions WHERE action_slug = ?`,
          [approverRole.id, actionSlug]
        );
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-approver-department-only-v1')"
      );
    }
    // Requester was merged into Supervisor: Supervisors now create, track and
    // forward their own requests. Existing Requester users and grants move to
    // Supervisor, then the legacy role row is removed. This is a one-time,
    // marker-guarded migration so later administrator edits stay intact.
    const [[requesterMerge]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'rbac-requester-merged-into-supervisor-v1'"
    );
    if (!requesterMerge) {
      const [[supervisorRole]] = await connection.execute(
        "SELECT id FROM roles WHERE slug = 'supervisor' LIMIT 1"
      );
      if (!supervisorRole) throw new Error('The Supervisor role is required for the Requester merge migration.');

      // Promote every user that held the Requester role, whether recorded on
      // users.role, user_roles, or both.
      await connection.execute(
        `INSERT IGNORE INTO user_roles (user_id, role_id)
         SELECT u.id, ? FROM users u WHERE u.role = 'requestor'`,
        [supervisorRole.id]
      );
      await connection.execute(
        `INSERT IGNORE INTO user_roles (user_id, role_id)
         SELECT DISTINCT ur.user_id, ?
           FROM user_roles ur JOIN roles r ON r.id = ur.role_id
          WHERE r.slug = 'requestor'`,
        [supervisorRole.id]
      );
      await connection.execute(
        "UPDATE users SET role = 'supervisor' WHERE role = 'requestor'"
      );

      const [[legacyRequesterRole]] = await connection.execute(
        "SELECT id FROM roles WHERE slug = 'requestor' LIMIT 1"
      );
      if (legacyRequesterRole) {
        await connection.execute('DELETE FROM user_roles WHERE role_id = ?', [legacyRequesterRole.id]);
        await connection.execute('DELETE FROM role_permissions WHERE role_id = ?', [legacyRequesterRole.id]);
        await connection.execute('DELETE FROM roles WHERE id = ?', [legacyRequesterRole.id]);
      }

      // Ensure Supervisors carry the request-creation grants they now need.
      for (const actionSlug of rolePermissions.supervisor || []) {
        await connection.execute(
          `INSERT IGNORE INTO role_permissions (role_id, permission_id)
           SELECT r.id, p.id FROM roles r JOIN permissions p ON p.action_slug = ?
           WHERE r.slug = 'supervisor'`,
          [actionSlug]
        );
      }

      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('rbac-requester-merged-into-supervisor-v1')"
      );
    }

    // Move Procurement Committee under Finance as a subdepartment and place
    // committee-role users there. The Committee workspace nav is removed; the
    // same work is reached from the Finance workspace.
    const [[committeeSubdept]] = await connection.execute(
      "SELECT name FROM schema_migrations WHERE name = 'committee-moved-to-finance-subdepartment-v1'"
    );
    if (!committeeSubdept) {
      const [[financeDept]] = await connection.execute(
        "SELECT id FROM departments WHERE name = 'Finance' AND parent_id IS NULL LIMIT 1"
      );
      if (financeDept) {
        await connection.execute(
          "INSERT IGNORE INTO departments (name, parent_id) VALUES ('Procurement Committee', ?)",
          [financeDept.id]
        );
        const [[committeeDept]] = await connection.execute(
          "SELECT id FROM departments WHERE name = 'Procurement Committee' AND parent_id = ? LIMIT 1",
          [financeDept.id]
        );
        if (committeeDept) {
          await connection.execute(
            "UPDATE users SET department_id = ? WHERE role = 'committee'",
            [committeeDept.id]
          );
          await connection.execute(
            `UPDATE users u
              JOIN user_roles ur ON ur.user_id = u.id
              JOIN roles r ON r.id = ur.role_id
             SET u.department_id = ?
             WHERE r.slug = 'committee'`,
            [committeeDept.id]
          );
        }
      }
      await connection.execute(
        "INSERT INTO schema_migrations (name) VALUES ('committee-moved-to-finance-subdepartment-v1')"
      );
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }

  const [roleColumns] = await database.query(
    `SELECT COLUMN_TYPE AS columnType FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'role' LIMIT 1`
  );
  if (roleColumns[0]?.columnType.includes("'head_of_department'")) {
    await database.query(
      `ALTER TABLE users MODIFY COLUMN role
       ENUM(${USER_ROLES.map((role) => `'${role}'`).join(', ')}) NOT NULL DEFAULT 'supervisor'`
    );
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
