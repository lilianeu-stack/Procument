import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import pool from '../config/db.js';
import { allowPermission, apiError } from '../middleware/auth.js';
import { createNotification, writeAudit } from '../lib/events.js';
import {
  parseSubStockInput, parseSubStockStockInInput, parseSubStockStockOutInput
} from '../services/stock-management-input.js';
import { REQUISITION_STATUS } from '../utils/requisition-status.js';
import { toUtcDateTime } from '../utils/dates.js';

const router = Router();

function parseId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function text(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function transactionReference() {
  return `TRF-${new Date().getUTCFullYear()}-${randomBytes(5).toString('hex').toUpperCase()}`;
}

function stockTransactionReference(prefix) {
  return `${prefix}-${new Date().getUTCFullYear()}-${randomBytes(5).toString('hex').toUpperCase()}`;
}

async function validateDepartment(connection, subDepartmentId) {
  const [[department]] = await connection.execute(
    `SELECT child.id, child.name, child.parent_id AS parentId,
        parent.name AS parentName
       FROM departments child
       JOIN departments parent ON parent.id = child.parent_id
      WHERE child.id = ? LIMIT 1`,
    [subDepartmentId]
  );
  return department || null;
}

async function validateAssignee(connection, userId, role, subDepartmentId) {
  if (!userId) return null;
  const allowedRoles = role === 'supervisor' ? ['supervisor', 'approver', 'reviewer'] : [role];
  const rolePlaceholders = allowedRoles.map(() => '?').join(', ');
  const [[user]] = await connection.execute(
    `SELECT u.id, u.department_id AS departmentId, d.parent_id AS parentId,
        MAX(r.slug IN (${rolePlaceholders})) AS hasRole,
        MAX(u.role IN (${rolePlaceholders})) AS hasPrimaryRole
       FROM users u
       LEFT JOIN departments d ON d.id = u.department_id
       LEFT JOIN user_roles ur ON ur.user_id = u.id
       LEFT JOIN roles r ON r.id = ur.role_id
      WHERE u.id = ? AND u.active = TRUE
      GROUP BY u.id, u.department_id, d.parent_id
      LIMIT 1`,
    [...allowedRoles, ...allowedRoles, userId]
  );
  if (!user || !(Number(user.hasRole) || Number(user.hasPrimaryRole))) return false;
  if (!user.departmentId) return false;
  const [departments] = await connection.execute(
    `SELECT id, parent_id AS parentId FROM departments
      WHERE id IN (?, ?, ?)`,
    [subDepartmentId, user.departmentId, user.parentId || subDepartmentId]
  );
  const byId = new Map(departments.map((department) => [Number(department.id), department]));
  const stockDepartment = byId.get(subDepartmentId);
  const userDepartment = byId.get(Number(user.departmentId));
  const sameFamily = Number(user.departmentId) === subDepartmentId
    || Number(user.parentId) === subDepartmentId
    || Number(stockDepartment?.parentId) === Number(user.departmentId)
    || (Number(user.parentId) > 0 && Number(user.parentId) === Number(stockDepartment?.parentId));
  return sameFamily;
}

async function replaceAssignments(connection, subStockId, input, assignedBy) {
  await connection.execute('DELETE FROM sub_stock_assignments WHERE sub_stock_id = ?', [subStockId]);
  for (const [userId, role] of [
    [input.supervisorId, 'supervisor'],
    [input.stockKeeperId, 'storekeeper']
  ]) {
    if (userId) {
      await connection.execute(
        `INSERT INTO sub_stock_assignments
          (sub_stock_id, user_id, assignment_role, assigned_by)
         VALUES (?, ?, ?, ?)`,
        [subStockId, userId, role, assignedBy]
      );
    }
  }
}

async function subStockAssignments(connection, ids) {
  if (!ids.length) return new Map();
  const placeholders = ids.map(() => '?').join(',');
  const [rows] = await connection.execute(
    `SELECT a.sub_stock_id AS subStockId, a.assignment_role AS role,
        u.id AS userId, u.name AS userName
       FROM sub_stock_assignments a
       JOIN users u ON u.id = a.user_id
      WHERE a.sub_stock_id IN (${placeholders})
      ORDER BY u.name`,
    ids
  );
  const assignments = new Map();
  for (const row of rows) {
    const id = Number(row.subStockId);
    const current = assignments.get(id) || { supervisors: [], stockKeepers: [] };
    const entry = { id: Number(row.userId), name: row.userName };
    if (row.role === 'supervisor') current.supervisors.push(entry);
    else current.stockKeepers.push(entry);
    assignments.set(id, current);
  }
  return assignments;
}

async function listStockRequests(connection, subStockIds, limit = null) {
  if (!subStockIds.length) return [];
  const [requests] = await connection.execute(
    `SELECT sr.id AS requestId, sri.id AS requestItemId, sr.reference,
        sr.purpose, sr.destination, sr.request_comments AS requestComments,
        sr.stockkeeper_comments AS stockkeeperComments, sr.rejection_reason AS rejectionReason,
        sr.status AS requestStatus, sr.stockkeeper_decision AS stockkeeperDecision,
        sr.submitted_at AS submittedAt, sr.routed_at AS routedAt,
        requester.name AS requester, keeper.name AS stockkeeper,
        sr.department_id AS departmentId, d.name AS department,
        sri.item_id AS itemId, i.name AS itemName, i.sku, i.unit,
        sri.quantity AS requestedQuantity,
        COALESCE(sri.accepted_quantity,
          CASE WHEN sr.stockkeeper_decision = 'Accepted' THEN sri.quantity ELSE 0 END) AS acceptedQuantity,
        sri.issued_quantity AS issuedQuantity,
        COALESCE(sri.accepted_quantity, sri.quantity) - sri.issued_quantity AS outstandingQuantity,
        i.quantity AS availableQuantity, s.name AS subStockName
       FROM store_requests sr
       JOIN store_request_items sri ON sri.store_request_id = sr.id
       JOIN items i ON i.id = sri.item_id
       JOIN sub_stocks s ON s.id = i.sub_stock_id
       JOIN users requester ON requester.id = sr.requester_id
       LEFT JOIN users keeper ON keeper.id = sr.stockkeeper_decision_by
       LEFT JOIN departments d ON d.id = sr.department_id
       LEFT JOIN requisitions r ON r.id = sr.requisition_id
      WHERE i.sub_stock_id IN (${subStockIds.map(() => '?').join(',')})
        AND (sr.requisition_id IS NULL
          OR (r.routing_destination IN ('Stock Keeper','Split') AND r.status <> 'Cancelled'))
      ORDER BY COALESCE(sr.routed_at, sr.submitted_at, sr.created_at) DESC, sr.id DESC, sri.id
      ${limit === null ? '' : 'LIMIT 100'}`,
    subStockIds
  );
  return requests.map((line) => ({
    ...line,
    requestId: Number(line.requestId),
    requestItemId: Number(line.requestItemId),
    itemId: Number(line.itemId),
    requestedQuantity: Number(line.requestedQuantity),
    acceptedQuantity: Number(line.acceptedQuantity),
    issuedQuantity: Number(line.issuedQuantity),
    outstandingQuantity: Number(line.outstandingQuantity),
    availableQuantity: Number(line.availableQuantity)
  }));
}

router.use((req, res, next) => {
  const inventoryReadRoute = req.method === 'GET'
    && (req.path === '/overview'
      || /^\/sub-stocks\/\d+\/(items|movements)$/.test(req.path));
  if (!inventoryReadRoute) {
    return allowPermission('manage', 'Stock Management')(req, res, next);
  }
  if (req.ability?.can('read', 'Inventory') || req.ability?.can('manage', 'Stock Management')) {
    return next();
  }
  return next(apiError(403, 'You do not have permission to view this inventory.', 'FORBIDDEN'));
});

router.get('/options', async (_req, res, next) => {
  try {
    const [departments] = await pool.execute(
      `SELECT parent.id AS id, parent.name,
          child.id AS subDepartmentId, child.name AS subDepartmentName
         FROM departments parent
         JOIN departments child ON child.parent_id = parent.id
        ORDER BY parent.name, child.name`
    );
    const [users] = await pool.execute(
      `SELECT DISTINCT u.id, u.name, u.department_id AS departmentId,
          d.parent_id AS parentId,
          COALESCE(r.slug, u.role) AS role
         FROM users u
         LEFT JOIN departments d ON d.id = u.department_id
         LEFT JOIN user_roles ur ON ur.user_id = u.id
         LEFT JOIN roles r ON r.id = ur.role_id
        WHERE u.active = TRUE
          AND (u.role IN ('supervisor','approver','reviewer','storekeeper')
            OR r.slug IN ('supervisor','approver','reviewer','storekeeper'))
        ORDER BY u.name, u.id`
    );
    const byDepartment = new Map();
    for (const row of departments) {
      const current = byDepartment.get(Number(row.id)) || {
        id: Number(row.id), name: row.name, subDepartments: []
      };
      current.subDepartments.push({
        id: Number(row.subDepartmentId), name: row.subDepartmentName
      });
      byDepartment.set(Number(row.id), current);
    }
    const supervisors = new Map();
    const stockKeepers = new Map();
    for (const user of users) {
      if (['supervisor', 'approver', 'reviewer'].includes(user.role)) supervisors.set(Number(user.id), user);
      if (user.role === 'storekeeper') stockKeepers.set(Number(user.id), user);
    }
    return res.json({
      departments: [...byDepartment.values()],
      supervisors: [...supervisors.values()].map(({ id, name, departmentId, parentId }) => ({
        id: Number(id), name, departmentId: departmentId === null ? null : Number(departmentId),
        parentId: parentId === null ? null : Number(parentId)
      })),
      stockKeepers: [...stockKeepers.values()].map(({ id, name, departmentId, parentId }) => ({
        id: Number(id), name, departmentId: departmentId === null ? null : Number(departmentId),
        parentId: parentId === null ? null : Number(parentId)
      }))
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/overview', async (req, res, next) => {
  const search = text(req.query.search, 100);
  const status = text(req.query.status, 12);
  if (status && !['Active', 'Inactive'].includes(status)) {
    return res.status(400).json({ message: 'Choose Active or Inactive status.' });
  }
  const departmentId = req.query.departmentId ? parseId(req.query.departmentId) : null;
  const subDepartmentId = req.query.subDepartmentId ? parseId(req.query.subDepartmentId) : null;
  const selectedSubStockId = req.query.subStockId ? parseId(req.query.subStockId) : null;
  if ((req.query.departmentId && !departmentId)
    || (req.query.subDepartmentId && !subDepartmentId)
    || (req.query.subStockId && !selectedSubStockId)) {
    return res.status(400).json({ message: 'Invalid Sub-Stock filter.' });
  }
  const filters = ['(? = \'\' OR s.name LIKE ? OR s.code LIKE ? OR d.name LIKE ? OR p.name LIKE ?)'];
  const params = [search, `%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`];
  if (status) { filters.push('s.status = ?'); params.push(status); }
  if (departmentId) { filters.push('p.id = ?'); params.push(departmentId); }
  if (subDepartmentId) { filters.push('s.department_id = ?'); params.push(subDepartmentId); }
  if (selectedSubStockId) { filters.push('s.id = ?'); params.push(selectedSubStockId); }
  try {
    const [subStocks] = await pool.execute(
      `SELECT s.id, s.name, s.code, s.department_id AS subDepartmentId,
          d.name AS subDepartment, p.id AS departmentId, p.name AS department,
          s.description, s.status, s.created_at AS createdAt, s.updated_at AS updatedAt,
          COUNT(i.id) AS itemCount, COALESCE(SUM(i.quantity), 0) AS totalUnits,
          COALESCE(SUM(i.quantity = 0), 0) AS outOfStockItems,
          COALESCE(SUM(i.quantity > 0 AND i.quantity <= i.reorder_level), 0) AS lowStockItems
         FROM sub_stocks s
         JOIN departments d ON d.id = s.department_id
         JOIN departments p ON p.id = d.parent_id
         LEFT JOIN items i ON i.sub_stock_id = s.id
        WHERE ${filters.join(' AND ')}
        GROUP BY s.id
        ORDER BY p.name, d.name, s.name`,
      params
    );
    const ids = subStocks.map((row) => Number(row.id));
    const isStockManager = req.ability?.can('manage', 'Stock Management');
    const assignments = isStockManager ? await subStockAssignments(pool, ids) : new Map();
    const [totals] = await pool.execute(
      `SELECT COUNT(DISTINCT s.id) AS subStockCount,
          COUNT(DISTINCT CASE WHEN s.status = 'Active' THEN s.id END) AS activeSubStocks,
          COUNT(DISTINCT CASE WHEN s.status = 'Inactive' THEN s.id END) AS inactiveSubStocks,
          COUNT(i.id) AS inventoryItems,
          COALESCE(SUM(i.quantity = 0), 0) AS outOfStockItems,
          COALESCE(SUM(i.quantity > 0 AND i.quantity <= i.reorder_level), 0) AS lowStockItems
         FROM sub_stocks s
         JOIN departments d ON d.id = s.department_id
         JOIN departments p ON p.id = d.parent_id
         LEFT JOIN items i ON i.sub_stock_id = s.id
        WHERE ${filters.join(' AND ')}`,
      params
    );
    const recentMovements = ids.length ? (await pool.execute(
      `SELECT m.id, m.item_id AS itemId, m.movement_type AS type, m.direction, m.quantity,
          m.reference_no AS referenceNo, m.source, m.description,
          m.balance_after AS balance, m.movement_at AS movementAt,
          u.name AS responsibleUser, i.name AS itemName, i.sku,
          s.name AS subStockName, d.name AS subDepartment, p.name AS department
         FROM inventory_movements m
         JOIN items i ON i.id = m.item_id AND i.sub_stock_id = m.sub_stock_id
         JOIN sub_stocks s ON s.id = m.sub_stock_id
         JOIN departments d ON d.id = s.department_id
         JOIN departments p ON p.id = d.parent_id
         LEFT JOIN users u ON u.id = m.user_id
        WHERE m.sub_stock_id IN (${ids.map(() => '?').join(',')})
        ORDER BY COALESCE(m.movement_at, m.created_at) DESC, m.id DESC
        LIMIT 20`,
      ids
    ))[0] : [];
    const stockRequests = isStockManager ? await listStockRequests(pool, ids, 100) : [];
    return res.json({
      stats: Object.fromEntries(Object.entries(totals[0] || {}).map(([key, value]) => [key, Number(value) || 0])),
      recentMovements,
      stockRequests,
      subStocks: subStocks.map((row) => ({
        ...row,
        id: Number(row.id),
        itemCount: Number(row.itemCount),
        totalUnits: Number(row.totalUnits),
        outOfStockItems: Number(row.outOfStockItems),
        lowStockItems: Number(row.lowStockItems),
        ...(isStockManager
          ? { assignments: assignments.get(Number(row.id)) || { supervisors: [], stockKeepers: [] } }
          : {})
      }))
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/unassigned-items', async (_req, res, next) => {
  try {
    const [items] = await pool.execute(
      `SELECT i.id, i.sku, i.name, i.category, i.unit, i.quantity,
          i.department_id AS departmentId, d.name AS department,
          COUNT(m.id) AS movementCount
         FROM items i
         LEFT JOIN departments d ON d.id = i.department_id
         LEFT JOIN inventory_movements m ON m.item_id = i.id AND m.sub_stock_id IS NULL
        WHERE i.sub_stock_id IS NULL
        GROUP BY i.id
        ORDER BY i.name`
    );
    return res.json({ items: items.map((item) => ({
      ...item,
      id: Number(item.id),
      quantity: Number(item.quantity),
      departmentId: item.departmentId === null ? null : Number(item.departmentId),
      movementCount: Number(item.movementCount)
    })) });
  } catch (error) {
    return next(error);
  }
});

router.post('/sub-stocks', async (req, res, next) => {
  const { input, error: validationError } = parseSubStockInput(req.body);
  if (validationError) return res.status(400).json({ message: validationError });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const department = await validateDepartment(connection, input.subDepartmentId);
    if (!department || Number(department.parentId) !== input.departmentId) {
      await connection.rollback();
      return res.status(400).json({ message: 'Choose a Sub-Department belonging to the selected Parent Department.' });
    }
    for (const [userId, role, label] of [
      [input.supervisorId, 'supervisor', 'Supervisor/Reviewer'],
      [input.stockKeeperId, 'storekeeper', 'Stock Keeper']
    ]) {
      const valid = await validateAssignee(connection, userId, role, department.id);
      if (valid === false) {
        await connection.rollback();
        return res.status(400).json({ message: `Choose an active ${label} assigned to this department family.` });
      }
    }
    const [result] = await connection.execute(
      `INSERT INTO sub_stocks (name, code, department_id, description, status, created_by)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [input.name, input.code, department.id, input.description || null, input.status, req.user.id]
    );
    const id = Number(result.insertId);
    await replaceAssignments(connection, id, input, req.user.id);
    await writeAudit(connection, req.user.id, 'created', 'sub_stock', id, {
      name: input.name, code: input.code, departmentId: department.id,
      department: department.name, parentDepartment: department.parentName,
      status: input.status, supervisorId: input.supervisorId, stockKeeperId: input.stockKeeperId
    }, { newStatus: input.status });
    await connection.commit();
    return res.status(201).json({ id, message: 'Sub-Stock created.' });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'That Sub-Stock code is already in use.' });
    return next(error);
  } finally {
    if (connection) connection.release();
  }
});

router.post('/sub-stocks/:id/items/:itemId/assign', async (req, res, next) => {
  const subStockId = parseId(req.params.id);
  const itemId = parseId(req.params.itemId);
  if (!subStockId || !itemId) return res.status(400).json({ message: 'Invalid Sub-Stock or item identifier.' });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[subStock]] = await connection.execute(
      `SELECT s.id, s.department_id AS departmentId,
          d.parent_id AS parentDepartmentId, s.status
         FROM sub_stocks s JOIN departments d ON d.id = s.department_id
        WHERE s.id = ? FOR UPDATE`,
      [subStockId]
    );
    const [[item]] = await connection.execute(
      `SELECT id, sku, department_id AS departmentId, sub_stock_id AS subStockId
         FROM items WHERE id = ? FOR UPDATE`,
      [itemId]
    );
    if (!subStock || !item) {
      await connection.rollback();
      return res.status(404).json({ message: 'Sub-Stock or inventory item not found.' });
    }
    if (subStock.status !== 'Active') {
      await connection.rollback();
      return res.status(409).json({ message: 'Legacy inventory can only be assigned to an active Sub-Stock.' });
    }
    if (item.subStockId) {
      await connection.rollback();
      return res.status(409).json({ message: 'This inventory item already belongs to a Sub-Stock.' });
    }
    if (item.departmentId
      && Number(item.departmentId) !== Number(subStock.departmentId)
      && Number(item.departmentId) !== Number(subStock.parentDepartmentId)) {
      await connection.rollback();
      return res.status(409).json({ message: 'Assign this item to a Sub-Stock in its existing Sub-Department.' });
    }
    await connection.execute(
      'UPDATE items SET sub_stock_id = ?, department_id = ? WHERE id = ? AND sub_stock_id IS NULL',
      [subStockId, subStock.departmentId, itemId]
    );
    await connection.execute(
      `UPDATE inventory_movements
          SET sub_stock_id = ?, department_id = ?
        WHERE item_id = ? AND sub_stock_id IS NULL`,
      [subStockId, subStock.departmentId, itemId]
    );
    await writeAudit(connection, req.user.id, 'assigned_to_sub_stock', 'inventory_item', itemId, {
      subStockId, departmentId: subStock.departmentId, sku: item.sku
    });
    await connection.commit();
    return res.json({ message: 'Existing inventory and its movement history were assigned to the Sub-Stock.' });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'That SKU already exists in this Sub-Stock.' });
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }
});

router.patch('/sub-stocks/:id', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid Sub-Stock identifier.' });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[existing]] = await connection.execute(
      `SELECT s.id, s.name, s.code, s.department_id AS subDepartmentId,
          d.parent_id AS departmentId, s.description, s.status
         FROM sub_stocks s JOIN departments d ON d.id = s.department_id
        WHERE s.id = ? FOR UPDATE`,
      [id]
    );
    if (!existing) {
      await connection.rollback();
      return res.status(404).json({ message: 'Sub-Stock not found.' });
    }
    const [[currentAssignments]] = await connection.execute(
      `SELECT
          MAX(CASE WHEN assignment_role = 'supervisor' THEN user_id END) AS supervisorId,
          MAX(CASE WHEN assignment_role = 'storekeeper' THEN user_id END) AS stockKeeperId
         FROM sub_stock_assignments WHERE sub_stock_id = ?`,
      [id]
    );
    const { input, error: validationError } = parseSubStockInput(req.body, {
      ...existing,
      supervisorId: currentAssignments.supervisorId,
      stockKeeperId: currentAssignments.stockKeeperId
    });
    if (validationError) {
      await connection.rollback();
      return res.status(400).json({ message: validationError });
    }
    const department = await validateDepartment(connection, input.subDepartmentId);
    if (!department || Number(department.parentId) !== input.departmentId) {
      await connection.rollback();
      return res.status(400).json({ message: 'Choose a Sub-Department belonging to the selected Parent Department.' });
    }
    for (const [userId, role, label] of [
      [input.supervisorId, 'supervisor', 'Supervisor/Reviewer'],
      [input.stockKeeperId, 'storekeeper', 'Stock Keeper']
    ]) {
      const valid = await validateAssignee(connection, userId, role, department.id);
      if (valid === false) {
        await connection.rollback();
        return res.status(400).json({ message: `Choose an active ${label} assigned to this department family.` });
      }
    }
    if (existing.status === 'Active' && input.status === 'Inactive') {
      const [[stock]] = await connection.execute(
        `SELECT COALESCE(SUM(i.quantity > 0), 0) AS stockedItems
           FROM items i WHERE i.sub_stock_id = ?`,
        [id]
      );
      const [[pending]] = await connection.execute(
        `SELECT
            (SELECT COUNT(*) FROM store_request_items sri
              JOIN store_requests sr ON sr.id = sri.store_request_id
              JOIN items i ON i.id = sri.item_id
             WHERE i.sub_stock_id = ?
               AND sr.status NOT IN ('Issued','Rejected','Cancelled','Completed')) AS pendingRequests,
            (SELECT COUNT(*) FROM purchase_order_delivery_items delivery
              LEFT JOIN items i ON i.id = delivery.inventory_item_id
             WHERE delivery.status IN ('Pending','Accepted','Partially received')
               AND (i.sub_stock_id = ? OR
                 (delivery.inventory_item_id IS NULL AND delivery.department_id = ?))) AS pendingDeliveries`,
        [id, id, existing.subDepartmentId]
      );
      if (Number(stock.stockedItems) > 0 || Number(pending.pendingRequests) > 0
        || Number(pending.pendingDeliveries) > 0) {
        await connection.rollback();
        return res.status(409).json({
          message: 'Transfer or issue remaining stock and resolve pending requests before deactivating this Sub-Stock.'
        });
      }
    }
    if (Number(existing.subDepartmentId) !== department.id) {
      const [[history]] = await connection.execute(
        `SELECT
            (SELECT COUNT(*) FROM items WHERE sub_stock_id = ?) AS itemCount,
            (SELECT COUNT(*) FROM inventory_movements WHERE sub_stock_id = ?) AS movementCount`,
        [id, id]
      );
      if (Number(history.itemCount) || Number(history.movementCount)) {
        await connection.rollback();
        return res.status(409).json({
          message: 'A Sub-Stock with inventory history cannot be moved to another Sub-Department.'
        });
      }
    }
    await connection.execute(
      `UPDATE sub_stocks
          SET name = ?, code = ?, department_id = ?, description = ?, status = ?
        WHERE id = ?`,
      [input.name, input.code, department.id, input.description || null, input.status, id]
    );
    await replaceAssignments(connection, id, input, req.user.id);
    await writeAudit(connection, req.user.id, 'updated', 'sub_stock', id, {
      before: existing,
      after: {
        name: input.name, code: input.code, departmentId: department.id,
        description: input.description || null, status: input.status,
        supervisorId: input.supervisorId, stockKeeperId: input.stockKeeperId
      }
    }, { previousStatus: existing.status, newStatus: input.status });
    await connection.commit();
    return res.json({ id, message: 'Sub-Stock updated.' });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'That Sub-Stock code is already in use.' });
    return next(error);
  } finally {
    if (connection) connection.release();
  }
});

router.get('/sub-stocks/:id/items', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid Sub-Stock identifier.' });
  try {
    const [items] = await pool.execute(
      `SELECT i.id, i.sku, i.name, i.category, NULL AS description, i.unit, i.quantity,
          i.reorder_level AS reorderLevel, i.unit_cost AS unitCost,
          i.storage_location AS storageLocation, i.updated_at AS updatedAt,
          (SELECT MAX(COALESCE(m.movement_at, m.created_at))
             FROM inventory_movements m
            WHERE m.item_id = i.id AND m.sub_stock_id = i.sub_stock_id AND m.direction = 'In') AS lastStockInDate,
          (SELECT MAX(COALESCE(m.movement_at, m.created_at))
             FROM inventory_movements m
            WHERE m.item_id = i.id AND m.sub_stock_id = i.sub_stock_id AND m.direction = 'Out') AS lastStockOutDate,
          CASE WHEN i.quantity = 0 THEN 'Out of Stock'
            WHEN i.quantity <= i.reorder_level THEN 'Low Stock' ELSE 'Available' END AS status
         FROM items i WHERE i.sub_stock_id = ?
        ORDER BY i.name`,
      [id]
    );
    return res.json({ items });
  } catch (error) {
    return next(error);
  }
});

router.get('/sub-stocks/:id/issue-requests', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid Sub-Stock identifier.' });
  try {
    const requests = await listStockRequests(pool, [id]);
    return res.json({ requests });
  } catch (error) {
    return next(error);
  }
});

router.post('/sub-stocks/:id/stock-in', async (req, res, next) => {
  const subStockId = parseId(req.params.id);
  const { input, error: validationError } = parseSubStockStockInInput(req.body);
  if (validationError) return res.status(400).json({ message: validationError });
  if (!subStockId) return res.status(400).json({ message: 'Invalid Sub-Stock identifier.' });
  const { itemId, quantity, source, comments, idempotencyKey, date } = input;
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[previous]] = await connection.execute(
      `SELECT item_id AS itemId, sub_stock_id AS subStockId, quantity,
          movement_type AS movementType, direction, reference_no AS reference
         FROM inventory_movements WHERE idempotency_key = ? LIMIT 1 FOR UPDATE`,
      [idempotencyKey]
    );
    if (previous) {
      await connection.rollback();
      if (Number(previous.itemId) !== itemId || Number(previous.subStockId) !== subStockId
        || Number(previous.quantity) !== quantity || previous.direction !== 'In'
        || previous.movementType !== 'Receipt') {
        return res.status(409).json({ message: 'This idempotency key was already used for a different stock transaction.' });
      }
      return res.json({ reference: previous.reference, duplicate: true, message: 'This stock-in transaction was already recorded.' });
    }
    const [[item]] = await connection.execute(
      `SELECT i.id, i.name, i.quantity, i.department_id AS departmentId,
          i.storage_location AS storageLocation, s.status AS subStockStatus
         FROM items i JOIN sub_stocks s ON s.id = i.sub_stock_id
        WHERE i.id = ? AND i.sub_stock_id = ? FOR UPDATE`,
      [itemId, subStockId]
    );
    if (!item) {
      await connection.rollback();
      return res.status(404).json({ message: 'The item does not belong to this Sub-Stock.' });
    }
    if (item.subStockStatus !== 'Active') {
      await connection.rollback();
      return res.status(409).json({ message: 'Stock can only be received into an active Sub-Stock.' });
    }
    const balance = Number(item.quantity) + quantity;
    if (balance > 4294967295) {
      await connection.rollback();
      return res.status(400).json({ message: 'The resulting stock balance exceeds the supported limit.' });
    }
    const reference = stockTransactionReference('SMI');
    const movementAt = toUtcDateTime(date);
    const [receiptResult] = await connection.execute(
      `INSERT INTO goods_receipts
        (reference, source, received_by, received_by_name, expected_at, grn_date,
         comments, idempotency_key, receipt_method)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'manual')`,
      [reference, source, req.user.id, req.user.name || null, movementAt, date,
        comments || null, idempotencyKey]
    );
    const receiptId = Number(receiptResult.insertId);
    await connection.execute('UPDATE items SET quantity = ? WHERE id = ?', [balance, itemId]);
    await connection.execute(
      `INSERT INTO goods_receipt_items
        (goods_receipt_id, item_id, description, quantity, delivered_quantity,
         damaged_quantity, \`condition\`, comments, department_id, storage_location)
       VALUES (?, ?, ?, ?, ?, 0, 'Good', ?, ?, ?)`,
      [receiptId, itemId, comments || null, quantity, quantity, comments || null,
        item.departmentId, item.storageLocation]
    );
    const [movementResult] = await connection.execute(
      `INSERT INTO inventory_movements
        (item_id, sub_stock_id, user_id, movement_type, direction, quantity,
         reference_no, source, description, department_id, goods_receipt_id,
         idempotency_key, balance_after, movement_at)
       VALUES (?, ?, ?, 'Receipt', 'In', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [itemId, subStockId, req.user.id, quantity, reference, source,
        comments || null, item.departmentId, receiptId, idempotencyKey,
        balance, movementAt]
    );
    await writeAudit(connection, req.user.id, 'stock_in', 'inventory_movement', movementResult.insertId, {
      subStockId, itemId, quantity, reference, source, balance
    });
    const [keepers] = await connection.execute(
      `SELECT user_id AS userId FROM sub_stock_assignments
        WHERE sub_stock_id = ? AND assignment_role = 'storekeeper'`,
      [subStockId]
    );
    for (const keeper of keepers) {
      await createNotification(
        connection, keeper.userId, 'Stock received',
        `${quantity} ${item.name} received into the assigned Sub-Stock · ${reference}.`,
        `#/stockkeeper/Bin%20Card?item=${itemId}`, 'stock_in',
        { referenceType: 'inventory_movement', referenceId: movementResult.insertId, referenceLabel: reference }
      );
    }
    await connection.commit();
    return res.status(201).json({
      reference, balance, message: `Stock-in transaction ${reference} recorded for ${item.name}.`
    });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'This stock-in transaction was already submitted.' });
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }
});

router.post('/sub-stocks/:id/stock-out', async (req, res, next) => {
  const subStockId = parseId(req.params.id);
  const { input, error: validationError } = parseSubStockStockOutInput(req.body);
  if (validationError) return res.status(400).json({ message: validationError });
  if (!subStockId) return res.status(400).json({ message: 'Invalid Sub-Stock identifier.' });
  const { itemId, requestItemId, quantity, receivedBy, comments, idempotencyKey, date } = input;
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[line]] = await connection.execute(
      `SELECT sr.id AS requestId, sr.reference, sr.requester_id AS requesterId,
          sr.department_id AS requestDepartmentId, sr.requisition_id AS requisitionId,
          sr.purpose, sr.status AS requestStatus,
          sr.stockkeeper_decision AS stockkeeperDecision,
          r.status AS requisitionStatus, r.routing_destination AS routingDestination,
          sri.id AS requestItemId, sri.item_id AS itemId,
          COALESCE(sri.accepted_quantity, sri.quantity) AS authorizedQuantity,
          sri.issued_quantity AS issuedQuantity, i.name AS itemName, i.sku,
          i.unit, i.quantity AS availableQuantity, i.reorder_level AS minimumStock,
          i.department_id AS itemDepartmentId, i.sub_stock_id AS itemSubStockId,
          s.status AS subStockStatus
         FROM store_request_items sri
         JOIN store_requests sr ON sr.id = sri.store_request_id
         JOIN items i ON i.id = sri.item_id
         JOIN sub_stocks s ON s.id = i.sub_stock_id
         LEFT JOIN requisitions r ON r.id = sr.requisition_id
        WHERE sri.id = ? AND i.sub_stock_id = ? AND i.id = ?
        FOR UPDATE`,
      [requestItemId, subStockId, itemId]
    );
    if (!line) {
      await connection.rollback();
      return res.status(404).json({ message: 'The selected request item is not in this Sub-Stock.' });
    }
    const [[previous]] = await connection.execute(
      `SELECT item_id AS itemId, sub_stock_id AS subStockId, quantity,
          movement_type AS movementType, direction,
          store_request_id AS requestId, reference_no AS reference
         FROM inventory_movements WHERE idempotency_key = ? LIMIT 1 FOR UPDATE`,
      [idempotencyKey]
    );
    if (previous) {
      await connection.rollback();
      if (Number(previous.itemId) !== itemId || Number(previous.subStockId) !== subStockId
        || Number(previous.quantity) !== quantity || Number(previous.requestId) !== Number(line.requestId)
        || previous.direction !== 'Out' || previous.movementType !== 'Issue') {
        return res.status(409).json({ message: 'This idempotency key was already used for a different stock transaction.' });
      }
      return res.json({ reference: previous.reference, duplicate: true, message: 'This stock-out transaction was already recorded.' });
    }
    if (line.subStockStatus !== 'Active') {
      await connection.rollback();
      return res.status(409).json({ message: 'Stock can only be issued from an active Sub-Stock.' });
    }
    if (line.requestStatus !== 'Approved' || line.stockkeeperDecision !== 'Accepted'
      || (line.requisitionId && (!['Stock Keeper', 'Split'].includes(line.routingDestination)
        || line.requisitionStatus === 'Cancelled'))) {
      await connection.rollback();
      return res.status(409).json({ message: 'Stock can only be issued against an approved, accepted request.' });
    }
    const outstanding = Number(line.authorizedQuantity) - Number(line.issuedQuantity);
    if (quantity > outstanding) {
      await connection.rollback();
      return res.status(409).json({ message: `Issue quantity exceeds the accepted outstanding quantity (${outstanding}).` });
    }
    if (quantity > Number(line.availableQuantity)) {
      await connection.rollback();
      return res.status(409).json({ message: `Insufficient stock for ${line.itemName}. Available: ${line.availableQuantity}.` });
    }
    const balance = Number(line.availableQuantity) - quantity;
    const reference = stockTransactionReference('SMO');
    const movementAt = toUtcDateTime(date);
    await connection.execute('UPDATE items SET quantity = ? WHERE id = ?', [balance, line.itemId]);
    await connection.execute(
      'UPDATE store_request_items SET issued_quantity = issued_quantity + ? WHERE id = ?',
      [quantity, requestItemId]
    );
    if (line.requisitionId) {
      await connection.execute(
        `UPDATE requisition_routing_lines
            SET issued_quantity = issued_quantity + ?, status = 'Issued'
          WHERE requisition_id = ? AND item_id = ? AND destination = 'Stock Keeper'
            AND status <> 'Returned'
          ORDER BY id LIMIT 1`,
        [quantity, line.requisitionId, line.itemId]
      );
    }
    const [movementResult] = await connection.execute(
      `INSERT INTO inventory_movements
        (item_id, sub_stock_id, user_id, movement_type, direction, quantity,
         reference_no, source, description, requester_id, received_by, department_id,
         store_request_id, idempotency_key, balance_after, movement_at)
       VALUES (?, ?, ?, 'Issue', 'Out', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [line.itemId, subStockId, req.user.id, quantity, reference, line.reference,
        comments || line.purpose, line.requesterId, receivedBy,
        line.requestDepartmentId || line.itemDepartmentId, line.requestId,
        idempotencyKey, balance, movementAt]
    );
    const [[remaining]] = await connection.execute(
      `SELECT COUNT(*) AS remaining
         FROM store_request_items
        WHERE store_request_id = ?
          AND issued_quantity < COALESCE(accepted_quantity, quantity)`,
      [line.requestId]
    );
    const completed = Number(remaining.remaining) === 0;
    if (completed) {
      await connection.execute(
        "UPDATE store_requests SET status = 'Issued', issued_at = UTC_TIMESTAMP() WHERE id = ?",
        [line.requestId]
      );
    }
    let requisitionStatus = null;
    if (line.requisitionId) {
      const [[pendingPurchase]] = await connection.execute(
        `SELECT COUNT(*) AS total FROM requisition_routing_lines
          WHERE requisition_id = ? AND destination = 'Procurement'
            AND quantity > issued_quantity + returned_quantity`,
        [line.requisitionId]
      );
      requisitionStatus = completed
        ? (Number(pendingPurchase.total) > 0 ? REQUISITION_STATUS.FORWARDED : REQUISITION_STATUS.COMPLETED)
        : REQUISITION_STATUS.PARTIALLY_ISSUED;
      await connection.execute('UPDATE requisitions SET status = ? WHERE id = ?', [requisitionStatus, line.requisitionId]);
      await connection.execute(
        `INSERT INTO requisition_activity
          (requisition_id, user_id, action, details, previous_status, new_status)
         VALUES (?, ?, 'stock_issued', JSON_OBJECT('storeRequestId', ?, 'referenceNo', ?, 'total', ?, 'completed', ?, 'receivedBy', ?, 'comments', ?), ?, ?)`,
        [line.requisitionId, req.user.id, line.requestId, reference, quantity,
          completed ? 1 : 0, receivedBy, comments || null, line.requisitionStatus, requisitionStatus]
      );
    }
    await createNotification(
      connection, line.requesterId, 'Stock issued',
      `${quantity} ${line.unit || 'unit'} of ${line.itemName} issued from ${reference}.`,
      `#/portal/requester`, 'stock_out',
      { referenceType: 'store_request', referenceId: line.requestId, referenceLabel: line.reference }
    );
    if (balance === 0 || balance <= Number(line.minimumStock || 0)) {
      const [keepers] = await connection.execute(
        `SELECT user_id AS userId FROM sub_stock_assignments
          WHERE sub_stock_id = ? AND assignment_role = 'storekeeper'`,
        [subStockId]
      );
      for (const keeper of keepers) {
        await createNotification(
          connection, keeper.userId, balance === 0 ? 'Item is out of stock' : 'Low stock alert',
          `${line.itemName} has ${balance} remaining after ${reference}.`,
          `#/stockkeeper/Bin%20Card?item=${line.itemId}`, balance === 0 ? 'zero_stock' : 'low_stock',
          { referenceType: 'inventory_movement', referenceId: movementResult.insertId, referenceLabel: reference }
        );
      }
    }
    await writeAudit(connection, req.user.id, 'stock_out', 'store_request', line.requestId, {
      subStockId, itemId: Number(line.itemId), quantity, reference, balance,
      requestItemId, completed, receivedBy, comments
    });
    await connection.commit();
    return res.status(201).json({
      reference, balance, completed, requisitionStatus,
      message: completed ? 'Stock issued and request fulfilled.' : 'Partial stock issue recorded.'
    });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'This stock-out transaction was already submitted.' });
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }
});

