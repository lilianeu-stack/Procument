import { createMongoAbility, subject } from '@casl/ability';
import { rolePermissions as defaultRolePermissions } from '../seeds/role_permissions.js';

const DEFAULT_PERMISSIONS_BY_ROLE = {
  ...defaultRolePermissions,
  // The Requester role was merged into Supervisor, so its baseline grants are
  // the Supervisor defaults.
  requestor: defaultRolePermissions.supervisor
};

async function queryAuthorization(database, userId) {
  const [rows] = await database.execute(
    `SELECT DISTINCT r.slug AS role,
        p.action_slug AS actionSlug, p.action, p.subject, p.own_user_only AS ownUserOnly
       FROM user_roles ur
       JOIN roles r ON r.id = ur.role_id
       LEFT JOIN role_permissions rp ON rp.role_id = r.id
       LEFT JOIN permissions p ON p.id = rp.permission_id
      WHERE ur.user_id = ?
      ORDER BY r.slug, p.action_slug`,
    [userId]
  );
  return rows;
}

async function queryDirectPermissions(database, userId) {
  const [rows] = await database.execute(
    `SELECT DISTINCT p.action_slug AS actionSlug, p.action, p.subject,
        p.own_user_only AS ownUserOnly
       FROM user_permissions up
       JOIN permissions p ON p.id = up.permission_id
      WHERE up.user_id = ?
      ORDER BY p.action_slug`,
    [userId]
  );
  return rows;
}

function addPermission(permissionMap, row) {
  if (!row.actionSlug) return;
  permissionMap.set(row.actionSlug, {
    actionSlug: row.actionSlug,
    action: row.action,
    subject: row.subject,
    ownUserOnly: Boolean(row.ownUserOnly)
  });
}

export async function loadAuthorization(database, userId, legacyRole) {
  let rows = await queryAuthorization(database, userId);
  if (!rows.length && legacyRole) {
    await database.execute(
      `INSERT IGNORE INTO user_roles (user_id, role_id)
       SELECT ?, id FROM roles WHERE slug = ?`,
      [userId, legacyRole]
    );
    rows = await queryAuthorization(database, userId);
  }
  const directRows = await queryDirectPermissions(database, userId);

  const roleSet = new Set();
  const permissionMap = new Map();
  const rolePermissionMap = new Map();
  for (const row of rows) {
    if (row.role) {
      roleSet.add(row.role);
      if (row.actionSlug) {
        if (!rolePermissionMap.has(row.role)) rolePermissionMap.set(row.role, new Map());
        addPermission(rolePermissionMap.get(row.role), row);
      }
    }
    addPermission(permissionMap, row);
  }

  // Direct grants are additive: they extend what the user's roles already
  // provide and never replace a role-derived permission.
  const directPermissionSlugs = new Set();
  for (const row of directRows) {
    directPermissionSlugs.add(row.actionSlug);
    addPermission(permissionMap, row);
  }

  // Baseline permissions belong to the role's built-in portal. Permissions an
  // administrator added to a role (or granted directly) can unlock additional
  // portal pages, so mark them for the frontend and portal boundary.
  const baselineSlugs = new Set();
  for (const role of roleSet) {
    for (const slug of DEFAULT_PERMISSIONS_BY_ROLE[role] || []) baselineSlugs.add(slug);
  }
  const permissions = [...permissionMap.values()].map((permission) => ({
    ...permission,
    addedByAdmin: !baselineSlugs.has(permission.actionSlug)
  }));

  return {
    roles: [...roleSet],
    permissions,
    // Per-role grants let the frontend derive workspaces for custom roles from
    // their own permissions instead of the union of every assigned role.
    rolePermissions: Object.fromEntries(
      [...rolePermissionMap.entries()].map(([role, grants]) => [role, [...grants.values()]])
    ),
    directPermissionSlugs: [...directPermissionSlugs].sort()
  };
}

export function abilityForPermissions(permissions, userId) {
  const rules = permissions.map((permission) => ({
    action: permission.action,
    subject: permission.subject,
    ...(permission.ownUserOnly ? { conditions: { id: Number(userId) } } : {})
  }));
  return createMongoAbility(rules);
}

export function hasPermission(ability, action, subjectName, record) {
  if (!ability) return false;
  return record
    ? ability.can(action, subject(subjectName, record))
    : ability.can(action, subjectName);
}
