import { createMongoAbility, subject } from '@casl/ability';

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
  const roleSet = new Set();
  const permissionMap = new Map();
  for (const row of rows) {
    roleSet.add(row.role);
    if (row.actionSlug) {
      permissionMap.set(row.actionSlug, {
        actionSlug: row.actionSlug,
        action: row.action,
        subject: row.subject,
        ownUserOnly: Boolean(row.ownUserOnly)
      });
    }
  }
  return {
    roles: [...roleSet],
    permissions: [...permissionMap.values()]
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
