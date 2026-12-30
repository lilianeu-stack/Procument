import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { randomBytes } from 'node:crypto';
import pool from '../config/db.js';
import { writeAudit } from '../lib/events.js';
import { collectDepartmentDeletionPlan, deleteDepartmentDeletionPlan } from '../lib/delete-linked-rows.js';
import { allowPermission, allowRoles } from '../middleware/auth.js';
import { dateFilterClause, parseDateFilter } from '../utils/dates.js';
import { ASSIGNABLE_ROLES, USER_ROLES } from '../utils/roles.js';
import { clearSettingsCache, getSettings, saveSettings, SETTINGS_DEFAULTS } from '../services/settings.js';

const router = Router();
const ROLES = USER_ROLES;
const NEW_USER_ROLES = new Set(ASSIGNABLE_ROLES);
const DEPARTMENT_ASSIGNED_ROLES = ASSIGNABLE_ROLES.filter((role) => role !== 'admin');
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_BULK_ROWS = 500;
const SLUG_PATTERN = /^[a-z][a-z0-9_]{1,99}$/;
const REQUIRED_ADMIN_PERMISSIONS = ['manage_roles', 'manage_permissions'];
const notSoftDeletedUserSql = (alias) => `NOT EXISTS (
  SELECT 1 FROM audit_logs deletedUser
   WHERE deletedUser.entity_type = 'user' AND deletedUser.action = 'user_deleted'
     AND deletedUser.entity_id = CAST(${alias}.id AS CHAR)
)`;

router.use(allowRoles('admin'));

router.get('/rbac/roles', allowPermission('manage', 'Roles'), async (_req, res, next) => {
  try {
    const [roles] = await pool.query(
      `SELECT r.id, r.slug, r.name, r.description,
          COUNT(DISTINCT ur.user_id) AS userCount,
          GROUP_CONCAT(DISTINCT p.action_slug ORDER BY p.action_slug SEPARATOR ',') AS permissionSlugs
         FROM roles r
         LEFT JOIN user_roles ur ON ur.role_id = r.id
         LEFT JOIN role_permissions rp ON rp.role_id = r.id
         LEFT JOIN permissions p ON p.id = rp.permission_id
        GROUP BY r.id
        ORDER BY r.name`
    );
    return res.json({
      roles: roles.map((role) => ({
        ...role,
        userCount: Number(role.userCount),
        permissionSlugs: role.permissionSlugs ? role.permissionSlugs.split(',') : []
      }))
    });
  } catch (error) { return next(error); }
});

router.post('/rbac/roles', allowPermission('manage', 'Roles'), async (req, res, next) => {
  const name = text(req.body.name, 100);
  const suppliedSlug = text(req.body.slug, 80);
  const slug = suppliedSlug || name.normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  const description = text(req.body.description, 255) || null;
  const permissionSlugs = req.body.permissionSlugs === undefined ? [] : req.body.permissionSlugs;
  if (!SLUG_PATTERN.test(slug) || !name || !Array.isArray(permissionSlugs) ||
      permissionSlugs.some((permissionSlug) => typeof permissionSlug !== 'string')) {
    return badRequest(res, 'Enter a role name that produces a valid slug and valid permissions.');
  }
  const slugs = [...new Set(permissionSlugs)];
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [permissions] = slugs.length
      ? await connection.query('SELECT id, action_slug FROM permissions WHERE action_slug IN (?)', [slugs])
      : [[]];
    if (permissions.length !== slugs.length) {
      await connection.rollback();
      return badRequest(res, 'One or more permission slugs do not exist.');
    }
    const [result] = await connection.execute(
      'INSERT INTO roles (slug, name, description) VALUES (?, ?, ?)',
      [slug, name, description]
    );
    for (const permission of permissions) {
      await connection.execute(
        'INSERT INTO role_permissions (role_id, permission_id, granted_by) VALUES (?, ?, ?)',
        [result.insertId, permission.id, req.user.id]
      );
    }
    await writeAudit(connection, req.user.id, 'role_created', 'role', slug, {
      name, description, permissionSlugs: slugs
    });
    await connection.commit();
    return res.status(201).json({ message: 'Role created successfully.', id: result.insertId, slug, name, description, permissionSlugs: slugs });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'A role with that slug already exists.' });
    return next(error);
  } finally { connection.release(); }
});