router.post('/sub-stocks/:id/items', async (req, res, next) => {
  const subStockId = parseId(req.params.id);
  const sku = text(req.body.sku, 50).toUpperCase();
  const name = text(req.body.name, 180);
  const category = text(req.body.category, 100);
  const unit = text(req.body.unit || 'unit', 30);
  const reorderLevel = Number(req.body.reorderLevel ?? 10);
  const unitCost = Number(req.body.unitCost ?? 0);
  const storageLocation = text(req.body.storageLocation, 150) || null;
  if (!subStockId || !sku || !name || !category || !unit
    || !Number.isInteger(reorderLevel) || reorderLevel < 0
    || !Number.isFinite(unitCost) || unitCost < 0) {
    return res.status(400).json({
      message: 'Enter a Sub-Stock, SKU, item name, category, unit, non-negative reorder level, and valid unit cost.'
    });
  }
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[subStock]] = await connection.execute(
      `SELECT id, department_id AS departmentId, status
         FROM sub_stocks WHERE id = ? FOR UPDATE`,
      [subStockId]
    );
    if (!subStock) {
      await connection.rollback();
      return res.status(404).json({ message: 'Sub-Stock not found.' });
    }
    if (subStock.status !== 'Active') {
      await connection.rollback();
      return res.status(409).json({ message: 'Items can only be added to an active Sub-Stock.' });
    }
    const [result] = await connection.execute(
      `INSERT INTO items
        (department_id, sub_stock_id, storage_location, sku, name, category, unit, reorder_level, unit_cost)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [subStock.departmentId, subStockId, storageLocation, sku, name, category, unit, reorderLevel, unitCost]
    );
    await writeAudit(connection, req.user.id, 'created', 'inventory_item', result.insertId, {
      subStockId, sku, name, category, unit, reorderLevel, unitCost, storageLocation
    });
    await connection.commit();
    return res.status(201).json({ id: Number(result.insertId), message: 'Inventory item added to the Sub-Stock.' });
  } catch (error) {
    if (connection) await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'That SKU is already in use in this Sub-Stock.' });
    }
    return next(error);
  } finally {
    if (connection) connection.release();
  }
});

router.get('/sub-stocks/:id/movements', async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid Sub-Stock identifier.' });
  try {
    const [movements] = await pool.execute(
      `SELECT m.id, m.item_id AS itemId, m.movement_type AS type, m.direction, m.quantity,
          m.reference_no AS referenceNo, m.source, m.description,
          m.balance_after AS balance, m.movement_at AS movementAt,
          u.name AS responsibleUser, i.name AS itemName, i.sku,
          d.name AS subDepartment
         FROM inventory_movements m
         JOIN items i ON i.id = m.item_id
         JOIN sub_stocks s ON s.id = m.sub_stock_id
         LEFT JOIN users u ON u.id = m.user_id
         JOIN departments d ON d.id = s.department_id
        WHERE m.sub_stock_id = ?
        ORDER BY COALESCE(m.movement_at, m.created_at) DESC, m.id DESC
        LIMIT 500`,
      [id]
    );
    return res.json({ movements });
  } catch (error) {
    return next(error);
  }
});

router.post('/transfers', async (req, res, next) => {
  const sourceSubStockId = parseId(req.body.sourceSubStockId);
  const destinationSubStockId = parseId(req.body.destinationSubStockId);
  const sourceItemId = parseId(req.body.sourceItemId);
  const destinationItemId = parseId(req.body.destinationItemId);
  const quantity = Number(req.body.quantity);
  const comments = text(req.body.comments, 2000);
  if (!sourceSubStockId || !destinationSubStockId || !sourceItemId || !destinationItemId
    || sourceSubStockId === destinationSubStockId || !Number.isSafeInteger(quantity) || quantity < 1) {
    return res.status(400).json({ message: 'Choose different source and destination Sub-Stocks, their items, and a positive whole-number quantity.' });
  }
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const [[source]] = await connection.execute(
      `SELECT i.id, i.sku, i.name, i.quantity, i.department_id AS departmentId,
          i.sub_stock_id AS subStockId, s.status AS subStockStatus
         FROM items i JOIN sub_stocks s ON s.id = i.sub_stock_id
        WHERE i.id = ? FOR UPDATE`,
      [sourceItemId]
    );
    const [[destination]] = await connection.execute(
      `SELECT i.id, i.sku, i.name, i.quantity, i.department_id AS departmentId,
          i.sub_stock_id AS subStockId, s.status AS subStockStatus
         FROM items i JOIN sub_stocks s ON s.id = i.sub_stock_id
        WHERE i.id = ? FOR UPDATE`,
      [destinationItemId]
    );
    if (!source || !destination
      || Number(source.subStockId) !== sourceSubStockId
      || Number(destination.subStockId) !== destinationSubStockId) {
      await connection.rollback();
      return res.status(400).json({ message: 'The selected items do not belong to their selected Sub-Stocks.' });
    }
    if (source.subStockStatus !== 'Active' || destination.subStockStatus !== 'Active') {
      await connection.rollback();
      return res.status(409).json({ message: 'Transfers require both Sub-Stocks to be active.' });
    }
    if (source.sku !== destination.sku) {
      await connection.rollback();
      return res.status(400).json({ message: 'Transfers must move the same inventory SKU between Sub-Stocks.' });
    }
    if (Number(source.quantity) < quantity) {
      await connection.rollback();
      return res.status(409).json({ message: 'The source Sub-Stock does not have enough available quantity.' });
    }
    if (Number(destination.quantity) + quantity > 4294967295) {
      await connection.rollback();
      return res.status(400).json({ message: 'The destination balance exceeds the supported limit.' });
    }
    const reference = transactionReference();
    const sourceBalance = Number(source.quantity) - quantity;
    const destinationBalance = Number(destination.quantity) + quantity;
    await connection.execute(
      `INSERT INTO inventory_transfers
        (reference, source_sub_stock_id, destination_sub_stock_id,
         source_item_id, destination_item_id, quantity, comments, created_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [reference, sourceSubStockId, destinationSubStockId,
        sourceItemId, destinationItemId, quantity, comments || null, req.user.id]
    );
    await connection.execute('UPDATE items SET quantity = ? WHERE id = ?', [sourceBalance, sourceItemId]);
    await connection.execute('UPDATE items SET quantity = ? WHERE id = ?', [destinationBalance, destinationItemId]);
    await connection.execute(
      `INSERT INTO inventory_movements
        (item_id, sub_stock_id, user_id, movement_type, direction, quantity,
         reference_no, source, description, department_id, balance_after, movement_at)
       VALUES (?, ?, ?, 'Issue', 'Out', ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
      [sourceItemId, sourceSubStockId, req.user.id, quantity, `${reference}-OUT`,
        reference, comments || 'Authorized Sub-Stock transfer', source.departmentId, sourceBalance]
    );
    await connection.execute(
      `INSERT INTO inventory_movements
        (item_id, sub_stock_id, user_id, movement_type, direction, quantity,
         reference_no, source, description, department_id, balance_after, movement_at)
       VALUES (?, ?, ?, 'Receipt', 'In', ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
      [destinationItemId, destinationSubStockId, req.user.id, quantity, `${reference}-IN`,
        reference, comments || 'Authorized Sub-Stock transfer', destination.departmentId, destinationBalance]
    );
    await writeAudit(connection, req.user.id, 'stock_transfer', 'inventory_transfer', reference, {
      sourceSubStockId, destinationSubStockId, sourceItemId, destinationItemId,
      sku: source.sku, quantity, sourceBalance, destinationBalance, comments
    });
    await connection.commit();
    return res.status(201).json({
      reference, sourceBalance, destinationBalance,
      message: `Transfer ${reference} recorded in both Sub-Stocks.`
    });
  } catch (error) {
    if (connection) await connection.rollback();
    return next(error);
  } finally {
    if (connection) connection.release();
  }
});

export default router;
