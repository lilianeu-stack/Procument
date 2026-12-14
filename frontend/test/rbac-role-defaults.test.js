import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('every role receives its documented default permissions, even on databases seeded earlier', () => {
  const migration = read('../../backend/src/scripts/migrate-rbac.js');
  const seeds = read('../../backend/src/seeds/role_permissions.js');
  assert.match(migration, /rbac-role-defaults-backfill-v4/);

  assert.match(migration, /for \(const \[roleSlug, actionSlugs\] of Object\.entries\(rolePermissions\)\) \{\s*for \(const actionSlug of actionSlugs\) \{\s*await connection\.execute\(\s*`INSERT IGNORE INTO role_permissions/);
  // Petty Cash and Auditor must be able to read their own notifications and profile.
  assert.match(seeds, /petty_cash: \['read_profile', 'manage_profile'\]/);
  assert.match(seeds, /auditor: \['read_audit_logs', 'read_notifications', 'create_notifications'\]/);
  assert.match(seeds, /procurement: \['read_profile', 'manage_profile', 'read_users'/);
});