router.put('/rbac/roles/:slug', allowPermission('manage', 'Roles'), async (req, res, next) => {
  const roleSlug = text(req.params.slug, 80);
  if (!SLUG_PATTERN.test(roleSlug)) return badRequest(res, 'Invalid role identifier.');
  const name = req.body.name === undefined ? null : text(req.body.name, 100);
  const description = req.body.description === undefined
    ? undefined : (text(req.body.description, 255) || null);
  const hasPermissions = req.body.permissionSlugs !== undefined;
  const permissionSlugs = req.body.permissionSlugs;
  if ((name !== null && !name) ||
      (hasPermissions && (!Array.isArray(permissionSlugs) ||
        permissionSlugs.some((permissionSlug) => typeof permissionSlug !== 'string')))) {
    return badRequest(res, 'Enter a valid role name and valid permissions.');
  }
  const slugs = hasPermissions ? [...new Set(permissionSlugs)] : [];
  if (roleSlug === 'admin' && hasPermissions &&
      REQUIRED_ADMIN_PERMISSIONS.some((permissionSlug) => !slugs.includes(permissionSlug))) {
    return badRequest(res, 'The Administrator role must retain its core role and permission management access.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [roles] = await connection.execute(
      'SELECT id, name, description FROM roles WHERE slug = ? LIMIT 1 FOR UPDATE', [roleSlug]
    );
    if (!roles.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Role not found.' });
    }
    const current = roles[0];
    const nextName = name === null ? current.name : name;
    const nextDescription = description === undefined ? current.description : description;
    let permissions = [];
    if (hasPermissions) {
      [permissions] = slugs.length
        ? await connection.query('SELECT id, action_slug FROM permissions WHERE action_slug IN (?)', [slugs])
        : [[]];
      if (permissions.length !== slugs.length) {
        await connection.rollback();
        return badRequest(res, 'One or more permission slugs do not exist.');
      }
    }
    await connection.execute(
      'UPDATE roles SET name = ?, description = ? WHERE id = ?',
      [nextName, nextDescription, current.id]
    );
    if (hasPermissions) {
      await connection.execute('DELETE FROM role_permissions WHERE role_id = ?', [current.id]);
      for (const permission of permissions) {
        await connection.execute(
          'INSERT INTO role_permissions (role_id, permission_id, granted_by) VALUES (?, ?, ?)',
          [current.id, permission.id, req.user.id]
        );
      }
    }
    await writeAudit(connection, req.user.id, 'role_updated', 'role', roleSlug, {
      name: nextName,
      description: nextDescription,
      ...(hasPermissions ? { permissionSlugs: slugs } : {})
    });
    await connection.commit();
    return res.json({
      message: 'Role updated successfully.',
      id: current.id,
      slug: roleSlug,
      name: nextName,
      description: nextDescription,
      ...(hasPermissions ? { permissionSlugs: slugs } : {})
    });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.delete('/rbac/roles/:slug', allowPermission('manage', 'Roles'), async (req, res, next) => {
  const roleSlug = text(req.params.slug, 80);
  if (!SLUG_PATTERN.test(roleSlug)) return badRequest(res, 'Invalid role identifier.');
  if (roleSlug === 'admin') {
    return badRequest(res, 'The Administrator role cannot be deleted.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [roles] = await connection.execute(
      'SELECT id, name FROM roles WHERE slug = ? LIMIT 1 FOR UPDATE', [roleSlug]
    );
    if (!roles.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Role not found.' });
    }
    const [[usage]] = await connection.execute(
      'SELECT COUNT(*) AS total FROM user_roles WHERE role_id = ?', [roles[0].id]
    );
    const assignedUsers = Number(usage.total);
    if (assignedUsers > 0) {
      await connection.rollback();
      return res.status(409).json({
        message: `This role is assigned to ${assignedUsers} user(s). Reassign them before deleting the role.`
      });
    }
    await connection.execute('DELETE FROM roles WHERE id = ?', [roles[0].id]);
    await writeAudit(connection, req.user.id, 'role_deleted', 'role', roleSlug, {
      name: roles[0].name
    });
    await connection.commit();
    return res.json({ message: 'Role deleted.' });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

async function permissionCatalog() {
  const [permissions] = await pool.query(
    `SELECT id, action_slug AS actionSlug, action, subject,
        own_user_only AS ownUserOnly, description
       FROM permissions ORDER BY subject, action`
  );
  return permissions.map((permission) => ({
    ...permission, ownUserOnly: Boolean(permission.ownUserOnly)
  }));
}

router.get('/rbac/permissions', allowPermission('manage', 'Permissions'), async (_req, res, next) => {
  try {
    return res.json({ permissions: await permissionCatalog() });
  } catch (error) { return next(error); }
});

router.get('/rbac/users/permissions', allowPermission('manage', 'Users'), async (_req, res, next) => {
  try {
    return res.json({ permissions: await permissionCatalog() });
  } catch (error) { return next(error); }
});

router.post('/rbac/permissions', allowPermission('manage', 'Permissions'), async (req, res, next) => {
  const actionSlug = text(req.body.actionSlug, 100);
  const action = text(req.body.action, 80);
  const subject = text(req.body.subject, 100);
  const description = text(req.body.description, 255) || null;
  const ownUserOnly = req.body.ownUserOnly === true;
  if (!SLUG_PATTERN.test(actionSlug) || !action || !subject ||
      (req.body.ownUserOnly !== undefined && typeof req.body.ownUserOnly !== 'boolean')) {
    return badRequest(res, 'Enter a valid action slug, action, subject, and own-user-only setting.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute(
      `INSERT INTO permissions (action_slug, action, subject, own_user_only, description)
       VALUES (?, ?, ?, ?, ?)`,
      [actionSlug, action, subject, ownUserOnly, description]
    );
    await writeAudit(connection, req.user.id, 'permission_created', 'permission', String(result.insertId), {
      actionSlug, action, subject, ownUserOnly
    });
    await connection.commit();
    return res.status(201).json({ message: 'Permission created successfully.', id: result.insertId, actionSlug, action, subject, ownUserOnly, description });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'A permission with that slug or action and subject already exists.' });
    return next(error);
  } finally { connection.release(); }
});

router.patch('/rbac/permissions/:id', allowPermission('manage', 'Permissions'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid permission identifier.');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute('SELECT * FROM permissions WHERE id = ? LIMIT 1 FOR UPDATE', [id]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Permission not found.' });
    }
    const current = rows[0];
    const actionSlug = req.body.actionSlug === undefined ? current.action_slug : text(req.body.actionSlug, 100);
    const action = req.body.action === undefined ? current.action : text(req.body.action, 80);
    const subject = req.body.subject === undefined ? current.subject : text(req.body.subject, 100);
    const ownUserOnly = req.body.ownUserOnly === undefined
      ? Boolean(current.own_user_only) : req.body.ownUserOnly;
    const description = req.body.description === undefined
      ? current.description : (text(req.body.description, 255) || null);
    if (!SLUG_PATTERN.test(actionSlug) || !action || !subject || typeof ownUserOnly !== 'boolean') {
      await connection.rollback();
      return badRequest(res, 'Enter a valid action slug, action, subject, and own-user-only setting.');
    }
    if (REQUIRED_ADMIN_PERMISSIONS.includes(current.action_slug) &&
        (actionSlug !== current.action_slug || action !== 'manage' ||
          subject !== (current.action_slug === 'manage_roles' ? 'Roles' : 'Permissions'))) {
      await connection.rollback();
      return badRequest(res, 'Core administrator access permissions cannot be renamed or repurposed.');
    }
    if (REQUIRED_ADMIN_PERMISSIONS.includes(current.action_slug) && ownUserOnly) {
      await connection.rollback();
      return badRequest(res, 'Core administrator access permissions cannot be restricted to own-user records.');
    }
    await connection.execute(
      `UPDATE permissions SET action_slug = ?, action = ?, subject = ?,
          own_user_only = ?, description = ? WHERE id = ?`,
      [actionSlug, action, subject, ownUserOnly, description, id]
    );
    await writeAudit(connection, req.user.id, 'permission_updated', 'permission', String(id), {
      actionSlug, action, subject, ownUserOnly
    });
    await connection.commit();
    return res.json({ message: 'Permission updated successfully.', id, actionSlug, action, subject, ownUserOnly, description });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'A permission with that slug or action and subject already exists.' });
    return next(error);
  } finally { connection.release(); }
});

router.delete('/rbac/permissions/:id', allowPermission('manage', 'Permissions'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid permission identifier.');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute('SELECT action_slug FROM permissions WHERE id = ? LIMIT 1 FOR UPDATE', [id]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Permission not found.' });
    }
    if (REQUIRED_ADMIN_PERMISSIONS.includes(rows[0].action_slug)) {
      await connection.rollback();
      return badRequest(res, 'Core administrator access permissions cannot be deleted.');
    }
    await connection.execute('DELETE FROM permissions WHERE id = ?', [id]);
    await writeAudit(connection, req.user.id, 'permission_deleted', 'permission', String(id), {
      actionSlug: rows[0].action_slug
    });
    await connection.commit();
    return res.json({ message: 'Permission deleted.' });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.put('/rbac/roles/:slug/permissions', allowPermission('manage', 'Roles'), async (req, res, next) => {
  const roleSlug = text(req.params.slug, 80);
  const permissionSlugs = req.body.permissionSlugs;
  if (!Array.isArray(permissionSlugs) || permissionSlugs.some((slug) => typeof slug !== 'string')) {
    return badRequest(res, 'permissionSlugs must be an array of permission slugs.');
  }
  const slugs = [...new Set(permissionSlugs)];
  if (roleSlug === 'admin' && REQUIRED_ADMIN_PERMISSIONS.some((slug) => !slugs.includes(slug))) {
    return badRequest(res, 'The Administrator role must retain its core role and permission management access.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [roles] = await connection.execute('SELECT id FROM roles WHERE slug = ? LIMIT 1 FOR UPDATE', [roleSlug]);
    if (!roles.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Role not found.' });
    }
    const [permissions] = slugs.length
      ? await connection.query('SELECT id, action_slug FROM permissions WHERE action_slug IN (?)', [slugs])
      : [[]];
    if (permissions.length !== slugs.length) {
      await connection.rollback();
      return badRequest(res, 'One or more permission slugs do not exist.');
    }
    await connection.execute('DELETE FROM role_permissions WHERE role_id = ?', [roles[0].id]);
    for (const permission of permissions) {
      await connection.execute(
        'INSERT INTO role_permissions (role_id, permission_id, granted_by) VALUES (?, ?, ?)',
        [roles[0].id, permission.id, req.user.id]
      );
    }
    await writeAudit(connection, req.user.id, 'role_permissions_updated', 'role', roleSlug, {
      permissionSlugs: slugs
    });
    await connection.commit();
    return res.json({ message: 'Permissions saved successfully.', role: roleSlug, permissionSlugs: slugs });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.put('/rbac/users/:id/roles', allowPermission('manage', 'Users'), async (req, res, next) => {
  const userId = parseId(req.params.id);
  const roleSlugs = req.body.roleSlugs;
  if (!userId || !Array.isArray(roleSlugs) || !roleSlugs.length ||
      roleSlugs.some((slug) => typeof slug !== 'string')) {
    return badRequest(res, 'Select at least one valid role for the user.');
  }
  const slugs = [...new Set(roleSlugs)];
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [users] = await connection.execute('SELECT id, role, active FROM users WHERE id = ? LIMIT 1 FOR UPDATE', [userId]);
    if (!users.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'User not found.' });
    }
    const [roles] = await connection.query('SELECT id, slug FROM roles WHERE slug IN (?)', [slugs]);
    if (roles.length !== slugs.length) {
      await connection.rollback();
      return badRequest(res, 'One or more role slugs do not exist.');
    }
    const rolePermissionError = assignRolePermissionError(req, slugs);
    if (rolePermissionError) {
      await connection.rollback();
      return res.status(403).json({ message: rolePermissionError });
    }
    if (users[0].active && !slugs.includes('admin')
      && await userHasRole(connection, userId, 'admin') && await activeAdminCount(connection) <= 1) {
      await connection.rollback();
      return badRequest(res, 'The last active administrator cannot be removed from the Administrator role.');
    }
    const primaryRole = slugs.includes('admin') ? 'admin'
      : slugs.includes(users[0].role) ? users[0].role
        : slugs.find((slug) => NEW_USER_ROLES.has(slug)) || users[0].role;
    await connection.execute('UPDATE users SET role = ? WHERE id = ?', [primaryRole, userId]);
    await connection.execute('DELETE FROM user_roles WHERE user_id = ?', [userId]);
    for (const role of roles) {
      await connection.execute(
        'INSERT INTO user_roles (user_id, role_id, granted_by) VALUES (?, ?, ?)',
        [userId, role.id, req.user.id]
      );
    }
    await writeAudit(connection, req.user.id, 'user_roles_updated', 'user', String(userId), {
      roleSlugs: slugs
    });
    await connection.commit();
    return res.json({ message: 'User roles updated successfully.', userId, roleSlugs: slugs });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.put('/rbac/users/:id/permissions', allowPermission('manage', 'Users'), async (req, res, next) => {
  const userId = parseId(req.params.id);
  const permissionSlugs = req.body.permissionSlugs;
  if (!userId || !Array.isArray(permissionSlugs) ||
      permissionSlugs.some((slug) => typeof slug !== 'string')) {
    return badRequest(res, 'permissionSlugs must be an array of permission slugs.');
  }
  const slugs = [...new Set(permissionSlugs)];
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [users] = await connection.execute('SELECT id FROM users WHERE id = ? LIMIT 1 FOR UPDATE', [userId]);
    if (!users.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'User not found.' });
    }
    const [permissions] = slugs.length
      ? await connection.query('SELECT id, action_slug FROM permissions WHERE action_slug IN (?)', [slugs])
      : [[]];
    if (permissions.length !== slugs.length) {
      await connection.rollback();
      return badRequest(res, 'One or more permission slugs do not exist.');
    }
    await connection.execute('DELETE FROM user_permissions WHERE user_id = ?', [userId]);
    for (const permission of permissions) {
      await connection.execute(
        'INSERT INTO user_permissions (user_id, permission_id, granted_by) VALUES (?, ?, ?)',
        [userId, permission.id, req.user.id]
      );
    }
    await writeAudit(connection, req.user.id, 'user_permissions_updated', 'user', String(userId), {
      permissionSlugs: slugs
    });
    await connection.commit();
    return res.json({ userId, permissionSlugs: slugs });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.get('/settings', async (_req, res, next) => {
  try {
    const settings = await getSettings();
    let database = 'connected';
    try { await pool.execute('SELECT 1'); } catch { database = 'disconnected'; }
    const health = {
      server: 'running',
      database,
      environment: process.env.NODE_ENV || 'development',
      applicationVersion: process.env.npm_package_version || '1.0.0',
      uptime: Math.floor(process.uptime())
    };
    return res.json({ settings, defaults: SETTINGS_DEFAULTS, health });
  } catch (error) { return next(error); }
});

router.put('/settings', async (req, res, next) => {
  try {
    const result = await saveSettings(req.body.settings || req.body, req.user.id);
    return res.json({ message: 'Settings saved successfully.', ...result });
  } catch (error) {
    if (error.message?.startsWith('Unknown setting') || error.message?.startsWith('Invalid') ||
      error.message?.includes('must be') || error.message?.includes('Choose one')) {
      return res.status(400).json({ message: error.message });
    }
    return next(error);
  }
});

router.post('/settings/reset', async (req, res, next) => {
  try {
    const keys = Array.isArray(req.body.keys) ? req.body.keys : Object.keys(SETTINGS_DEFAULTS);
    const unknown = keys.find((key) => !(key in SETTINGS_DEFAULTS));
    if (unknown) return res.status(400).json({ message: `Unknown setting: ${unknown}` });
    const result = await saveSettings(
      Object.fromEntries(keys.map((key) => [key, SETTINGS_DEFAULTS[key]])),
      req.user.id
    );
    clearSettingsCache();
    return res.json({ message: 'Selected settings reset to defaults.', ...result });
  } catch (error) { return next(error); }
});

function text(value, max = 255) {
  return String(value ?? '').trim().slice(0, max);
}

function mapUser(row) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    phone: row.phone || '',
    role: row.role,
    roleSlugs: row.roleSlugs ? row.roleSlugs.split(',') : [],
    permissionSlugs: row.permissionSlugs ? row.permissionSlugs.split(',') : [],
    active: Boolean(row.active),
    departmentId: row.departmentId ?? null,
    department: row.department || '',
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastLoginAt: row.lastLoginAt
  };
}

function badRequest(res, message) {
  return res.status(400).json({ message });
}

async function emailTaken(connection, email, exceptId = null) {
  const [rows] = await connection.execute(
    'SELECT id FROM users WHERE email = ? AND (? IS NULL OR id <> ?) LIMIT 1',
    [email, exceptId, exceptId]
  );
  return rows.length > 0;
}

async function departmentExists(connection, id) {
  if (id === null) return true;
  const [rows] = await connection.execute('SELECT id FROM departments WHERE id = ? LIMIT 1', [id]);
  return rows.length > 0;
}

async function departmentDependencies(connection, departmentId) {
  const [[usage]] = await connection.execute(
    `SELECT
      (SELECT COUNT(*) FROM departments WHERE parent_id = ?) AS children,
      (SELECT COUNT(*) FROM users WHERE department_id = ?) AS users,
      (SELECT COUNT(*) FROM requisitions WHERE department_id = ?) AS requisitions,
      (SELECT COUNT(*) FROM store_requests WHERE department_id = ?) AS storeRequests,
      (SELECT COUNT(*) FROM items WHERE department_id = ?) AS items,
      (SELECT COUNT(*) FROM inventory_movements WHERE department_id = ?) AS inventoryMovements,
      (SELECT COUNT(*) FROM messages WHERE department_id = ?) AS messages`,
    [departmentId, departmentId, departmentId, departmentId, departmentId, departmentId, departmentId]
  );
  return {
    children: Number(usage.children),
    users: Number(usage.users),
    requisitions: Number(usage.requisitions),
    storeRequests: Number(usage.storeRequests),
    items: Number(usage.items),
    inventoryMovements: Number(usage.inventoryMovements),
    messages: Number(usage.messages)
  };
}

async function activeAdminCount(connection) {
  const [[result]] = await connection.execute(
    `SELECT COUNT(DISTINCT u.id) AS total FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id
      WHERE r.slug = 'admin' AND u.active = TRUE`
  );
  return Number(result.total);
}

async function userHasRole(connection, userId, roleSlug) {
  const [rows] = await connection.execute(
    `SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      WHERE ur.user_id = ? AND r.slug = ? LIMIT 1`,
    [userId, roleSlug]
  );
  return rows.length > 0;
}

function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function wantsReplacement(value) {
  return value === true || value === 'true' || value === 1 || value === '1';
}

async function departmentAssignmentError(connection, role, departmentId, active = true) {
  if (!active || !DEPARTMENT_ASSIGNED_ROLES.includes(role)) return null;
  const label = role === 'supervisor' ? 'A Reviewer (Supervisor)'
    : role === 'requestor' ? 'A Requester'
      : role === 'approver' ? 'An Approver'
        : role === 'auditor' ? 'An Auditor' : `A ${roleLabel(role)}`;
  if (!departmentId) return `${label} must be assigned to a Department or subdepartment.`;
  const [[department]] = await connection.execute(
    'SELECT id FROM departments WHERE id = ? LIMIT 1',
    [departmentId]
  );
  if (!department) return `${label} must be assigned to an existing Department or subdepartment.`;
  return null;
}

function roleLabel(role) {
  return ({
    finance: 'Finance',
    petty_cash: 'Petty Cash',
    procurement: 'Procurement',
    storekeeper: 'Stock Keeper',
    committee: 'Committee Member',
    approver: 'Approver'
  })[role] || String(role || 'User').replace(/_/g, ' ');
}

async function otherActiveSupervisors(connection, departmentId, exceptId = null) {
  if (!departmentId) return [];
  const [rows] = await connection.execute(
    `SELECT id, name, email FROM users
      WHERE role = 'supervisor' AND active = TRUE AND department_id = ?
        AND (? IS NULL OR id <> ?)
      ORDER BY id`,
    [departmentId, exceptId, exceptId]
  );
  return rows;
}

async function replaceActiveSupervisors(connection, departmentId, exceptId, actorId) {
  const existing = await otherActiveSupervisors(connection, departmentId, exceptId);
  for (const supervisor of existing) {
    await connection.execute('UPDATE users SET active = FALSE WHERE id = ?', [supervisor.id]);
    await writeAudit(connection, actorId, 'supervisor_replaced', 'user', String(supervisor.id), {
      email: supervisor.email, departmentId, replacedBy: actorId
    });
  }
  return existing;
}

async function assignRole(connection, userId, roleSlug, grantedBy) {
  await connection.execute(
    `INSERT IGNORE INTO user_roles (user_id, role_id, granted_by)
     SELECT ?, id, ? FROM roles WHERE slug = ?`,
    [userId, grantedBy, roleSlug]
  );
}

async function existingRoleSlugs(connection, slugs) {
  if (!slugs.length) return [];
  const [rows] = await connection.query('SELECT slug FROM roles WHERE slug IN (?)', [slugs]);
  return rows.map((row) => row.slug);
}

// The Administrator role is the highest privilege in the system. It may only
// be assigned by a user who is also allowed to manage roles, so an account
// that was merely delegated user management cannot create another Super Admin.
function assignRolePermissionError(req, slugs) {
  if (slugs.includes('admin') && !req.ability?.can('manage', 'Roles')) {
    return 'You do not have permission to assign the Administrator role.';
  }
  return null;
}

function temporaryPassword() {
  return randomBytes(18).toString('base64url');
}

router.post('/users/import-committee-members', async (req, res, next) => {
  const departmentId = parseId(req.body.departmentId);
  const rawMemberIds = req.body.memberIds;
  const parsedMemberIds = Array.isArray(rawMemberIds) ? rawMemberIds.map(parseId) : [];
  if (!departmentId || !parsedMemberIds.length || parsedMemberIds.some((id) => !id)) {
    return badRequest(res, 'Choose a Finance Procurement Committee subdepartment and valid committee members.');
  }
  const memberIds = [...new Set(parsedMemberIds)];
  if (memberIds.length > MAX_BULK_ROWS) {
    return badRequest(res, `Choose a Finance Procurement Committee subdepartment and between 1 and ${MAX_BULK_ROWS} committee members.`);
  }

  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[department]] = await connection.execute(
      `SELECT d.id, d.name, d.parent_id AS parentId
         FROM departments d
         JOIN departments parent ON parent.id = d.parent_id
        WHERE d.id = ? AND LOWER(parent.name) = 'finance'
        LIMIT 1 FOR UPDATE`,
      [departmentId]
    );
    if (!department || !['procurement committee', 'procurement commitee'].includes(department.name.toLowerCase())) {
      await connection.rollback();
      return badRequest(res, 'Choose the Procurement Committee subdepartment inside Finance.');
    }

    const [members] = await connection.query(
      `SELECT id, first_name AS firstName, last_name AS lastName, email, phone
         FROM procurement_committee_members
        WHERE id IN (?) ORDER BY id FOR UPDATE`,
      [memberIds]
    );
    if (members.length !== memberIds.length) {
      await connection.rollback();
      return badRequest(res, 'One or more selected committee members no longer exist.');
    }

    const [[committeeRole]] = await connection.execute(
      "SELECT id FROM roles WHERE slug = 'committee' LIMIT 1"
    );
    if (!committeeRole) throw new Error('The Committee role is required to import committee members.');

    const created = [];
    const linked = [];
    const skipped = [];
    for (const member of members) {
      const email = text(member.email, 190).toLowerCase();
      const [[existing]] = await connection.execute(
        `SELECT u.id, u.department_id AS departmentId, u.active
           FROM users u WHERE LOWER(u.email) = LOWER(?) LIMIT 1 FOR UPDATE`,
        [email]
      );
      if (existing) {
        if (Number(existing.departmentId) === departmentId && Boolean(existing.active)) {
          linked.push({ id: existing.id, email });
        } else {
          skipped.push({ email, reason: 'An account with this email already exists.' });
        }
        continue;
      }

      const password = temporaryPassword();
      const passwordHash = await bcrypt.hash(password, 12);
      const name = text(`${member.firstName} ${member.lastName}`, 150);
      const [result] = await connection.execute(
        `INSERT INTO users (department_id, name, email, phone, password_hash, role)
         VALUES (?, ?, ?, ?, ?, 'committee')`,
        [departmentId, name, email, member.phone || null, passwordHash]
      );
      await assignRole(connection, result.insertId, 'committee', req.user.id);
      await writeAudit(connection, req.user.id, 'user_imported', 'user', String(result.insertId), {
        email, role: 'committee', departmentId, source: 'procurement_committee'
      });
      created.push({
        id: result.insertId,
        name,
        email,
        temporaryPassword: password
      });
    }

    await connection.commit();
    return res.json({
      message: 'Committee member account import completed.',
      created,
      linked,
      skipped
    });
  } catch (error) {
    try { await connection.rollback(); } catch {}
    return next(error);
  } finally { connection.release(); }
});

router.get('/users', async (req, res, next) => {
  try {
    const columns = { created: 'u.created_at', login: 'u.last_login_at', updated: 'u.updated_at' };
    const filter = parseDateFilter(req.query, columns, { defaultField: 'created' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const params = [];
    const clause = dateFilterClause(filter, columns, params);
    const [users] = await pool.query(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.active,
        u.created_at AS createdAt, u.updated_at AS updatedAt,
        u.last_login_at AS lastLoginAt,
        u.department_id AS departmentId, d.name AS department,
        (SELECT GROUP_CONCAT(r.slug ORDER BY r.slug SEPARATOR ',')
           FROM user_roles ur JOIN roles r ON r.id = ur.role_id
          WHERE ur.user_id = u.id) AS roleSlugs,
        (SELECT GROUP_CONCAT(p.action_slug ORDER BY p.action_slug SEPARATOR ',')
           FROM user_permissions up JOIN permissions p ON p.id = up.permission_id
          WHERE up.user_id = u.id) AS permissionSlugs
       FROM users u LEFT JOIN departments d ON d.id = u.department_id
       WHERE 1 = 1 AND ${notSoftDeletedUserSql('u')} ${clause}
       ORDER BY u.id`,
      params
    );
    return res.json({ users: users.map(mapUser) });
  } catch (error) { return next(error); }
});

// All roles that the signed-in administrator can assign when adding or
// editing a user. Read from the roles table so roles created later through
// Access Control appear immediately, without a hard-coded frontend list.
router.get('/users/assignable-roles', allowPermission('manage', 'Users'), async (req, res, next) => {
  try {
    const [roles] = await pool.query(
      `SELECT r.id, r.slug, r.name, r.description,
          COUNT(DISTINCT ur.user_id) AS userCount
         FROM roles r
         LEFT JOIN user_roles ur ON ur.role_id = r.id
        GROUP BY r.id
        ORDER BY r.name`
    );
    const canAssignAdmin = Boolean(req.ability?.can('manage', 'Roles'));
    return res.json({
      roles: roles
        .filter((role) => role.slug !== 'admin' || canAssignAdmin)
        .map((role) => ({
          id: role.id,
          slug: role.slug,
          name: role.name,
          description: role.description || '',
          userCount: Number(role.userCount)
        }))
    });
  } catch (error) { return next(error); }
});

router.get('/audit-logs', async (req, res, next) => {
  try {
    const filter = parseDateFilter(req.query, { created: 'a.created_at' }, { defaultField: 'created' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const params = [];
    let clause = dateFilterClause(filter, { created: 'a.created_at' }, params);
    const action = String(req.query.action || '').trim().slice(0, 100);
    const entityType = String(req.query.entityType || '').trim().slice(0, 80);
    if (action) {
      clause += ' AND a.action = ?';
      params.push(action);
    }
    if (entityType) {
      clause += ' AND a.entity_type = ?';
      params.push(entityType);
    }
    const [logs] = await pool.query(
      `SELECT a.id, a.user_id AS userId, a.action, a.entity_type AS entityType,
        a.entity_id AS entityId, a.details,
        a.previous_status AS previousStatus, a.new_status AS newStatus,
        a.created_at AS createdAt, u.name AS actor
       FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
       WHERE 1 = 1 ${clause}
       ORDER BY a.created_at DESC, a.id DESC LIMIT 500`,
      params
    );
    return res.json({ logs });
  } catch (error) { return next(error); }
});

router.get('/departments', async (_req, res, next) => {
  try {
    const [departments] = await pool.query(
      `SELECT d.id, d.name, d.description, d.parent_id AS parentId, p.name AS parentName,
        d.created_at AS createdAt,
        (SELECT COUNT(*) FROM departments child WHERE child.parent_id = d.id) AS childCount,
        COUNT(u.id) AS userCount,
        COALESCE(SUM(u.active = TRUE), 0) AS activeUserCount,
        (SELECT GROUP_CONCAT(DISTINCT supervisor.name ORDER BY supervisor.name SEPARATOR ', ')
           FROM users supervisor
          WHERE supervisor.department_id = d.id AND ${notSoftDeletedUserSql('supervisor')} AND supervisor.active = TRUE
            AND (supervisor.role = 'supervisor' OR EXISTS (
              SELECT 1 FROM user_roles supervisorAssignment
              JOIN roles supervisorRole ON supervisorRole.id = supervisorAssignment.role_id
              WHERE supervisorAssignment.user_id = supervisor.id AND supervisorRole.slug = 'supervisor'
            ))) AS supervisorNames,
        (SELECT GROUP_CONCAT(DISTINCT supervisor.name ORDER BY supervisor.name SEPARATOR ', ')
           FROM users supervisor
          WHERE supervisor.department_id = d.parent_id AND d.parent_id IS NOT NULL
            AND ${notSoftDeletedUserSql('supervisor')} AND supervisor.active = TRUE
            AND (supervisor.role = 'supervisor' OR EXISTS (
              SELECT 1 FROM user_roles supervisorAssignment
              JOIN roles supervisorRole ON supervisorRole.id = supervisorAssignment.role_id
              WHERE supervisorAssignment.user_id = supervisor.id AND supervisorRole.slug = 'supervisor'
            ))) AS parentSupervisorNames,
        (SELECT GROUP_CONCAT(DISTINCT approver.name ORDER BY approver.name SEPARATOR ', ')
           FROM users approver
          WHERE approver.department_id = d.id AND ${notSoftDeletedUserSql('approver')} AND approver.active = TRUE
            AND (approver.role = 'approver' OR EXISTS (
              SELECT 1 FROM user_roles approverAssignment
              JOIN roles approverRole ON approverRole.id = approverAssignment.role_id
              WHERE approverAssignment.user_id = approver.id AND approverRole.slug = 'approver'
            ))) AS approverNames,
        (SELECT GROUP_CONCAT(DISTINCT approver.name ORDER BY approver.name SEPARATOR ', ')
           FROM users approver
          WHERE approver.department_id = d.parent_id AND d.parent_id IS NOT NULL
            AND ${notSoftDeletedUserSql('approver')} AND approver.active = TRUE
            AND (approver.role = 'approver' OR EXISTS (
              SELECT 1 FROM user_roles approverAssignment
              JOIN roles approverRole ON approverRole.id = approverAssignment.role_id
              WHERE approverAssignment.user_id = approver.id AND approverRole.slug = 'approver'
            ))) AS parentApproverNames,
        (SELECT COUNT(*) FROM requisitions r WHERE r.department_id = d.id) AS requisitionCount,
        (SELECT COUNT(*) FROM store_requests s WHERE s.department_id = d.id) AS storeRequestCount,
        (SELECT COUNT(*) FROM items i WHERE i.department_id = d.id) AS itemCount,
        (SELECT COUNT(*) FROM inventory_movements m WHERE m.department_id = d.id) AS stockMovementCount,
        (SELECT COUNT(*) FROM messages msg WHERE msg.department_id = d.id) AS messageCount
       FROM departments d
       LEFT JOIN departments p ON p.id = d.parent_id
       LEFT JOIN users u ON u.department_id = d.id AND ${notSoftDeletedUserSql('u')}
       GROUP BY d.id
       ORDER BY COALESCE(d.parent_id, d.id), (d.parent_id IS NULL) DESC, d.name`
    );
    return res.json({ departments });
  } catch (error) { return next(error); }
});

router.get('/departments/:id/users', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid department identifier.');
  try {
    const [[department]] = await pool.execute(
      `SELECT d.id, d.name, d.description,
        (SELECT COUNT(*) FROM users u
          WHERE u.department_id = d.id AND ${notSoftDeletedUserSql('u')}) AS userCount,
        (SELECT COUNT(*) FROM users u
          WHERE u.department_id = d.id AND ${notSoftDeletedUserSql('u')} AND u.active = TRUE) AS activeUserCount
       FROM departments d WHERE d.id = ? LIMIT 1`,
      [id]
    );
    if (!department) return res.status(404).json({ message: 'Department not found.' });
    const [users] = await pool.execute(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.active, u.created_at AS createdAt,
        u.department_id AS departmentId, d.name AS department,
        (SELECT GROUP_CONCAT(r.slug ORDER BY r.slug SEPARATOR ',')
           FROM user_roles ur JOIN roles r ON r.id = ur.role_id
          WHERE ur.user_id = u.id) AS roleSlugs
       FROM users u JOIN departments d ON d.id = u.department_id
       WHERE u.department_id = ? AND ${notSoftDeletedUserSql('u')} ORDER BY u.name, u.id`,
      [id]
    );
    return res.json({
      department: {
        ...department,
        userCount: Number(department.userCount),
        activeUserCount: Number(department.activeUserCount)
      },
      users: users.map(mapUser)
    });
  } catch (error) { return next(error); }
});

router.post('/departments', async (req, res, next) => {
  const name = text(req.body.name, 100);
  const description = text(req.body.description, 255) || null;
  const parentId = req.body.parentId === undefined || req.body.parentId === null || req.body.parentId === ''
    ? null : parseId(req.body.parentId);
  if (!name) return badRequest(res, 'Department name is required.');
  if (req.body.parentId !== undefined && req.body.parentId !== null && req.body.parentId !== '' && !parentId) {
    return badRequest(res, 'Invalid parent department.');
  }
  try {
    if (parentId) {
      const [[parent]] = await pool.execute('SELECT id, parent_id AS parentId FROM departments WHERE id = ? LIMIT 1', [parentId]);
      if (!parent) return badRequest(res, 'The parent department does not exist.');
      if (parent.parentId !== null) return badRequest(res, 'Subdepartments can only be created inside a top-level department.');
    }
    const [existing] = await pool.execute(
      'SELECT id FROM departments WHERE name = ? AND parent_id <=> ? LIMIT 1',
      [name, parentId]
    );
    if (existing.length) return badRequest(res, 'A department with that name already exists in this department.');
    const [result] = await pool.execute(
      'INSERT INTO departments (name, description, parent_id) VALUES (?, ?, ?)', [name, description, parentId]
    );
    await writeAudit(pool, req.user.id, 'department_created', 'department', String(result.insertId), { name, parentId });
    return res.status(201).json({ id: result.insertId, name, description, parentId });
  } catch (error) { return next(error); }
});

router.patch('/departments/:id', async (req, res, next) => {
  const id = parseId(req.params.id);
  const name = req.body.name === undefined ? undefined : text(req.body.name, 100);
  const description = req.body.description === undefined ? undefined : (text(req.body.description, 255) || null);
  let parentId;
  if (req.body.parentId === undefined) parentId = undefined;
  else if (req.body.parentId === null || req.body.parentId === '') parentId = null;
  else parentId = parseId(req.body.parentId);
  if (!id) return badRequest(res, 'Invalid department identifier.');
  if (name === undefined && description === undefined && parentId === undefined) {
    return badRequest(res, 'No department changes were supplied.');
  }
  if (name === '') return badRequest(res, 'Department name is required.');
  if (req.body.parentId !== undefined && req.body.parentId !== null && req.body.parentId !== '' && !parentId) {
    return badRequest(res, 'Invalid parent department.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.execute(
      'SELECT id, name, description, parent_id AS parentId FROM departments WHERE id = ? LIMIT 1 FOR UPDATE', [id]
    );
    if (!existing.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Department not found.' });
    }
    const nextName = name === undefined ? existing[0].name : name;
    const nextParentId = parentId === undefined ? existing[0].parentId : parentId;
    const [duplicate] = await connection.execute(
      'SELECT id FROM departments WHERE name = ? AND parent_id <=> ? AND id <> ? LIMIT 1',
      [nextName, nextParentId, id]
    );
    if (duplicate.length) {
      await connection.rollback();
      return badRequest(res, 'A department with that name already exists in this department.');
    }
    if (parentId !== undefined && parentId !== existing[0].parentId) {
      if (parentId === id) {
        await connection.rollback();
        return badRequest(res, 'A department cannot be its own parent.');
      }
      if (parentId !== null) {
        const [[parent]] = await connection.execute(
          'SELECT id, parent_id AS parentId FROM departments WHERE id = ? LIMIT 1', [parentId]
        );
        if (!parent) {
          await connection.rollback();
          return badRequest(res, 'The parent department does not exist.');
        }
        if (parent.parentId !== null) {
          await connection.rollback();
          return badRequest(res, 'Subdepartments can only be created inside a top-level department.');
        }
        const usage = await departmentDependencies(connection, id);
        if (usage.children > 0) {
          await connection.rollback();
          return badRequest(res, 'Move or delete its subdepartments before nesting this department.');
        }
      }
    }
    await connection.execute('UPDATE departments SET name = ?, description = ?, parent_id = ? WHERE id = ?', [
      nextName, description === undefined ? existing[0].description : description, nextParentId, id
    ]);
    await writeAudit(connection, req.user.id, 'department_updated', 'department', String(id), {
      from: existing[0].name, to: nextName, parentId: nextParentId
    });
    await connection.commit();
    return res.json({ id, name: nextName, parentId: nextParentId });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.delete('/departments/:id', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid department identifier.');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.execute('SELECT id, name FROM departments WHERE id = ? LIMIT 1 FOR UPDATE', [id]);
    if (!existing.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Department not found.' });
    }
    const usage = await departmentDependencies(connection, id);
    if (usage.children > 0) {
      await connection.rollback();
      return badRequest(res, 'Move or delete the subdepartments before deleting this department.');
    }
    const plan = await collectDepartmentDeletionPlan(connection, id);
    if (!plan) {
      await connection.rollback();
      return res.status(404).json({ message: 'Department not found.' });
    }
    const linkedUsers = Array.from(plan.nodes.values())
      .filter((node) => node.tableName === 'users')
      .map((node) => node.row);
    if (linkedUsers.some((user) => Number(user.id) === Number(req.user.id))) {
      await connection.rollback();
      return badRequest(res, 'You cannot delete a department that contains your account.');
    }
    let linkedActiveAdmins = 0;
    for (const user of linkedUsers) {
      if (user.active && await userHasRole(connection, Number(user.id), 'admin')) linkedActiveAdmins += 1;
    }
    const activeAdmins = await activeAdminCount(connection);
    if (linkedActiveAdmins > 0 && linkedActiveAdmins >= activeAdmins) {
      await connection.rollback();
      return badRequest(res, 'The last active administrator cannot be deleted with this department.');
    }

    await deleteDepartmentDeletionPlan(connection, plan);
    await writeAudit(connection, req.user.id, 'department_deleted', 'department', String(id), {
      name: existing[0].name, dependencies: usage, deletedRecordCounts: plan.counts
    });
    await connection.commit();
    return res.json({ deleted: true, deletedRecordCounts: plan.counts });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.post('/users', async (req, res, next) => {
  const name = text(req.body.name, 150);
  const email = text(req.body.email, 190).toLowerCase();
  const phone = text(req.body.phone, 50) || null;
  const password = String(req.body.password || '');
  const role = text(req.body.role, 40);
  const suppliedRoleSlugs = req.body.roleSlugs;
  const hasRoleSlugs = suppliedRoleSlugs !== undefined;
  if (hasRoleSlugs && (!Array.isArray(suppliedRoleSlugs) || !suppliedRoleSlugs.length ||
      suppliedRoleSlugs.some((slug) => typeof slug !== 'string'))) {
    return badRequest(res, 'Select at least one valid role.');
  }
  const roleSlugs = hasRoleSlugs
    ? [...new Set(suppliedRoleSlugs.map((slug) => text(slug, 40)))]
    : (role ? [role] : []);
  const primaryRole = roleSlugs.includes('admin') ? 'admin'
    : USER_ROLES.includes(role) && roleSlugs.includes(role) ? role
      : roleSlugs.find((slug) => USER_ROLES.includes(slug)) || '';
  const departmentId = req.body.departmentId === undefined || req.body.departmentId === null || req.body.departmentId === ''
    ? null : parseId(req.body.departmentId);
  const replaceSupervisor = wantsReplacement(req.body.replaceSupervisor);
  if (!name || !EMAIL_PATTERN.test(email) || password.length < 12 ||
      !roleSlugs.length || !NEW_USER_ROLES.has(primaryRole)) {
    return badRequest(res, 'Enter a name, valid email, 12-character password, and select at least one portal role.');
  }
  if (departmentId === null && req.body.departmentId !== undefined && req.body.departmentId !== null && req.body.departmentId !== '') {
    return badRequest(res, 'Invalid department.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const foundRoles = await existingRoleSlugs(connection, roleSlugs);
    if (foundRoles.length !== roleSlugs.length) {
      await connection.rollback();
      return badRequest(res, 'One or more selected roles no longer exist. Refresh the page and try again.');
    }
    const rolePermissionError = assignRolePermissionError(req, roleSlugs);
    if (rolePermissionError) {
      await connection.rollback();
      return res.status(403).json({ message: rolePermissionError });
    }
    for (const roleSlug of roleSlugs) {
      const assignmentError = await departmentAssignmentError(connection, roleSlug, departmentId);
      if (assignmentError) {
        await connection.rollback();
        return badRequest(res, assignmentError);
      }
    }
    if (await emailTaken(connection, email)) {
      await connection.rollback();
      return badRequest(res, 'An account with that email already exists.');
    }
    if (!(await departmentExists(connection, departmentId))) {
      await connection.rollback();
      return badRequest(res, 'The selected department does not exist.');
    }
    let replacedSupervisor = false;
    if (roleSlugs.includes('supervisor')) {
      const conflict = await otherActiveSupervisors(connection, departmentId);
      if (conflict.length && !replaceSupervisor) {
        await connection.rollback();
        return badRequest(res, `${conflict[0].name} is already the active Supervisor for this Department. Enable “Replace existing Supervisor” to replace them.`);
      }
      if (conflict.length) {
        await replaceActiveSupervisors(connection, departmentId, null, req.user.id);
        replacedSupervisor = true;
      }
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const [result] = await connection.execute(
      'INSERT INTO users (department_id, name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
      [departmentId, name, email, phone, passwordHash, primaryRole]
    );
    for (const roleSlug of roleSlugs) {
      await assignRole(connection, result.insertId, roleSlug, req.user.id);
    }
    await writeAudit(connection, req.user.id, 'user_created', 'user', String(result.insertId), {
      email, role: primaryRole, roleSlugs, departmentId, replacedSupervisor
    });
    await connection.commit();
    return res.status(201).json({
      id: result.insertId, email, role: primaryRole, roleSlugs, departmentId, replacedSupervisor
    });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.patch('/users/:id', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid user identifier.');
  const name = req.body.name === undefined ? undefined : text(req.body.name, 150);
  const email = req.body.email === undefined ? undefined : text(req.body.email, 190).toLowerCase();
  const phone = req.body.phone === undefined ? undefined : (text(req.body.phone, 50) || null);
  const role = req.body.role === undefined ? undefined : text(req.body.role, 40);
  const suppliedRoleSlugs = req.body.roleSlugs;
  const hasRoleSlugs = suppliedRoleSlugs !== undefined;
  if (hasRoleSlugs && (!Array.isArray(suppliedRoleSlugs) || !suppliedRoleSlugs.length ||
      suppliedRoleSlugs.some((slug) => typeof slug !== 'string'))) {
    return badRequest(res, 'Select at least one valid role.');
  }
  const requestedRoleSlugs = hasRoleSlugs
    ? [...new Set(suppliedRoleSlugs.map((slug) => text(slug, 40)))] : null;
  const departmentId = req.body.departmentId === undefined ? undefined
    : (req.body.departmentId === null || req.body.departmentId === '' ? null : parseId(req.body.departmentId));
  const replaceSupervisor = wantsReplacement(req.body.replaceSupervisor);
  if (name === '' || (email !== undefined && !EMAIL_PATTERN.test(email)) || (role !== undefined && !ROLES.includes(role))) {
    return badRequest(res, 'Enter a valid name, email, and role.');
  }
  if (departmentId === undefined ? false : departmentId === null && req.body.departmentId !== null && req.body.departmentId !== '') {
    return badRequest(res, 'Invalid department.');
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.execute('SELECT * FROM users WHERE id = ? LIMIT 1 FOR UPDATE', [id]);
    if (!existing.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'User not found.' });
    }
    const current = existing[0];
    const [assigned] = await connection.execute(
      `SELECT r.slug FROM user_roles ur JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = ? ORDER BY r.slug`,
      [id]
    );
    const currentRoleSlugs = assigned.map((row) => row.slug);
    const nextEmail = email === undefined ? current.email : email;
    const nextRoleSlugs = requestedRoleSlugs;
    let nextRole = role === undefined ? current.role : role;
    if (nextRoleSlugs) {
      if (nextRoleSlugs.includes('requestor')) {
        await connection.rollback();
        return badRequest(res, 'Requester is no longer an assignable role. Use Reviewer (Supervisor).');
      }
      const foundRoles = await existingRoleSlugs(connection, nextRoleSlugs);
      if (foundRoles.length !== nextRoleSlugs.length) {
        await connection.rollback();
        return badRequest(res, 'One or more selected roles no longer exist. Refresh the page and try again.');
      }
      const rolePermissionError = assignRolePermissionError(req, nextRoleSlugs);
      if (rolePermissionError) {
        await connection.rollback();
        return res.status(403).json({ message: rolePermissionError });
      }
      if (nextRoleSlugs.includes('admin')) nextRole = 'admin';
      else if (!nextRoleSlugs.includes(nextRole)) {
        nextRole = nextRoleSlugs.find((slug) => USER_ROLES.includes(slug)) || current.role;
      }
    }
    if (nextEmail !== current.email && await emailTaken(connection, nextEmail, id)) {
      await connection.rollback();
      return badRequest(res, 'An account with that email already exists.');
    }
    const nextAssignedRoleSlugs = nextRoleSlugs || [nextRole];
    if (currentRoleSlugs.includes('admin') && current.active
      && !nextAssignedRoleSlugs.includes('admin') && await activeAdminCount(connection) <= 1) {
      await connection.rollback();
      return badRequest(res, 'The last active administrator cannot be demoted.');
    }
    const nextDepartmentId = departmentId === undefined ? current.department_id : departmentId;
    if (!(await departmentExists(connection, nextDepartmentId))) {
      await connection.rollback();
      return badRequest(res, 'The selected department does not exist.');
    }
    if (!nextRoleSlugs && role !== undefined && role !== current.role && !NEW_USER_ROLES.has(role)) {
      await connection.rollback();
      return badRequest(res, 'That legacy role can remain on this account but cannot be newly assigned.');
    }
    const roleSet = nextRoleSlugs || [nextRole];
    const departmentChanged = Number(nextDepartmentId || 0) !== Number(current.department_id || 0);
    const roleChanged = nextRole !== current.role;
    if (departmentChanged || roleChanged || nextRoleSlugs) {
      for (const roleSlug of roleSet) {
        const assignmentError = await departmentAssignmentError(
          connection, roleSlug, nextDepartmentId, Boolean(current.active)
        );
        if (assignmentError) {
          await connection.rollback();
          return badRequest(res, assignmentError);
        }
      }
    }
    let replacedSupervisor = false;
    if (roleSet.includes('supervisor') && current.active) {
      const conflict = await otherActiveSupervisors(connection, nextDepartmentId, id);
      if (conflict.length && !replaceSupervisor) {
        await connection.rollback();
        return badRequest(res, `${conflict[0].name} is already the active Supervisor for this Department. Enable “Replace existing Supervisor” to replace them.`);
      }
      if (conflict.length) {
        await replaceActiveSupervisors(connection, nextDepartmentId, id, req.user.id);
        replacedSupervisor = true;
      }
    }
    await connection.execute(
      'UPDATE users SET name = ?, email = ?, phone = ?, role = ?, department_id = ? WHERE id = ?',
      [name === undefined ? current.name : name, nextEmail,
        phone === undefined ? current.phone : phone, nextRole, nextDepartmentId, id]
    );
    if (nextRoleSlugs) {
      await connection.execute('DELETE FROM user_roles WHERE user_id = ?', [id]);
      for (const roleSlug of nextRoleSlugs) {
        await assignRole(connection, id, roleSlug, req.user.id);
      }
    } else if (nextRole !== current.role) {
      await connection.execute(
        `DELETE ur FROM user_roles ur JOIN roles r ON r.id = ur.role_id
          WHERE ur.user_id = ? AND r.slug = ?`,
        [id, current.role]
      );
      await assignRole(connection, id, nextRole, req.user.id);
    }
    await writeAudit(connection, req.user.id, 'user_updated', 'user', String(id), {
      email: nextEmail, role: nextRole,
      ...(nextRoleSlugs ? { roleSlugs: nextRoleSlugs } : {}),
      departmentId: nextDepartmentId, replacedSupervisor
    });
    await connection.commit();
    return res.json({
      id, email: nextEmail, role: nextRole,
      roleSlugs: nextRoleSlugs || currentRoleSlugs,
      departmentId: nextDepartmentId, replacedSupervisor
    });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.patch('/users/:id/status', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid user identifier.');
  const active = req.body.active === true || req.body.active === 'true';
  const replaceSupervisor = wantsReplacement(req.body.replaceSupervisor);
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.execute('SELECT id, email, role, active, department_id AS departmentId FROM users WHERE id = ? LIMIT 1 FOR UPDATE', [id]);
    if (!existing.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'User not found.' });
    }
    if (existing[0].active && !active && await userHasRole(connection, id, 'admin')
      && await activeAdminCount(connection) <= 1) {
      await connection.rollback();
      return badRequest(res, 'The last active administrator cannot be deactivated.');
    }
    let replacedSupervisor = false;
    if (active) {
      const assignmentError = await departmentAssignmentError(connection, existing[0].role, existing[0].departmentId);
      if (assignmentError) {
        await connection.rollback();
        return badRequest(res, assignmentError);
      }
      if (existing[0].role === 'supervisor') {
        const conflict = await otherActiveSupervisors(connection, existing[0].departmentId, id);
        if (conflict.length && !replaceSupervisor) {
          await connection.rollback();
          return badRequest(res, `${conflict[0].name} is already the active Supervisor for this Department. Enable “Replace existing Supervisor” to replace them.`);
        }
        if (conflict.length) {
          await replaceActiveSupervisors(connection, existing[0].departmentId, id, req.user.id);
          replacedSupervisor = true;
        }
      }
    }
    await connection.execute('UPDATE users SET active = ? WHERE id = ?', [active ? 1 : 0, id]);
    await writeAudit(connection, req.user.id, active ? 'user_activated' : 'user_deactivated', 'user', String(id), {
      email: existing[0].email, replacedSupervisor
    });
    await connection.commit();
    return res.json({ id, active, replacedSupervisor });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.delete('/users/:id', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid user identifier.');
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.execute('SELECT id, email, role, active FROM users WHERE id = ? LIMIT 1 FOR UPDATE', [id]);
    if (!existing.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'User not found.' });
    }
    if (existing[0].active && await userHasRole(connection, id, 'admin')
      && await activeAdminCount(connection) <= 1) {
      await connection.rollback();
      return badRequest(res, 'The last active administrator cannot be deleted.');
    }
    if (Number(req.user.id) === id) {
      await connection.rollback();
      return badRequest(res, 'You cannot delete your own account.');
    }
    // Soft deletion preserves all historical purchase, approval, and audit references.
    await connection.execute('UPDATE users SET active = FALSE WHERE id = ?', [id]);
    await writeAudit(connection, req.user.id, 'user_deleted', 'user', String(id), {
      email: existing[0].email, softDeleted: true
    });
    await connection.commit();
    return res.json({ deleted: true, softDeleted: true });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.post('/users/:id/reset-password', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid user identifier.');
  const supplied = String(req.body.password || '');
  let password = supplied;
  if (password && password.length < 12) return badRequest(res, 'A temporary password must be at least 12 characters.');
  if (!password) password = temporaryPassword();
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.execute('SELECT id, email, role, active FROM users WHERE id = ? LIMIT 1 FOR UPDATE', [id]);
    if (!existing.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'User not found.' });
    }
    const passwordHash = await bcrypt.hash(password, 12);
    await connection.execute('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, id]);
    await writeAudit(connection, req.user.id, 'password_reset', 'user', String(id), {
      email: existing[0].email, generated: !supplied
    });
    await connection.commit();
    return res.json({ id, email: existing[0].email, temporaryPassword: supplied ? undefined : password });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.get('/users/:id/activity', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return badRequest(res, 'Invalid user identifier.');
  try {
    const [[account]] = await pool.execute(
      'SELECT id, name, email, role, active, created_at AS createdAt FROM users WHERE id = ? LIMIT 1', [id]
    );
    if (!account) return res.status(404).json({ message: 'User not found.' });
    const [activity] = await pool.query(
      `SELECT a.id, a.action, a.entity_type AS entityType, a.entity_id AS entityId,
        a.details, a.created_at AS createdAt
       FROM audit_logs a
       WHERE a.user_id = ? OR (a.entity_type = 'user' AND a.entity_id = ?)
       ORDER BY a.id DESC LIMIT 100`,
      [id, String(id)]
    );
    return res.json({ account, activity });
  } catch (error) { return next(error); }
});

async function validateBulkUsers(rows, connection) {
  const [departments] = await connection.execute(
    `SELECT d.id, d.name, d.parent_id AS parentId
       FROM departments d ORDER BY d.name`
  );
  const [supervisors] = await connection.execute(
    `SELECT id, name, department_id AS departmentId FROM users
      WHERE role = 'supervisor' AND active = TRUE ORDER BY id`
  );
  const incoming = Array.isArray(rows) ? rows : [];
  if (!incoming.length) return { rows: [], validCount: 0, invalidCount: 0, departments };
  if (incoming.length > MAX_BULK_ROWS) return { tooMany: true, limit: MAX_BULK_ROWS, rows: [], validCount: 0, invalidCount: 0, departments };

  const results = incoming.slice(0, MAX_BULK_ROWS).map((raw, index) => {
    const source = raw && typeof raw === 'object' ? raw : {};
    const firstName = text(source.firstName ?? source['First Name'] ?? source['first name'], 80);
    const lastName = text(source.lastName ?? source['Last Name'] ?? source['last name'], 80);
    const name = [firstName, lastName].filter(Boolean).join(' ') || text(source.name, 150);
    const email = text(source.email ?? source.Email, 190).toLowerCase();
    const role = text(source.role ?? source.Role, 40).toLowerCase();
    const departmentName = text(source.department ?? source.Department, 100);
    const phone = text(source.phone ?? source['Phone Number'] ?? source['phone number'] ?? source.phoneNumber, 50);
    const matchingDepartments = departments.filter((item) => item.name.toLowerCase() === departmentName.toLowerCase());
    const department = matchingDepartments.length === 1 ? matchingDepartments[0] : null;
    const errors = [];
    if (!name) errors.push('Missing name');
    if (!EMAIL_PATTERN.test(email)) errors.push('Invalid email');
    if (!NEW_USER_ROLES.has(role)) errors.push('Invalid or unavailable role');
    if (departmentName && matchingDepartments.length === 0) errors.push('Invalid department');
    if (matchingDepartments.length > 1) errors.push('Department name is ambiguous; use the user form to select its department.');
    if (DEPARTMENT_ASSIGNED_ROLES.includes(role) && !department) {
      errors.push('This role must be assigned to a Department or subdepartment');
    }
    if (role === 'supervisor' && department) {
      const existing = supervisors.find((item) => Number(item.departmentId) === department.id);
      if (existing) errors.push(`Department already has an active Supervisor (${existing.name})`);
    }
    return {
      row: index + 1, name, email, role, phone,
      department: department?.name || departmentName,
      departmentId: department?.id || null,
      valid: errors.length === 0,
      errors
    };
  });

  const seen = new Map();
  for (const result of results) {
    if (!EMAIL_PATTERN.test(result.email)) continue;
    if (seen.has(result.email)) {
      result.valid = false;
      result.errors.push(`Duplicate email in file (row ${seen.get(result.email)})`);
    } else {
      seen.set(result.email, result.row);
    }
  }
  for (const result of results) {
    if (result.valid && await emailTaken(connection, result.email)) {
      result.valid = false;
      result.errors.push('Email already registered');
    }
  }
  const seenSupervisorDepartments = new Set();
  for (const result of results) {
    if (!result.valid || result.role !== 'supervisor' || !result.departmentId) continue;
    if (seenSupervisorDepartments.has(result.departmentId)) {
      result.valid = false;
      result.errors.push('Multiple Supervisors for the same Department in this file');
    } else {
      seenSupervisorDepartments.add(result.departmentId);
    }
  }
  return {
    rows: results,
    validCount: results.filter((result) => result.valid).length,
    invalidCount: results.filter((result) => !result.valid).length,
    departments
  };
}

router.post('/users/bulk/validate', async (req, res, next) => {
  try {
    const report = await validateBulkUsers(req.body.users, pool);
    if (report.tooMany) return badRequest(res, `A maximum of ${report.limit} users can be imported at once.`);
    return res.json(report);
  } catch (error) { return next(error); }
});

router.post('/users/bulk', async (req, res, next) => {
  const connection = await pool.getConnection();
  try {
    const report = await validateBulkUsers(req.body.users, connection);
    if (report.tooMany) return badRequest(res, `A maximum of ${report.limit} users can be imported at once.`);
    const valid = report.rows.filter((result) => result.valid);
    const imported = [];
    const failed = report.rows.filter((result) => !result.valid);
    if (valid.length) {
      await connection.beginTransaction();
      for (const record of valid) {
        const password = temporaryPassword();
        const passwordHash = await bcrypt.hash(password, 12);
        const [result] = await connection.execute(
          'INSERT INTO users (department_id, name, email, phone, password_hash, role) VALUES (?, ?, ?, ?, ?, ?)',
          [record.departmentId, record.name, record.email, record.phone || null, passwordHash, record.role]
        );
        await assignRole(connection, result.insertId, record.role, req.user.id);
        imported.push({ id: result.insertId, row: record.row, name: record.name, email: record.email, temporaryPassword: password });
        await writeAudit(connection, req.user.id, 'user_imported', 'user', String(result.insertId), {
          email: record.email, role: record.role, departmentId: record.departmentId
        });
      }
      await writeAudit(connection, req.user.id, 'bulk_import_completed', 'user', 'bulk', {
        imported: imported.length, failed: failed.length
      });
      await connection.commit();
    }
    return res.json({ total: report.rows.length, imported, failed });
  } catch (error) {
    try { await connection.rollback(); } catch {}
    return next(error);
  } finally { connection.release(); }
});

export default router;
