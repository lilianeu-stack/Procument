import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import pool from '../config/db.js';
import { createNotification, writeAudit } from '../lib/events.js';
import { allowPermission, allowRoles, apiError } from '../middleware/auth.js';
import { dateFilterClause, parseDateFilter } from '../utils/dates.js';
import { REQUISITION_DISPLAY_SQL, requisitionDisplayReference } from '../utils/requisition-display.js';
import { departmentFamilyIds, hodDepartmentIds, placeholderList } from '../utils/department-family.js';
import {
  PROCUREMENT_READY_STATUSES, REQUISITION_STATUS, statusLabel
} from '../utils/requisition-status.js';
import { getSettings } from '../services/settings.js';
import { eligibleStockkeepers } from '../services/stockkeeper-scope.js';
import { loadSupervisorSubStockIds } from '../services/sub-stock-scope.js';
import { parseSupervisorStockRequest, supervisorStockRequestStatus } from '../services/supervisor-stock-request.js';
import { notifyStockManagers } from '../services/stock-request-notifications.js';
import { normalizeSignature } from '../utils/signature.js';

const router = Router();

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'image/png',
  'image/jpeg',
  'image/webp'
]);

const STATUS_ALIASES = {
  all: null,
  draft: REQUISITION_STATUS.DRAFT,
  submitted: REQUISITION_STATUS.SUBMITTED,
  pending: REQUISITION_STATUS.PENDING,
  information: REQUISITION_STATUS.INFORMATION,
  approved: REQUISITION_STATUS.APPROVED,
  rejected: REQUISITION_STATUS.REJECTED,
  forwarded: REQUISITION_STATUS.FORWARDED,
  review: REQUISITION_STATUS.UNDER_REVIEW,
  completed: REQUISITION_STATUS.COMPLETED,
  cancelled: REQUISITION_STATUS.CANCELLED
};

function parseId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function text(value, max = 500) {
  return String(value ?? '').trim().slice(0, max);
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function reference() {
  const settings = await getSettings();
  const prefix = settings.purchase_request_prefix || 'PR';
  return `${prefix}-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
}

function positiveInt(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

function normalizeStatuses(value) {
  const raw = text(value, 60);
  if (!raw) return [];
  const lower = raw.toLowerCase();
  if (lower === 'all') return [];
  if (['approved', 'approved group', 'approved forwarded', 'approved or forwarded'].includes(lower)) {
    return [
      REQUISITION_STATUS.HOD_APPROVED_PROCUREMENT, REQUISITION_STATUS.HOD_APPROVED_FINANCE,
      REQUISITION_STATUS.APPROVED, REQUISITION_STATUS.FORWARDED
    ];
  }
  if (lower === 'rejected') {
    return [REQUISITION_STATUS.HOD_REJECTED, REQUISITION_STATUS.REJECTED];
  }
  if (lower === 'pending supervisor review') {
    return [REQUISITION_STATUS.PENDING, 'Pending Supervisor Approval'];
  }
  if (STATUS_ALIASES[lower] !== undefined) return [STATUS_ALIASES[lower]];
  return [raw];
}

// Goods requests always carry items. A Service request (maintenance,
// consultancy, training…) can be described in its title and justification
// alone, so its item list may be empty.
function parseItems(value, { allowEmpty = false } = {}) {
  let items = value === undefined || value === null ? [] : value;
  if (typeof items === 'string') {
    try { items = JSON.parse(items); }
    catch { throw httpError(400, 'Request items are not valid JSON.'); }
  }
  if (!Array.isArray(items)) throw httpError(400, 'Add at least one item to the request.');
  if (!items.length && !allowEmpty) throw httpError(400, 'Add at least one item to the request.');
  if (items.length > 100) throw httpError(400, 'A request can contain at most 100 items.');
  const seenIds = new Set();
  return items.map((item) => {
    const quantity = Number(item.quantity);
    const itemName = text(item.itemName || item.name, 180);
    const id = item.id === undefined || item.id === null || item.id === ''
      ? null : Number(item.id);
    if (id !== null && (!Number.isInteger(id) || id < 1)) {
      throw httpError(400, 'An item has an invalid identifier.');
    }
    if (id !== null && seenIds.has(id)) {
      throw httpError(400, 'The same item cannot appear twice in a request.');
    }
    if (id !== null) seenIds.add(id);
    if (!itemName || !Number.isInteger(quantity) || quantity < 1) {
      throw httpError(400, 'Each item needs a name and a positive whole quantity.');
    }
    return {
      id,
      itemName,
      description: text(item.description, 1000),
      remarks: text(item.remarks, 2000),
      quantity,
      unit: text(item.unit, 30) || 'unit'
    };
  });
}

function parseAttachments(value) {
  if (!value) return [];
  let attachments = value;
  if (typeof attachments === 'string') {
    try { attachments = JSON.parse(attachments); }
    catch { throw httpError(400, 'Attachments are not valid JSON.'); }
  }
  if (!Array.isArray(attachments)) throw httpError(400, 'Attachments must be a list.');
  if (attachments.length > MAX_ATTACHMENTS) throw httpError(400, `A maximum of ${MAX_ATTACHMENTS} attachments is supported.`);
  return attachments.map((attachment) => {
    const fileName = text(attachment.fileName || attachment.name, 255);
    const mimeType = text(attachment.mimeType || attachment.type, 150) || 'application/octet-stream';
    const data = String(attachment.data || '').replace(/^data:[^;]+;base64,/, '');
    if (!fileName || !data) throw httpError(400, 'An attachment is missing its file name or contents.');
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      throw httpError(400, `Unsupported attachment type: ${mimeType}. Upload PDF, document, spreadsheet, CSV, text, or image files.`);
    }
    const buffer = Buffer.from(data, 'base64');
    if (!buffer.length || buffer.length > MAX_ATTACHMENT_BYTES) {
      throw httpError(400, 'Each attachment must be smaller than 5 MB.');
    }
    return { fileName, mimeType, buffer };
  });
}

async function transaction(handler, res, next) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const result = await handler(connection);
    await connection.commit();
    return res.status(result.status || 200).json(result.body);
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
}

async function assignedDepartment(req, res) {
  const departmentId = parseId(req.user.departmentId);
  if (!departmentId) {
    res.status(403).json({ message: 'Your account is not assigned to a Department.' });
    return null;
  }
  const [rows] = await pool.execute(
    `SELECT d.id, d.name, d.description,
      (SELECT COUNT(*) FROM users u WHERE u.department_id = d.id) AS userCount,
      (SELECT COUNT(*) FROM users u
       WHERE u.department_id = d.id AND u.active = TRUE) AS requesterCount
     FROM departments d WHERE d.id = ? LIMIT 1`,
    [departmentId]
  );
  if (!rows[0]) {
    res.status(403).json({ message: 'Your Department assignment is no longer valid.' });
    return null;
  }
  return {
    ...rows[0],
    userCount: Number(rows[0].userCount),
    requesterCount: Number(rows[0].requesterCount),
    // The Department itself, its parent Departments and its sub-departments:
    // a Supervisor placed in any of them acts for the whole family.
    familyIds: await departmentFamilyIds(pool, departmentId)
  };
}

function strictSupervisor(req, _res, next) {
  const roles = Array.isArray(req.user.roles) && req.user.roles.length ? req.user.roles : [req.user.role];
  if (!roles.some((role) => ['supervisor', 'approver', 'reviewer'].includes(role))) {
    return next(apiError(403, 'Only assigned Supervisors or Reviewers can view department stock.', 'FORBIDDEN'));
  }
  return next();
}

async function activeSupervisor(connection, departmentId) {
  const family = await departmentFamilyIds(connection, departmentId);
  if (!family.length) return null;
  const list = placeholderList(family);
  const [rows] = await connection.execute(
    `SELECT u.id, u.name, u.email FROM users u
      JOIN user_roles ur ON ur.user_id = u.id
      JOIN roles r ON r.id = ur.role_id
      WHERE r.slug = 'supervisor' AND u.active = TRUE AND u.department_id IN (${list})
      ORDER BY FIELD(u.department_id, ${list}), u.id LIMIT 1`,
    [...family, ...family]
  );
  return rows[0] || null;
}

// A request creator who is an active Supervisor in the same Department reviews
// their own request. This makes the merged Requester-to-Supervisor workflow work:
// the Supervisor creates the request, submits it, then forwards it.
async function supervisorAssignment(connection, departmentId, actor) {
  const actorId = parseId(actor?.id);
  const family = actorId ? await departmentFamilyIds(connection, departmentId) : [];
  if (actorId && family.length) {
    const [rows] = await connection.execute(
      `SELECT u.id, u.name, u.email FROM users u
        JOIN user_roles ur ON ur.user_id = u.id
        JOIN roles r ON r.id = ur.role_id
        WHERE r.slug = 'supervisor' AND u.active = TRUE AND u.id = ?
          AND u.department_id IN (${placeholderList(family)})
        LIMIT 1`,
      [actorId, ...family]
    );
    if (rows[0]) return rows[0];
  }
  return activeSupervisor(connection, departmentId);
}

// A Department can have more than one active HOD by explicit assignment. The
// most specific assignment (the HOD's own Department) wins, otherwise the
// longest-standing explicitly assigned HOD is used as the request owner.
async function activeHod(connection, departmentId) {
  // The HOD may sit in the Department itself, in a parent Department or in
  // one of its sub-departments. The closest match wins.
  const family = await departmentFamilyIds(connection, departmentId);
  if (!family.length) return null;
  const list = placeholderList(family);
  const [rows] = await connection.execute(
    `SELECT u.id, u.name, u.email
       FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles role ON role.id = ur.role_id
      WHERE role.slug = 'approver' AND u.active = TRUE
        AND (
          u.department_id IN (${list})
          OR EXISTS (
            SELECT 1 FROM hod_department_assignments hda
             WHERE hda.user_id = u.id AND hda.department_id IN (${list})
          )
        )
      ORDER BY LEAST(
          COALESCE(NULLIF(FIELD(u.department_id, ${list}), 0), 999),
          COALESCE((SELECT MIN(FIELD(hda.department_id, ${list}))
                      FROM hod_department_assignments hda
                     WHERE hda.user_id = u.id AND hda.department_id IN (${list})), 999)
        ), u.id
      LIMIT 1`,
    [...family, ...family, ...family, ...family, ...family]
  );
  return rows[0] || null;
}

async function hodDepartments(userId, primaryDepartmentId) {
  const ids = await hodDepartmentIds(pool, userId, primaryDepartmentId);
  if (!ids.length) return [];
  const [rows] = await pool.execute(
    `SELECT d.id, d.name, d.description
       FROM departments d
      WHERE d.id IN (${placeholderList(ids)})
      ORDER BY (d.id = ?) DESC, d.name`,
    [...ids, primaryDepartmentId || 0]
  );
  return rows;
}

async function notifyRoles(connection, roles, title, body, link) {
  if (!roles.length) return;
  const placeholders = roles.map(() => '?').join(',');
  const [users] = await connection.execute(
    `SELECT DISTINCT u.id FROM users u
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id
      WHERE u.active = TRUE AND r.slug IN (${placeholders})`,
    roles
  );
  for (const user of users) await createNotification(connection, user.id, title, body, link);
}

async function recordActivity(connection, requisitionId, userId, action, details = {}, status = {}) {
  await connection.execute(
    `INSERT INTO requisition_activity
       (requisition_id, user_id, action, details, previous_status, new_status)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      requisitionId, userId || null, action, JSON.stringify(details),
      status.previousStatus || null, status.newStatus || null
    ]
  );
  await writeAudit(connection, userId, action, 'requisition', requisitionId, details, status);
}

function requisitionQuery(where = '') {
  return `
    SELECT r.id, r.reference, r.title, r.location, r.justification, r.budget_code AS budgetCode,
      r.required_by AS requiredBy, r.priority, r.status, r.status AS statusLabel,
      r.submitted_at AS submittedAt, r.created_at AS createdAt, r.forwarded_at AS forwardedAt,
      r.forwarded_by_supervisor AS forwardedBySupervisor, fwd.name AS forwardedByName,
      r.requested_destination AS requestedDestination,
      r.request_type AS requestType,
      r.routing_destination AS routingDestination, r.routing_comments AS routingComments,
      r.routed_by_supervisor AS routedBySupervisor, r.routed_at AS routedAt,
      router.name AS routedByName,
      fwd_d.name AS supervisorDepartment,
      r.forwarded_to_hod_by AS forwardedToHodBy, hodfwd.name AS forwardedToHodByName,
      r.forwarded_to_hod_at AS forwardedToHodAt,
      r.hod_id AS hodId, hod.name AS hodName,
      r.hod_decision AS hodDecision, r.hod_decision_at AS hodDecisionAt,
      r.hod_comments AS hodComments, r.hod_rejection_reason AS hodRejectionReason,
      r.hod_destination AS hodDestination,
      r.finance_forwarded_by AS financeForwardedBy, finfwd.name AS financeForwardedByName,
      r.finance_forwarded_at AS financeForwardedAt,
      r.finance_review_status AS financeReviewStatus,
      r.finance_reviewed_by AS financeReviewedBy, finrev.name AS financeReviewedByName,
      r.finance_reviewed_at AS financeReviewedAt, r.finance_notes AS financeNotes,
      r.department_id AS departmentId, d.name AS department,
      r.requester_id AS requesterId, u.name AS requester, u.email AS requesterEmail,
      u.phone AS requesterPhone,
      r.revision AS revision, r.last_edited_at AS lastEditedAt,
      r.last_edited_by AS lastEditedBy, editor.name AS lastEditedByName,
      r.edit_locked_at AS editLockedAt,
      r.supervisor_id AS supervisorId, su.name AS supervisorName,
      r.supervisor_decision AS supervisorDecision,
      r.supervisor_decision_at AS supervisorDecisionAt,
      r.supervisor_signature AS supervisorSignature,
      r.supervisor_notes AS supervisorNotes,
      r.information_response AS informationResponse,
      (SELECT COUNT(*) FROM requisitions rr
        WHERE rr.requester_id = r.requester_id
          AND rr.department_id <=> r.department_id
          AND rr.id <= r.id) AS departmentSequence,
      COUNT(DISTINCT ra.id) AS attachmentCount,
      GROUP_CONCAT(CONCAT(ri.item_name, ' × ', ri.quantity, ' ', ri.unit) ORDER BY ri.id SEPARATOR ', ') AS itemsSummary
    FROM requisitions r
    JOIN users u ON u.id = r.requester_id
    LEFT JOIN departments d ON d.id = r.department_id
    LEFT JOIN users su ON su.id = r.supervisor_id
    LEFT JOIN users fwd ON fwd.id = r.forwarded_by_supervisor
    LEFT JOIN users router ON router.id = r.routed_by_supervisor
    LEFT JOIN users hodfwd ON hodfwd.id = r.forwarded_to_hod_by
    LEFT JOIN users hod ON hod.id = r.hod_id
    LEFT JOIN users finfwd ON finfwd.id = r.finance_forwarded_by
    LEFT JOIN users finrev ON finrev.id = r.finance_reviewed_by
    LEFT JOIN users editor ON editor.id = r.last_edited_by
    LEFT JOIN departments fwd_d ON fwd_d.id = fwd.department_id
    LEFT JOIN requisition_items ri ON ri.requisition_id = r.id
    LEFT JOIN requisition_attachments ra ON ra.requisition_id = r.id
    ${where}
    GROUP BY r.id`;
}

function mapRequisition(row) {
  const displayReference = requisitionDisplayReference(row);
  return {
    ...row,
    displayReference,
    title: row.title || `${displayReference} procurement request`,
    statusLabel: statusLabel(row.status),
    attachmentCount: Number(row.attachmentCount) || 0,
    departmentId: row.departmentId ?? null,
    requesterId: Number(row.requesterId),
    revision: Number(row.revision) || 0,
    lastEditedBy: row.lastEditedBy == null ? null : Number(row.lastEditedBy),
    editLockedAt: row.editLockedAt || null,
    supervisorId: row.supervisorId ?? null,
    forwardedBySupervisor: row.forwardedBySupervisor == null ? null : Number(row.forwardedBySupervisor),
    routedBySupervisor: row.routedBySupervisor == null ? null : Number(row.routedBySupervisor),
    forwardedToHodBy: row.forwardedToHodBy == null ? null : Number(row.forwardedToHodBy),
    hodId: row.hodId == null ? null : Number(row.hodId),
    financeForwardedBy: row.financeForwardedBy == null ? null : Number(row.financeForwardedBy),
    financeReviewedBy: row.financeReviewedBy == null ? null : Number(row.financeReviewedBy)
  };
}

function requesterVisibleRequisition(requisition) {
  const {
    financeNotes,
    financeReviewedBy,
    financeReviewedByName,
    financeForwardedBy,
    financeForwardedByName,
    supervisorSignature,
    ...visible
  } = requisition;
  return visible;
}

async function loadRequisition(connection, id, req, accessRole = null) {
  let where = 'WHERE r.id = ?';
  const params = [id];
  const roles = accessRole ? new Set([accessRole]) : new Set(
    Array.isArray(req.user.roles) && req.user.roles.length ? req.user.roles : [req.user.role]
  );
  if (!roles.has('admin')) {
    const scopes = [];
    if (roles.has('requestor')) {
      // Refers to the caller's own requests. Supervisors now create requests
      // themselves, so the requester-owned scope also covers Supervisor users.
      scopes.push('r.requester_id = ?');
      params.push(req.user.id);
    }
    if (roles.has('supervisor')) {
      // Department-wide review access plus the Supervisor's own requests.
      const supervisorIds = await departmentFamilyIds(pool, parseId(req.user.departmentId));
      scopes.push(`(r.department_id IN (${placeholderList(supervisorIds.length ? supervisorIds : [0])}) OR r.requester_id = ?)`);
      params.push(...(supervisorIds.length ? supervisorIds : [0]), req.user.id);
    }
    if (roles.has('approver')) {
      const hodIds = await hodDepartmentIds(pool, req.user.id, parseId(req.user.departmentId));
      scopes.push(hodIds.length ? `r.department_id IN (${placeholderList(hodIds)})` : 'FALSE');
      params.push(...hodIds);
    }
    if (roles.has('finance')) {
      scopes.push("(r.finance_forwarded_at IS NOT NULL)");
    }
    if (scopes.length) {
      where += ` AND (${scopes.join(' OR ')})`;
    } else {
      where += ' AND 1 = 0';
    }
  }
  const [rows] = await connection.execute(requisitionQuery(where), params);
  if (!rows[0]) throw httpError(404, 'Request not found or you do not have access to it.');
  const row = rows[0];
  // Stable 1-based position of this request among the Requester's requests in
  // the same Department. Used for the HHR/<department>/<MM>/<YY>/<sequence>
  // display reference without changing the stored reference or any workflow lookups.
  const [sequenceRows] = await connection.execute(
    `SELECT COUNT(*) AS departmentSequence
       FROM requisitions
      WHERE requester_id = ? AND department_id = ? AND id <= ?`,
    [row.requesterId, row.departmentId ?? null, id]
  );
  return mapRequisition({
    ...row,
    departmentSequence: Number(sequenceRows[0]?.departmentSequence) || 1
  });
}

function requesterVisibleActivity(entry) {
  const source = typeof entry.details === 'string' ? JSON.parse(entry.details) : (entry.details || {});
  const details = {};
  if (['information_requested', 'hod_rejected', 'returned_by_hod'].includes(entry.action)
    && source.reason) {
    details.reason = source.reason;
  }
  if (['forwarded_to_hod', 'routed_to_stockkeeper'].includes(entry.action)) {
    if (['Head of Department', 'Stock Keeper'].includes(source.destination)) {
      details.destination = source.destination;
    }
    if (source.comments) details.comments = source.comments;
  }
  if (entry.action === 'hod_approved' && ['Procurement', 'Finance'].includes(source.destination)) {
    details.destination = source.destination;
  }
  if (entry.action === 'requisition_edited') {
    details.fields = source.fields || [];
    details.changedFields = source.changedFields || [];
    details.revision = source.revision;
    details.previousRevision = source.previousRevision;
    details.editedBy = source.editedBy || entry.actor || null;
    details.editedAt = source.editedAt || entry.createdAt || null;
    details.itemChanges = source.itemChanges || null;
  }
  return { ...entry, details };
}

async function loadRequisitionParts(connection, id, accessRole = null) {
  const [items] = await connection.execute(
    `SELECT id, item_name AS itemName, description, remarks, quantity, unit
     FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
    [id]
  );
  const [attachments] = await connection.execute(
    `SELECT id, file_name AS fileName, mime_type AS mimeType, file_size AS fileSize, created_at AS createdAt
     FROM requisition_attachments WHERE requisition_id = ? ORDER BY id`,
    [id]
  );
  const [activity] = await connection.execute(
    `SELECT id, action, details,
      previous_status AS previousStatus, new_status AS newStatus,
      created_at AS createdAt,
      (SELECT name FROM users WHERE users.id = requisition_activity.user_id) AS actor
     FROM requisition_activity WHERE requisition_id = ? ORDER BY created_at DESC, id DESC`,
    [id]
  );
  const parsedActivity = activity.map((entry) => ({
    ...entry,
    details: typeof entry.details === 'string' ? JSON.parse(entry.details) : (entry.details || {})
  }));
  return {
    items: items.map((item) => ({ ...item, quantity: Number(item.quantity) })),
    attachments,
    activity: accessRole === 'requestor'
      ? parsedActivity
        .filter((entry) => !entry.action.startsWith('stock_'))
        .map(requesterVisibleActivity)
      : parsedActivity
  };
}

const ROUTING_UNIT_ALIASES = new Map([
  ['unit', 'unit'], ['units', 'unit'], ['piece', 'unit'], ['pieces', 'unit'],
  ['pcs', 'unit'], ['pc', 'unit'], ['item', 'unit'], ['items', 'unit'],
  ['set', 'set'], ['sets', 'set'], ['ream', 'ream'], ['reams', 'ream'],
  ['box', 'box'], ['boxes', 'box'], ['pack', 'pack'], ['packs', 'pack'],
  ['roll', 'roll'], ['rolls', 'roll'], ['pair', 'pair'], ['pairs', 'pair'],
  ['litre', 'l'], ['litres', 'l'], ['liter', 'l'], ['liters', 'l'], ['l', 'l'],
  ['kg', 'kg'], ['kgs', 'kg'], ['kilogram', 'kg'], ['kilograms', 'kg'],
  ['metre', 'm'], ['meter', 'm'], ['metres', 'm'], ['meters', 'm'], ['m', 'm'],
  ['bottle', 'bottle'], ['bottles', 'bottle']
]);

function normalizeRoutingUnit(value) {
  const unit = String(value || '').trim().toLowerCase().replace(/\.$/, '');
  return ROUTING_UNIT_ALIASES.get(unit) || unit;
}

function routingUnitsMatch(requestedUnit, stockedUnit) {
  if (!requestedUnit || !stockedUnit) return true;
  return normalizeRoutingUnit(requestedUnit) === normalizeRoutingUnit(stockedUnit);
}

async function loadRoutingStock(connection, requisitionId, departmentId) {
  const [[storesDepartment]] = await connection.execute(
    "SELECT id FROM departments WHERE LOWER(name) = 'stores' LIMIT 1"
  );
  const storesDepartmentId = storesDepartment?.id == null ? null : Number(storesDepartment.id);
  const [rows] = await connection.execute(
    `SELECT ri.id AS requisitionItemId, ri.item_name AS itemName, ri.quantity, ri.unit,
        matched.id AS itemId, matched.sku AS itemSku, matched.unit AS itemUnit,
        COALESCE(matched.quantity, 0) AS availableQuantity
       FROM requisition_items ri
       JOIN requisitions r ON r.id = ri.requisition_id
       LEFT JOIN items matched ON matched.id = (
         SELECT candidate.id
           FROM items candidate
          WHERE (
              LOWER(TRIM(candidate.name)) = LOWER(TRIM(ri.item_name))
              OR LOWER(TRIM(ri.item_name)) = CONCAT(LOWER(TRIM(candidate.name)), ' ', LOWER(TRIM(candidate.sku)))
            )
            AND (candidate.department_id = ? OR candidate.department_id = ? OR candidate.department_id IS NULL)
          ORDER BY (LOWER(TRIM(candidate.name)) = LOWER(TRIM(ri.item_name))) DESC,
                   (candidate.department_id = ?) DESC,
                   (candidate.department_id = ?) DESC, candidate.id
          LIMIT 1
       )
      WHERE ri.requisition_id = ?
      ORDER BY ri.id`,
    [departmentId, storesDepartmentId, departmentId, storesDepartmentId, requisitionId]
  );
  return rows.map((row) => {
    const availableQuantity = Number(row.availableQuantity) || 0;
    const quantity = Number(row.quantity) || 0;
    const matched = row.itemId != null;
    const unitMismatch = matched && !routingUnitsMatch(row.unit, row.itemUnit);
    return {
      ...row,
      itemId: row.itemId == null ? null : Number(row.itemId),
      quantity,
      availableQuantity,
      matched,
      unitMismatch,
      status: !matched ? 'Unmatched'
        : unitMismatch ? 'Unit mismatch'
          : availableQuantity === 0 ? 'Unavailable'
            : availableQuantity < quantity ? 'Insufficient' : 'Available'
    };
  });
}

function routingStockSummary(lines) {
  return lines.map((line) => {
    const unit = line.unit || line.itemUnit || 'unit';
    const status = line.status === 'Available' ? 'sufficient'
      : line.status === 'Unavailable' ? 'out of stock'
        : line.status === 'Insufficient' ? 'insufficient'
          : line.status === 'Unit mismatch' ? 'unit mismatch' : 'no inventory match';
    return `${line.itemName}: requested ${line.quantity} ${unit}, available ${line.availableQuantity} ${unit} (${status})`;
  }).join('; ');
}

function routingLineProblem(line) {
  const unit = line.unit || line.itemUnit || 'unit';
  if (line.itemId == null) {
    return `${line.itemName} is not matched to an inventory item, so its availability cannot be verified.`;
  }
  if (line.unitMismatch) {
    return `${line.itemName} is requested in ${line.unit || 'unit'}, but inventory records it in ${line.itemUnit || 'another unit'}.`;
  }
  const shortage = Math.max(0, line.quantity - line.availableQuantity);
  return `${line.itemName} requires ${line.quantity} ${unit}, but only ${line.availableQuantity} ${unit} are available (${line.availableQuantity} available, ${line.quantity} requested; shortage ${shortage} ${unit}).`;
}

// Forwarding is deliberately independent of stock availability. The Supervisor
// forwards the complete request, and the Stock Keeper physically verifies the
// shelf before responding. A live snapshot is still recorded on the routing
// history for context, but an unavailable, insufficient, unmatched, or
// unit-mismatched line never blocks the forward.
async function snapshotRoutingStock(connection, requisitionId, departmentId) {
  const requestItems = await loadRoutingStock(connection, requisitionId, departmentId);
  if (!requestItems.length) throw httpError(409, 'This request has no items to route.');
  return requestItems;
}

async function loadRoutingHistory(connection, requisitionId, routingDestination, routingComments, routedBySupervisor, routedAt) {
  const [lines] = await connection.execute(
    `SELECT id, requisition_item_id AS requisitionItemId, item_id AS itemId,
        destination, quantity, available_quantity AS availableQuantity,
        issued_quantity AS issuedQuantity, returned_quantity AS returnedQuantity, status
       FROM requisition_routing_lines
      WHERE requisition_id = ?
      ORDER BY id`,
    [requisitionId]
  );
  const [returns] = await connection.execute(
    `SELECT id, store_request_id AS storeRequestId, requisition_item_id AS requisitionItemId,
        item_id AS itemId, available_quantity AS availableQuantity,
        unavailable_quantity AS unavailableQuantity, reason, reported_by AS reportedBy,
        status, forwarded_by AS forwardedBy, forwarded_at AS forwardedAt, created_at AS createdAt
       FROM requisition_routing_returns
      WHERE requisition_id = ?
      ORDER BY id`,
    [requisitionId]
  );
  return {
    destination: routingDestination || null,
    comments: routingComments || null,
    routedBySupervisor: routedBySupervisor == null ? null : Number(routedBySupervisor),
    routedAt: routedAt || null,
    lines: lines.map((line) => ({
      ...line,
      id: Number(line.id),
      requisitionItemId: Number(line.requisitionItemId),
      itemId: line.itemId == null ? null : Number(line.itemId),
      quantity: Number(line.quantity),
      availableQuantity: Number(line.availableQuantity),
      issuedQuantity: Number(line.issuedQuantity),
      returnedQuantity: Number(line.returnedQuantity)
    })),
    returns: returns.map((item) => ({
      ...item,
      id: Number(item.id),
      storeRequestId: Number(item.storeRequestId),
      requisitionItemId: Number(item.requisitionItemId),
      itemId: item.itemId == null ? null : Number(item.itemId),
      availableQuantity: Number(item.availableQuantity),
      unavailableQuantity: Number(item.unavailableQuantity),
      reportedBy: item.reportedBy == null ? null : Number(item.reportedBy),
      forwardedBy: item.forwardedBy == null ? null : Number(item.forwardedBy)
    }))
  };
}

// Immutable verification responses captured by the Stock Keeper. The Supervisor
// detail endpoint reads these rows directly from persistent storage rather than
// reconstructing them from the audit trail.
async function loadStockVerifications(connection, requisitionId) {
  const [verifications] = await connection.execute(
    `SELECT v.id, v.store_request_id AS storeRequestId, v.round, v.outcome,
        v.comments, v.verified_by AS verifiedBy, v.verified_at AS verifiedAt,
        v.supervisor_response AS supervisorResponse,
        v.supervisor_responded_by AS supervisorRespondedBy,
        v.supervisor_responded_at AS supervisorRespondedAt,
        verifier.name AS verifiedByName,
        responder.name AS supervisorRespondedByName
       FROM stock_verifications v
       LEFT JOIN users verifier ON verifier.id = v.verified_by
       LEFT JOIN users responder ON responder.id = v.supervisor_responded_by
      WHERE v.requisition_id = ?
      ORDER BY v.round DESC, v.id DESC`,
    [requisitionId]
  );
  if (!verifications.length) return [];
  const ids = verifications.map((row) => Number(row.id));
  const [items] = await connection.execute(
    `SELECT id, verification_id AS verificationId, store_request_item_id AS storeRequestItemId,
        requisition_item_id AS requisitionItemId, item_id AS itemId, item_name AS itemName,
        requested_quantity AS requestedQuantity, available_quantity AS availableQuantity,
        supplied_quantity AS suppliedQuantity, unavailable_quantity AS unavailableQuantity,
        unit, stock_location AS stockLocation, status, comments
       FROM stock_verification_items
      WHERE verification_id IN (${ids.map(() => '?').join(',')})
      ORDER BY id`,
    ids
  );
  return verifications.map((verification) => ({
    ...verification,
    id: Number(verification.id),
    storeRequestId: Number(verification.storeRequestId),
    round: Number(verification.round),
    items: items
      .filter((item) => Number(item.verificationId) === Number(verification.id))
      .map((item) => ({
        ...item,
        id: Number(item.id),
        verificationId: Number(item.verificationId),
        storeRequestItemId: Number(item.storeRequestItemId),
        requisitionItemId: item.requisitionItemId == null ? null : Number(item.requisitionItemId),
        itemId: item.itemId == null ? null : Number(item.itemId),
        requestedQuantity: Number(item.requestedQuantity),
        availableQuantity: Number(item.availableQuantity),
        suppliedQuantity: Number(item.suppliedQuantity),
        unavailableQuantity: Number(item.unavailableQuantity)
      }))
  }));
}

async function saveAttachments(connection, table, ownerId, uploaderId, attachments) {
  for (const attachment of attachments) {
    if (table === 'requisition_attachments') {
      await connection.execute(
        `INSERT INTO requisition_attachments
          (requisition_id, uploader_id, file_name, mime_type, file_size, file_data)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [ownerId, uploaderId || null, attachment.fileName, attachment.mimeType, attachment.buffer.length, attachment.buffer]
      );
    } else {
      await connection.execute(
        `INSERT INTO message_attachments (message_id, file_name, mime_type, file_size, file_data)
         VALUES (?, ?, ?, ?, ?)`,
        [ownerId, attachment.fileName, attachment.mimeType, attachment.buffer.length, attachment.buffer]
      );
    }
  }
}

async function submitRequisition(connection, requisition, req, response = '', attachments = [], destination = '') {
  const resubmittable = [REQUISITION_STATUS.DRAFT, REQUISITION_STATUS.INFORMATION, REQUISITION_STATUS.RETURNED_BY_HOD];
  if (!resubmittable.includes(requisition.status)) {
    throw httpError(409, 'Only a draft, a request needing information, or a request returned by the HOD can be submitted.');
  }
  if ([REQUISITION_STATUS.INFORMATION, REQUISITION_STATUS.RETURNED_BY_HOD].includes(requisition.status) && !response) {
    throw httpError(400, 'Describe how you addressed the requested information before resubmitting.');
  }
  const departmentId = parseId(requisition.departmentId);
  if (!departmentId) throw httpError(403, 'This request has no assigned Department.');
  // Prefer the creator when they are themselves an active Supervisor. The
  // Requester role was merged into Supervisor, so a Supervisor creates a request
  // and then forwards it from their own review queue.
  const supervisor = await supervisorAssignment(connection, departmentId, req.user);
  if (!supervisor) {
    throw httpError(409, 'Your Department has no active Supervisor. Contact an Administrator before submitting this request.');
  }
  const [items] = await connection.execute('SELECT id FROM requisition_items WHERE requisition_id = ? LIMIT 1', [requisition.id]);
  // Service requests may be submitted without an item list.
  if (!items.length && normalizeRequestType(requisition.requestType) !== 'SERVICE') {
    throw httpError(400, 'Add at least one item before submitting.');
  }
  if (!text(requisition.title) || !text(requisition.location) || !text(requisition.justification)) {
    throw httpError(400, 'Complete the title, location, and description or purpose before submitting.');
  }

  // A Reviewer (Supervisor) creating a request now chooses its destination on
  // the creation form. The selection is required for the first submission and
  // is applied immediately so the request reaches only the chosen recipient.
  const selfReviewed = Number(supervisor.id) === Number(req.user.id);
  const requestedDestination = normalizeRouteDestination(destination)
    || normalizeRouteDestination(requisition.requestedDestination);
  if (selfReviewed && requisition.status === REQUISITION_STATUS.DRAFT && !requestedDestination) {
    throw httpError(400, 'Choose Stock Keeper or Head of Department as the request destination.');
  }
  const storedDestination = normalizeRouteDestination(requisition.routingDestination);
  const routeDestination = requestedDestination
    || (selfReviewed ? storedDestination : null);
  const requestType = normalizeRequestType(requisition.requestType);
  if (!requestType) {
    throw httpError(400, 'Select Goods or Service as the request type before submitting.');
  }
  if (requestType === 'SERVICE' && routeDestination === 'Stock Keeper') {
    throw httpError(400, 'Service requests must be sent to the Head of Department for approval.');
  }

  await connection.execute(
    `UPDATE requisitions
       SET status = ?, submitted_at = NOW(), supervisor_id = ?, supervisor_decision = NULL,
         supervisor_decision_at = NULL, supervisor_signature = NULL, forwarded_at = NULL, forwarded_by_supervisor = NULL,
         forwarded_to_hod_by = NULL, forwarded_to_hod_at = NULL, hod_id = NULL, hod_decision = NULL,
         hod_decision_at = NULL, hod_comments = NULL, hod_rejection_reason = NULL, hod_destination = NULL,
         finance_forwarded_by = NULL, finance_forwarded_at = NULL, finance_review_status = NULL,
         finance_reviewed_by = NULL, finance_reviewed_at = NULL, finance_notes = NULL,
         information_response = CASE WHEN ? = '' THEN information_response ELSE ? END
     WHERE id = ?`,
    [REQUISITION_STATUS.PENDING, supervisor.id, response, response, requisition.id]
  );
  await saveAttachments(connection, 'requisition_attachments', requisition.id, req.user.id, attachments);
  await recordActivity(connection, requisition.id, req.user.id,
    requisition.status === REQUISITION_STATUS.INFORMATION ? 'resubmitted'
      : requisition.status === REQUISITION_STATUS.RETURNED_BY_HOD ? 'resubmitted_after_hod_return' : 'submitted',
    {
      supervisorId: supervisor.id, supervisorName: supervisor.name, response: response || null,
      destination: routeDestination || null, requestType
    },
    { previousStatus: requisition.status, newStatus: REQUISITION_STATUS.PENDING });

  if (selfReviewed && routeDestination) {
    const routed = await loadRouteRequisition(connection, requisition.id);
    return routeRequisition(connection, routed, req, routeDestination, '');
  }

  const link = `#/supervisor/Approvals?request=${requisition.id}`;
  await createNotification(connection, supervisor.id, 'New request awaiting review',
    `${requisition.displayReference || requisitionDisplayReference(requisition)} was submitted by ${req.user.name} and routed to you for review.`, link);
  await createNotification(connection, req.user.id, 'Request submitted',
    `${requisition.displayReference || requisitionDisplayReference(requisition)} was submitted to ${supervisor.name} for review.`,
    `#/supervisor/My%20Procurement%20Requests?request=${requisition.id}`);
  return {
    id: requisition.id,
    reference: requisition.reference,
    status: REQUISITION_STATUS.PENDING,
    statusLabel: statusLabel(REQUISITION_STATUS.PENDING),
    message: `Request routed to ${supervisor.name}.`
  };
}

const ROUTE_DESTINATIONS = ['Stock Keeper', 'Head of Department'];
const REQUEST_TYPES = ['GOODS', 'SERVICE'];

// A Supervisor/requester may correct a request until the HOD decides on it.
// The explicit edit_locked_at marker is authoritative after approval; the
// status list covers older records and every downstream workflow state.
const EDITABLE_REQUEST_STATUSES = [
  REQUISITION_STATUS.DRAFT,
  REQUISITION_STATUS.SUBMITTED,
  REQUISITION_STATUS.PENDING,
  'Pending Supervisor Approval',
  REQUISITION_STATUS.INFORMATION,
  REQUISITION_STATUS.FORWARDED_TO_HOD,
  REQUISITION_STATUS.PENDING_HOD_REVIEW,
  REQUISITION_STATUS.RETURNED_BY_HOD
];

function requisitionIsEditable(row) {
  return Boolean(row)
    && !row.editLockedAt
    && EDITABLE_REQUEST_STATUSES.includes(row.status);
}

function normalizeRouteDestination(value) {
  const destination = text(value, 30);
  return ROUTE_DESTINATIONS.includes(destination) ? destination : null;
}

function normalizeRequestType(value) {
  const type = text(value, 20).toUpperCase();
  return REQUEST_TYPES.includes(type) ? type : null;
}

function destinationForRequestType(type) {
  if (type === 'GOODS') return 'Procurement';
  if (type === 'SERVICE') return 'Finance';
  return null;
}

// Loads the request fields needed by the routing workflow. Submission uses this
// after saving the request so an in-form destination choice follows exactly the
// same delivery path as routing from the review queue.
async function loadRouteRequisition(connection, id) {
  const [rows] = await connection.execute(
    `SELECT r.id, r.reference, r.status, r.department_id AS departmentId,
        r.requester_id AS requesterId, r.supervisor_id AS supervisorId,
        r.supervisor_decision AS supervisorDecision,
        r.request_type AS requestType,
        r.routing_destination AS routingDestination, r.routed_by_supervisor AS routedBySupervisor,
        r.routed_at AS routedAt, r.forwarded_by_supervisor AS forwardedBySupervisor,
        r.forwarded_at AS forwardedAt, r.title, r.justification, r.required_by AS requiredBy,
        r.submitted_at AS submittedAt, u.name AS requesterName, d.name AS departmentName,
        ${REQUISITION_DISPLAY_SQL}
       FROM requisitions r
       JOIN users u ON u.id = r.requester_id
       LEFT JOIN departments d ON d.id = r.department_id
      WHERE r.id = ?`,
    [id]
  );
  const requisition = rows[0];
  if (!requisition) throw httpError(404, 'Request not found.');
  requisition.displayReference = requisitionDisplayReference(requisition);
  return requisition;
}

// Delivers a request to exactly one recipient. Both the review-queue routing
// endpoint and the creation form call this helper so the behaviour, history and
// notifications can never diverge.
async function routeRequisition(connection, requisition, req, destination, comments = '') {
  const departmentId = Number(requisition.departmentId);

  if (destination === 'Head of Department') {
    const hod = await activeHod(connection, departmentId);
    if (!hod) throw httpError(409, 'No active Head of Department is assigned to this Department.');
    const stockVerification = await loadRoutingStock(connection, requisition.id, departmentId);
    const stockSummary = routingStockSummary(stockVerification);
    const stockShortages = stockVerification
      .filter((line) => line.status !== 'Available')
      .map(routingLineProblem);
    await connection.execute(
      `UPDATE requisitions
          SET status = ?, supervisor_id = ?, supervisor_decision = NULL,
              supervisor_decision_at = NULL, supervisor_signature = NULL,
              supervisor_notes = ?, routing_destination = 'Head of Department',
              routing_comments = ?, routed_by_supervisor = ?, routed_at = NOW(),
              forwarded_to_hod_by = ?, forwarded_to_hod_at = NOW(), hod_id = ?
        WHERE id = ?`,
      [REQUISITION_STATUS.PENDING_HOD_REVIEW, req.user.id, comments || null, comments || null,
        req.user.id, req.user.id, hod.id, requisition.id]
    );
    await recordActivity(connection, requisition.id, req.user.id, 'forwarded_to_hod', {
      destination, reference: requisition.reference, supervisorId: req.user.id,
      supervisorName: req.user.name, department: requisition.departmentName,
      requestType: normalizeRequestType(requisition.requestType),
      hodId: hod.id, hodName: hod.name, comments: comments || null,
      stockVerification: stockVerification.map((line) => ({
        requisitionItemId: line.requisitionItemId,
        itemId: line.itemId,
        itemName: line.itemName,
        quantity: line.quantity,
        unit: line.unit || line.itemUnit || 'unit',
        availableQuantity: line.availableQuantity,
        status: line.status
      })),
      stockSummary,
      stockShortages
    }, { previousStatus: requisition.status, newStatus: REQUISITION_STATUS.PENDING_HOD_REVIEW });
    await createNotification(connection, hod.id, 'Request from Supervisor',
      `${requisition.displayReference} from ${requisition.departmentName} was forwarded by ${req.user.name} for your review.`
        + (stockSummary ? ` Stock check — ${stockSummary}.` : ''),
      `#/hod/Requests%20from%20Supervisors?request=${requisition.id}`);
    await createNotification(connection, requisition.requesterId, 'Request forwarded to Head of Department',
      `${requisition.displayReference} was forwarded to the Head of Department by ${req.user.name}.`,
      `#/supervisor/My%20Procurement%20Requests?request=${requisition.id}`);
    return {
      id: requisition.id, reference: requisition.reference, destination,
      status: REQUISITION_STATUS.PENDING_HOD_REVIEW,
      statusLabel: statusLabel(REQUISITION_STATUS.PENDING_HOD_REVIEW),
      routedBySupervisor: req.user.id, routedAt: new Date().toISOString(),
      forwardedToHodBy: req.user.id, hodId: hod.id, hodName: hod.name,
      message: `Request forwarded to ${hod.name}, Head of Department.`
    };
  }

  if (normalizeRequestType(requisition.requestType) === 'SERVICE') {
    throw httpError(400, 'Service requests cannot be routed to the Stock Keeper. Send them to the Head of Department for approval and Finance processing.');
  }

  const requestItems = await snapshotRoutingStock(connection, requisition.id, departmentId);

  const stockkeepers = await eligibleStockkeepers(connection, departmentId);
  if (!stockkeepers.length) {
    throw httpError(409, 'No active Stock Keeper is assigned to this Department or central Stores.');
  }

  const allocations = requestItems.map((item) => ({ ...item, stockQuantity: item.quantity }));
  const storeReference = `SR-${new Date().getFullYear()}-${randomBytes(3).toString('hex').toUpperCase()}`;
  const [storeResult] = await connection.execute(
    `INSERT INTO store_requests
      (reference, requester_id, department_id, requisition_id, purpose, status,
       stockkeeper_decision, routed_by_supervisor, routed_at, submitted_at, approved_at, required_by)
     VALUES (?, ?, ?, ?, ?, 'Approved', 'Pending', ?, NOW(), ?, NOW(), ?)`,
    [
      storeReference, requisition.requesterId, departmentId, requisition.id,
      requisition.justification || requisition.title || requisition.reference,
      req.user.id, requisition.submittedAt, requisition.requiredBy
    ]
  );
  const storeRequestId = Number(storeResult.insertId);
  for (const item of allocations) {
    await connection.execute(
      `INSERT INTO requisition_routing_lines
        (requisition_id, requisition_item_id, item_id, destination, quantity, available_quantity)
       VALUES (?, ?, ?, 'Stock Keeper', ?, ?)`,
      [requisition.id, item.requisitionItemId, item.itemId, item.stockQuantity, item.availableQuantity]
    );
    await connection.execute(
      `INSERT INTO store_request_items
        (store_request_id, item_id, requisition_item_id, requested_item_name, requested_unit, quantity)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        storeRequestId, item.itemId, item.requisitionItemId, item.itemName,
        item.unit || 'unit', item.stockQuantity
      ]
    );
  }
  for (const stockkeeper of stockkeepers) {
    await connection.execute(
      'INSERT INTO store_request_assignments (store_request_id, user_id) VALUES (?, ?)',
      [storeRequestId, stockkeeper.id]
    );
  }

  const nextStatus = REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION;
  await connection.execute(
    `UPDATE requisitions
        SET status = ?, routing_destination = ?, routing_comments = ?,
            routed_by_supervisor = ?, routed_at = NOW(), supervisor_notes = ?,
            supervisor_decision = NULL,
            supervisor_decision_at = NULL, supervisor_signature = NULL
      WHERE id = ?`,
    [nextStatus, destination, comments || null, req.user.id, comments || null, requisition.id]
  );

  await recordActivity(connection, requisition.id, req.user.id, 'routed_to_stockkeeper', {
    destination, reference: requisition.reference, supervisorId: req.user.id,
    supervisorName: req.user.name, department: requisition.departmentName,
    comments: comments || null, storeRequestId,
    assignedStockkeepers: stockkeepers.map((user) => user.id),
    stockSnapshot: requestItems.map((line) => ({
      requisitionItemId: line.requisitionItemId,
      itemId: line.itemId,
      itemName: line.itemName,
      quantity: line.quantity,
      unit: line.unit || line.itemUnit || 'unit',
      availableQuantity: line.availableQuantity,
      status: line.status
    }))
  }, { previousStatus: requisition.status, newStatus: nextStatus });
  for (const stockkeeper of stockkeepers) {
    await createNotification(connection, stockkeeper.id, 'Supervisor request received',
      `${requisition.displayReference} from ${requisition.departmentName} (${requisition.requesterName}) was routed to you by ${req.user.name}. Physically verify the stock and respond to the Supervisor.`,
      `#/stockkeeper/Requests%20from%20Supervisors?request=${storeRequestId}`, 'stock_routing');
  }
  await createNotification(connection, requisition.requesterId, 'Request sent to Stock Keeper',
    `${requisition.displayReference} was routed to the Stock Keeper by ${req.user.name}.`,
    `#/supervisor/My%20Procurement%20Requests?request=${requisition.id}`);

  return {
    id: requisition.id,
    reference: requisition.reference,
    destination,
    storeRequestId,
    status: nextStatus,
    statusLabel: statusLabel(nextStatus),
    routedBySupervisor: req.user.id,
    routedAt: new Date().toISOString(),
    message: `Request ${requisition.displayReference} successfully sent to Stock Keeper for stock verification.`
  };
}

async function summaryStats(connection, scope, target) {
  const ids = Array.isArray(target) ? target : [target];
  const where = scope === 'requester' ? 'requester_id = ?' : `department_id IN (${placeholderList(ids)})`;
  const [rows] = await connection.execute(
    `SELECT
      COUNT(*) AS total,
      SUM(status = 'Draft') AS draft,
      SUM(status = 'Submitted') AS submitted,
      SUM(status IN ('Pending Supervisor Review', 'Pending Supervisor Approval')) AS pending,
      SUM(status = 'Information Required') AS informationRequired,
      SUM(status IN ('HOD Approved - Sent to Procurement', 'HOD Approved - Sent to Finance',
        'Approved by Supervisor', 'Forwarded to Procurement')) AS approved,
      SUM(status IN ('HOD Rejected', 'Rejected by Supervisor')) AS rejected,
      SUM(routed_by_supervisor IS NOT NULL AND routed_at IS NOT NULL) AS forwarded,
      SUM(status = 'Under Procurement Review') AS underReview,
      SUM(status IN ('Completed', 'Procurement Approved')) AS completed
     FROM requisitions WHERE ${where}`,
    ids
  );
  const result = rows[0] || {};
  return Object.fromEntries(Object.entries(result).map(([key, value]) => [key, Number(value) || 0]));
}

async function unreadNotifications(userId) {
  const [rows] = await pool.execute(
    `SELECT COUNT(*) AS total FROM notifications
      WHERE is_read = FALSE AND (user_id = ? OR user_id IS NULL)`,
    [userId]
  );
  return Number(rows[0]?.total) || 0;
}

async function unreadMessages(userId) {
  const [rows] = await pool.execute(
    'SELECT COUNT(*) AS total FROM message_recipients WHERE user_id = ? AND is_read = FALSE',
    [userId]
  );
  return Number(rows[0]?.total) || 0;
}

router.get('/session', (req, res) => res.json({ portal: req.user.portal, user: req.user }));

router.get('/supervisor/goods-receipts', allowRoles('supervisor'), allowPermission('review', 'GoodsReceipt'), async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT g.id, g.reference, g.signature_workflow_status AS signatureWorkflowStatus,
        g.grn_date AS grnDate, g.receiving_department AS receivingDepartment,
        g.supplied_by AS suppliedBy, g.received_by_name AS receivedByName,
        g.verified_by_name AS verifiedByName, g.received_signature AS receivedSignature,
        g.verified_signature AS verifiedSignature,
        g.supervisor_signature AS supervisorSignature,
        g.procurement_signature AS procurementSignature,
        g.supervisor_signed_at AS supervisorSignedAt,
        g.procurement_signed_at AS procurementSignedAt,
        p.reference AS purchaseOrder, s.name AS supplier,
        supervisor.name AS supervisorSignedBy, procurement.name AS procurementSignedBy,
        gi.quantity, gi.comment, i.name AS itemName, i.unit AS unit
       FROM goods_receipts g
       LEFT JOIN purchase_orders p ON p.id = g.purchase_order_id
       LEFT JOIN suppliers s ON s.id = g.supplier_id
       LEFT JOIN users supervisor ON supervisor.id = g.supervisor_signed_by
       LEFT JOIN users procurement ON procurement.id = g.procurement_signed_by
       LEFT JOIN goods_receipt_items gi ON gi.goods_receipt_id = g.id
       LEFT JOIN items i ON i.id = gi.item_id
       WHERE g.supervisor_id = ?
         AND g.signature_workflow_status IN ('Pending supervisor','Pending procurement','Completed')
       ORDER BY g.received_at DESC, gi.id`,
      [req.user.id]
    );
    const receiptsById = new Map();
    for (const row of rows) {
      let receipt = receiptsById.get(Number(row.id));
      if (!receipt) {
        receipt = {
          id: Number(row.id),
          reference: row.reference,
          signatureWorkflowStatus: row.signatureWorkflowStatus,
          grnDate: row.grnDate,
          receivingDepartment: row.receivingDepartment,
          suppliedBy: row.suppliedBy,
          receivedByName: row.receivedByName,
          verifiedByName: row.verifiedByName,
          receivedSignature: row.receivedSignature,
          verifiedSignature: row.verifiedSignature,
          supervisorSignature: row.supervisorSignature,
          procurementSignature: row.procurementSignature,
          supervisorSignedAt: row.supervisorSignedAt,
          procurementSignedAt: row.procurementSignedAt,
          supervisorSignedBy: row.supervisorSignedBy,
          procurementSignedBy: row.procurementSignedBy,
          purchaseOrder: row.purchaseOrder,
          supplier: row.supplier,
          items: []
        };
        receiptsById.set(Number(row.id), receipt);
      }
      if (row.itemName) {
        receipt.items.push({
          itemName: row.itemName,
          quantity: Number(row.quantity),
          unit: row.unit || 'unit',
          comment: row.comment
        });
      }
    }
    return res.json({ goodsReceipts: [...receiptsById.values()] });
  } catch (error) { return next(error); }
});

router.post('/supervisor/goods-receipts/:id/signature', allowRoles('supervisor'), allowPermission('review', 'GoodsReceipt'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid Good Received Note identifier.' });
  let signature;
  try {
    signature = await normalizeSignature(req.body.signature, 'Verified by');
    if (!signature) throw httpError(400, 'Upload the Verified by signature before returning the Good Received Note.');
  } catch (error) {
    return res.status(error.status || 400).json({ message: error.message });
  }
  return transaction(async (connection) => {
    const [receipts] = await connection.execute(
      `SELECT id, reference, signature_workflow_status AS signatureWorkflowStatus
       FROM goods_receipts WHERE id = ? AND supervisor_id = ? FOR UPDATE`,
      [id, req.user.id]
    );
    const receipt = receipts[0];
    if (!receipt) throw httpError(404, 'Good Received Note not found.');
    if (receipt.signatureWorkflowStatus !== 'Pending supervisor') {
      throw httpError(409, 'This Good Received Note is not awaiting your signature.');
    }
    await connection.execute(
      `UPDATE goods_receipts
       SET verified_signature = ?, verified_by_name = ?, supervisor_signature = ?,
           supervisor_signed_by = ?, supervisor_signed_at = NOW(),
           signature_workflow_status = 'Pending procurement'
       WHERE id = ?`,
      [signature, req.user.name, signature, req.user.id, id]
    );
    await notifyRoles(
      connection, ['admin', 'procurement'], 'Good Received Note returned by Reviewer',
      `${receipt.reference} has been signed by its Reviewer and is awaiting Procurement's signature.`,
      '/goods-receipts'
    );
    await writeAudit(connection, req.user.id, 'supervisor_signed', 'goods_receipt', id, {
      reference: receipt.reference
    }, { newStatus: 'Pending procurement' });
    return {
      body: { id, reference: receipt.reference, signatureWorkflowStatus: 'Pending procurement', message: 'Signed Good Received Note returned to Procurement.' }
    };
  }, res, next);
});

router.get('/supervisor/summary', allowRoles('supervisor'), async (req, res, next) => {
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    const stockPermission = req.user.permissions?.some((permission) =>
      ['read', 'manage'].includes(permission.action)
        && permission.subject === 'Inventory' && !permission.ownUserOnly
    );
    const stockIds = stockPermission
      ? await loadSupervisorSubStockIds(pool, req.user.id, req.user.departmentId)
      : [];
    let stockStats = stockPermission ? { stockItems: 0, lowStock: 0, outOfStock: 0 } : {};
    if (stockPermission && stockIds.length) {
      const [[stock]] = await pool.execute(
        `SELECT COUNT(*) AS stockItems,
            COALESCE(SUM(quantity <= reorder_level), 0) AS lowStock,
            COALESCE(SUM(quantity = 0), 0) AS outOfStock
           FROM items WHERE sub_stock_id IN (${placeholderList(stockIds)})`,
        stockIds
      );
      stockStats = {
        stockItems: Number(stock.stockItems) || 0,
        lowStock: Number(stock.lowStock) || 0,
        outOfStock: Number(stock.outOfStock) || 0
      };
    }
    return res.json({
      portal: 'supervisor',
      user: req.user,
      department,
      stats: {
        ...await summaryStats(pool, 'supervisor', department.familyIds),
        requesters: department.requesterCount,
        ...stockStats,
        unreadNotifications: await unreadNotifications(req.user.id),
        unreadMessages: await unreadMessages(req.user.id)
      }
    });
  } catch (error) { return next(error); }
});

router.get('/requester/summary', allowRoles('requestor', 'supervisor'), async (req, res, next) => {
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    return res.json({
      portal: 'requester',
      user: req.user,
      department,
      stats: {
        ...await summaryStats(pool, 'requester', req.user.id),
        unreadNotifications: await unreadNotifications(req.user.id),
        unreadMessages: await unreadMessages(req.user.id)
      }
    });
  } catch (error) { return next(error); }
});

// The Requester role no longer exists, so this legacy endpoint now lists the
// active members of the Supervisor's Department. It is kept for older clients
// that still request `/supervisor/requesters`; new UI uses
// `/supervisor/department-users`.
router.get('/supervisor/requesters', allowRoles('supervisor'), async (req, res, next) => {
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    const [requesters] = await pool.execute(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.active, u.created_at AS createdAt,
        (SELECT GROUP_CONCAT(r.slug ORDER BY r.slug SEPARATOR ',')
           FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS roleSlugs,
        (SELECT COUNT(*) FROM requisitions r WHERE r.requester_id = u.id) AS requestCount
       FROM users u WHERE u.department_id IN (${placeholderList(department.familyIds)}) AND u.active = TRUE
       ORDER BY FIELD(u.role, 'supervisor', 'storekeeper', 'approver', 'procurement', 'finance', 'committee', 'admin'), u.name, u.id`,
      department.familyIds
    );
    return res.json({ department, requesters });
  } catch (error) { return next(error); }
});

router.get('/supervisor/department-users', allowRoles('supervisor'), async (req, res, next) => {
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    const [users] = await pool.execute(
      `SELECT u.id, u.name, u.email, u.phone, u.role, u.active, u.created_at AS createdAt,
        (SELECT GROUP_CONCAT(r.slug ORDER BY r.slug SEPARATOR ',')
           FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS roleSlugs,
        (SELECT COUNT(*) FROM requisitions r WHERE r.requester_id = u.id) AS requestCount
       FROM users u WHERE u.department_id IN (${placeholderList(department.familyIds)}) AND u.active = TRUE
       ORDER BY FIELD(u.role, 'supervisor', 'storekeeper', 'approver', 'procurement', 'finance', 'committee', 'admin'), u.name, u.id`,
      department.familyIds
    );
    return res.json({ department, users });
  } catch (error) { return next(error); }
});

router.get('/department', allowRoles('supervisor', 'requestor'), async (req, res, next) => {
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    return res.json({ department });
  } catch (error) { return next(error); }
});

router.get('/department/:id', allowRoles('supervisor', 'requestor'), async (req, res, next) => {
  const requestedId = parseId(req.params.id);
  if (!requestedId) return res.status(400).json({ message: 'Invalid department identifier.' });
  try {
    const allowedIds = await departmentFamilyIds(pool, parseId(req.user.departmentId));
    if (!allowedIds.includes(requestedId)) {
      return res.status(403).json({ message: 'You can only access your assigned Department.' });
    }
    const department = await assignedDepartment(req, res);
    if (!department) return;
    return res.json({ department });
  } catch (error) { return next(error); }
});

function listRequisitions(role) {
  return async (req, res, next) => {
    try {
      const department = await assignedDepartment(req, res);
      if (!department) return;
      const page = positiveInt(req.query.page, 1);
      const limit = Math.min(positiveInt(req.query.limit, 10), 100);
      const where = [`1 = 1`];
      const params = [];
      if (role === 'requestor') { where.push('q.requesterId = ?'); params.push(req.user.id); }
      else { where.push(`q.departmentId IN (${placeholderList(department.familyIds)})`); params.push(...department.familyIds); }
      const statusValues = text(req.query.status, 200)
        .split(',')
        .flatMap((value) => normalizeStatuses(value))
        .filter(Boolean);
      if (statusValues.length === 1) {
        where.push('q.status = ?');
        params.push(statusValues[0]);
      } else if (statusValues.length > 1) {
        where.push(`q.status IN (${statusValues.map(() => '?').join(',')})`);
        params.push(...statusValues);
      }
      if (['1', 'true'].includes(String(req.query.hasDecision || '').toLowerCase())) {
        where.push('q.supervisorDecisionAt IS NOT NULL');
      }
      const search = text(req.query.search, 120);
      if (search) {
        where.push(`(q.reference LIKE ? OR q.title LIKE ? OR q.requester LIKE ? OR q.itemsSummary LIKE ?
          OR q.justification LIKE ? OR EXISTS (
            SELECT 1 FROM requisition_items si
            WHERE si.requisition_id = q.id
              AND (si.item_name LIKE ? OR COALESCE(si.description, '') LIKE ? OR COALESCE(si.remarks, '') LIKE ?)
          ))`);
        const pattern = `%${search}%`;
        params.push(pattern, pattern, pattern, pattern, pattern, pattern, pattern, pattern);
      }
      const columns = {
        submitted: 'COALESCE(q.submittedAt, q.createdAt)',
        created: 'q.createdAt',
        approved: 'q.supervisorDecisionAt',
        forwarded: 'q.forwardedAt',
        required: 'q.requiredBy'
      };
      const filter = parseDateFilter(req.query, columns, { defaultField: 'submitted' });
      if (filter.error) return res.status(400).json({ message: filter.error });
      const dateClause = dateFilterClause(filter, columns, params);
      const base = `SELECT * FROM (${requisitionQuery()}) q WHERE ${where.join(' AND ')}${dateClause}`;
      const [[countRow]] = await pool.execute(`SELECT COUNT(*) AS total FROM (${base}) counted`, params);
      const [rows] = await pool.execute(
        `${base} ORDER BY q.createdAt DESC, q.id DESC LIMIT ? OFFSET ?`,
        [...params, limit, (page - 1) * limit]
      );
      const total = Number(countRow?.total) || 0;
      return res.json({
        requisitions: rows.map((row) => {
          const requisition = mapRequisition(row);
          return role === 'requestor' ? requesterVisibleRequisition(requisition) : requisition;
        }),
        pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) }
      });
    } catch (error) { return next(error); }
  };
}

router.get('/requester/requisitions', allowRoles('requestor', 'supervisor'), listRequisitions('requestor'));
router.get('/supervisor/requisitions', allowRoles('supervisor'), listRequisitions('supervisor'));

function getRequisitionDetail(role) {
  return async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
      const department = await assignedDepartment(req, res);
      if (!department) return;
      return await transaction(async (connection) => {
        const requisition = await loadRequisition(connection, id, req, role);
        const parts = await loadRequisitionParts(connection, id, role);
        const callerRoles = Array.isArray(req.user.roles) && req.user.roles.length
          ? req.user.roles : [req.user.role];
        const supervisorCaller = callerRoles.includes('supervisor');
        const requesterCaller = role === 'requestor' && !supervisorCaller;
        const routingStock = (role === 'supervisor' || supervisorCaller)
          ? await loadRoutingStock(connection, id, requisition.departmentId)
          : [];
        const routing = requesterCaller ? null : await loadRoutingHistory(
          connection, id, requisition.routingDestination, requisition.routingComments,
          requisition.routedBySupervisor, requisition.routedAt
        );
        const stockVerifications = requesterCaller
          ? [] : await loadStockVerifications(connection, id);
        const visibleRequisition = requesterCaller
          ? requesterVisibleRequisition(requisition) : requisition;
        return { body: { requisition: { ...visibleRequisition, ...parts, routingStock, routing, stockVerifications } } };
      }, res, next);
    } catch (error) { return next(error); }
  };
}

router.get('/requester/requisitions/:id', allowRoles('requestor', 'supervisor'), getRequisitionDetail('requestor'));
router.get('/supervisor/requisitions/:id', allowRoles('supervisor'), getRequisitionDetail('supervisor'));

router.post('/requester/requisitions', allowRoles('requestor', 'supervisor'), async (req, res, next) => {
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    const action = req.body.action === 'submit' ? 'submit' : 'draft';
    const requestType = normalizeRequestType(req.body.requestType);
    const items = parseItems(req.body.items, { allowEmpty: requestType === 'SERVICE' });
    const attachments = parseAttachments(req.body.attachments);
    const title = text(req.body.title, 180);
    const location = text(req.body.location, 255);
    const justification = text(req.body.justification, 5000);
    const budgetCode = text(req.body.budgetCode, 60);
    const requiredBy = /^\d{4}-\d{2}-\d{2}$/.test(req.body.requiredBy || '') ? req.body.requiredBy : null;
    const priority = ['Low', 'Medium', 'High', 'Urgent'].includes(req.body.priority) ? req.body.priority : 'Medium';
    const requestedDestination = normalizeRouteDestination(req.body.destination);
    if (action === 'submit' && (!title || !location || !justification)) {
      return res.status(400).json({ message: 'Complete the title, location, and description or purpose before submitting.' });
    }
    if (action === 'submit' && !requestType) {
      return res.status(400).json({ message: 'Select Goods or Service as the request type before submitting.' });
    }
    if (action === 'submit' && requestType === 'SERVICE' && requestedDestination === 'Stock Keeper') {
      return res.status(400).json({ message: 'Service requests must be sent to the Head of Department for approval.' });
    }
    return await transaction(async (connection) => {
      const reqReference = await reference();
      const [result] = await connection.execute(
        `INSERT INTO requisitions
          (reference, requester_id, department_id, title, location, justification, budget_code, required_by, priority, status, requested_destination, request_type)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [reqReference, req.user.id, department.id, title || null, location || null,
          justification, budgetCode, requiredBy, priority, REQUISITION_STATUS.DRAFT, requestedDestination, requestType]
      );
      const requisitionId = Number(result.insertId);
      for (const item of items) {
        await connection.execute(
          `INSERT INTO requisition_items
            (requisition_id, item_name, description, remarks, quantity, unit, estimated_unit_cost)
           VALUES (?, ?, ?, ?, ?, ?, 0)`,
          [requisitionId, item.itemName, item.description || null, item.remarks || null,
            item.quantity, item.unit]
        );
      }
      await saveAttachments(connection, 'requisition_attachments', requisitionId, req.user.id, attachments);
      await recordActivity(connection, requisitionId, req.user.id, 'created', { action, itemCount: items.length });
      if (action === 'submit') {
        const created = await loadRequisition(connection, requisitionId, req, 'requestor');
        const submitted = await submitRequisition(connection, created, req, '', [], text(req.body.destination, 30));
        return { status: 201, body: submitted };
      }
      await createNotification(connection, req.user.id, 'Draft saved',
        `${reqReference} was saved as a draft.`, `#/supervisor/Create%20Purchase%20Request?request=${requisitionId}`);
      return {
        status: 201,
        body: {
          id: requisitionId, reference: reqReference, status: REQUISITION_STATUS.DRAFT,
          statusLabel: statusLabel(REQUISITION_STATUS.DRAFT), message: 'Draft saved.'
        }
      };
    }, res, next);
  } catch (error) { return next(error); }
});

const EDIT_FIELD_LABELS = {
  title: 'Title',
  location: 'Location',
  justification: 'Justification',
  budgetCode: 'Budget code',
  requiredBy: 'Requested date',
  priority: 'Priority',
  requestedDestination: 'Destination',
  requestType: 'Request Type',
  items: 'Items'
};

function itemSnapshot(items) {
  return (items || []).map((item) => ({
    id: item.id == null ? null : Number(item.id),
    itemName: item.itemName || '',
    description: item.description || '',
    remarks: item.remarks || '',
    quantity: Number(item.quantity) || 0,
    unit: item.unit || 'unit'
  }));
}

function buildEditDetails(before, after, beforeItems, afterItems, revision) {
  const oldItems = itemSnapshot(beforeItems);
  const newItems = itemSnapshot(afterItems);
  const fields = [];
  for (const key of Object.keys(EDIT_FIELD_LABELS)) {
    if (key === 'items') continue;
    const oldValue = before[key] ?? '';
    const newValue = after[key] ?? '';
    if (String(oldValue) !== String(newValue)) {
      fields.push({ field: key, label: EDIT_FIELD_LABELS[key], old: oldValue, new: newValue });
    }
  }
  if (JSON.stringify(oldItems) !== JSON.stringify(newItems)) {
    fields.push({ field: 'items', label: EDIT_FIELD_LABELS.items, old: oldItems, new: newItems });
  }
  return {
    action: 'edit',
    reference: before.reference,
    previousRevision: Number(before.revision) || 0,
    revision: Number(revision),
    fields,
    changedFields: fields.map((field) => field.field),
    itemChanges: fields.some((field) => field.field === 'items') ? { before: oldItems, after: newItems } : null,
    editedBy: before.editedBy || null,
    editedAt: before.editedAt || null
  };
}

function parseExpectedRevision(value) {
  if (value === undefined || value === null || value === '') return null;
  const revision = Number(value);
  if (!Number.isInteger(revision) || revision < 0) {
    throw httpError(400, 'The expected request revision is invalid.');
  }
  return revision;
}

async function lockRequisitionForEdit(connection, id) {
  const [rows] = await connection.execute(
    `SELECT r.id, r.reference, r.status, r.revision, r.requester_id AS requesterId,
        r.supervisor_id AS supervisorId, r.hod_id AS hodId,
        r.forwarded_to_hod_at AS forwardedToHodAt, r.edit_locked_at AS editLockedAt
       FROM requisitions r WHERE r.id = ? FOR UPDATE`,
    [id]
  );
  return rows[0] || null;
}

// Supervisors (and requesters) may correct their own request while it is still
// waiting for HOD approval, or after the HOD returned it for clarification.
// Reference, Department, ownership and status are preserved. Each save creates
// a revision, an audit record with old/new values, and a HOD notification when
// a pending request is revised. Approval sets edit_locked_at permanently.
router.patch('/requester/requisitions/:id', allowRoles('requestor', 'supervisor'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    const expectedRevision = parseExpectedRevision(
      req.body.expectedRevision ?? req.body.revision
    );
    return await transaction(async (connection) => {
      const locked = await lockRequisitionForEdit(connection, id);
      if (!locked) throw httpError(404, 'Request not found or you do not have access to it.');
      if (Number(locked.requesterId) !== Number(req.user.id)) {
        throw httpError(403, 'Only the requester who created this request may edit it.');
      }

      if (!requisitionIsEditable(locked)) {
        throw httpError(409, locked.editLockedAt
          ? 'This request was approved by the Head of Department and can no longer be edited.'
          : 'This request is no longer awaiting approval and cannot be edited.');
      }
      if (expectedRevision !== null && expectedRevision !== Number(locked.revision || 0)) {
        throw httpError(409, 'This request was revised after you opened it. Reopen it and try again.');
      }
      const existing = await loadRequisition(connection, id, req, 'requestor');

      const [beforeRows] = await connection.execute(
        `SELECT id, item_name AS itemName, description, remarks, quantity, unit
           FROM requisition_items WHERE requisition_id = ? ORDER BY id`,
        [id]
      );
      const beforeItems = beforeRows.map((item) => ({ ...item, id: Number(item.id), quantity: Number(item.quantity) }));
      const requestType = normalizeRequestType(req.body.requestType);
      const effectiveType = requestType || normalizeRequestType(existing.requestType);
      const items = req.body.items === undefined
        ? beforeItems
        : parseItems(req.body.items, { allowEmpty: effectiveType === 'SERVICE' });
      if (!items.length && effectiveType !== 'SERVICE') {
        throw httpError(400, 'Add at least one item to the request.');
      }
      const title = text(req.body.title, 180) || existing.title || '';
      const location = text(req.body.location, 255) || existing.location || '';
      const justification = text(req.body.justification, 5000) || existing.justification || '';
      const budgetCode = text(req.body.budgetCode, 60) || existing.budgetCode || '';
      const requiredBy = req.body.requiredBy === undefined
        ? existing.requiredBy || null
        : (/^\d{4}-\d{2}-\d{2}$/.test(req.body.requiredBy || '') ? req.body.requiredBy : null);
      const priority = ['Low', 'Medium', 'High', 'Urgent'].includes(req.body.priority)
        ? req.body.priority : existing.priority || 'Medium';
      // Once the HOD has the request, the destination stays with the HOD; a
      // late correction must never silently divert it back to the Stock Keeper.
      const requestedDestination = locked.forwardedToHodAt
        ? 'Head of Department'
        : (normalizeRouteDestination(req.body.destination) || existing.requestedDestination || null);
      if (effectiveType === 'SERVICE' && requestedDestination === 'Stock Keeper') {
        throw httpError(400, 'Service requests must be sent to the Head of Department for approval.');
      }
      if (existing.status !== REQUISITION_STATUS.DRAFT && (!title || !location || !justification)) {
        throw httpError(400, 'Complete the title, location, and justification before saving a submitted request.');
      }

      const currentIds = new Set(beforeItems.map((row) => Number(row.id)));
      for (const item of items) {
        if (item.id !== null && !currentIds.has(item.id)) {
          throw httpError(400, 'An item does not belong to this request.');
        }
      }
      const nextRevision = Number(locked.revision || 0) + 1;
      const [updateResult] = await connection.execute(
        `UPDATE requisitions
            SET title = ?, location = ?, justification = ?, budget_code = ?,
              required_by = ?, priority = ?, requested_destination = ?, request_type = ?,
              revision = ?, last_edited_at = NOW(), last_edited_by = ?
          WHERE id = ? AND revision = ? AND edit_locked_at IS NULL`,
        [title || null, location || null, justification, budgetCode, requiredBy, priority,
          requestedDestination, effectiveType, nextRevision, req.user.id,
          id, Number(locked.revision || 0)]
      );
      if (updateResult.affectedRows !== 1) {
        throw httpError(409, 'This request was revised after you opened it. Reopen it and try again.');
      }

      const keptIds = [];
      for (const item of items) {
        if (item.id !== null) {
          await connection.execute(
            `UPDATE requisition_items
                SET item_name = ?, description = ?, remarks = ?, quantity = ?,
                  unit = ?, estimated_unit_cost = 0
              WHERE id = ? AND requisition_id = ?`,
            [item.itemName, item.description || null, item.remarks || null, item.quantity,
              item.unit, item.id, id]
          );
          keptIds.push(item.id);
        } else {
          const [inserted] = await connection.execute(
            `INSERT INTO requisition_items
              (requisition_id, item_name, description, remarks, quantity, unit, estimated_unit_cost)
             VALUES (?, ?, ?, ?, ?, ?, 0)`,
            [id, item.itemName, item.description || null, item.remarks || null,
              item.quantity, item.unit]
          );
          keptIds.push(Number(inserted.insertId));
        }
      }
      if (keptIds.length) {
        await connection.execute(
          `DELETE FROM requisition_items WHERE requisition_id = ? AND id NOT IN (${keptIds.map(() => '?').join(',')})`,
          [id, ...keptIds]
        );
      } else {
        await connection.execute('DELETE FROM requisition_items WHERE requisition_id = ?', [id]);
      }

      const afterValues = {
        title: title || null, location: location || null, justification,
        budgetCode: budgetCode || null, requiredBy, priority,
        requestedDestination, requestType: effectiveType
      };
      const beforeValues = {
        title: existing.title, location: existing.location, justification: existing.justification,
        budgetCode: existing.budgetCode, requiredBy: existing.requiredBy,
        priority: existing.priority, requestedDestination: existing.requestedDestination,
        requestType: normalizeRequestType(existing.requestType)
      };
      const detail = buildEditDetails(
        { ...beforeValues, reference: existing.reference, revision: locked.revision,
          editedBy: req.user.name, editedAt: new Date().toISOString() },
        afterValues, beforeItems, items, nextRevision
      );
      await recordActivity(connection, id, req.user.id, 'requisition_edited', detail,
        { previousStatus: existing.status, newStatus: existing.status });

      if (HOD_ACTIVE_STATUSES.includes(existing.status) && locked.hodId) {
        const hodLink = `#/hod/Requests%20from%20Supervisors?request=${id}`;
        await createNotification(
          connection, Number(locked.hodId), 'Purchase request revised',
          `${requisitionDisplayReference(existing)} was revised by ${req.user.name} while awaiting your review. `
            + `You are approving revision ${nextRevision}. Open the request again before deciding.`,
          hodLink, 'department_approval',
          {
            type: 'information', module: 'Department approval',
            relatedRecordId: String(id), actionUrl: hodLink,
            recommendedAction: 'Review the latest revision', requestId: String(existing.reference)
          }
        );
      }

      const updated = await loadRequisition(connection, id, req, 'requestor');
      const parts = await loadRequisitionParts(connection, id, 'requestor');
      return {
        body: {
          id,
          reference: existing.reference,
          status: existing.status,
          statusLabel: statusLabel(existing.status),
          revision: nextRevision,
          editLockedAt: null,
          canEdit: requisitionIsEditable({ ...locked, revision: nextRevision }),
          message: existing.status === REQUISITION_STATUS.DRAFT
            ? 'Draft updated.'
            : 'Request updated. The latest revision is saved.',
          requisition: { ...requesterVisibleRequisition(updated), ...parts }
        }
      };
    }, res, next);
  } catch (error) { return next(error); }
});

router.post('/requester/requisitions/:id/submit', allowRoles('requestor', 'supervisor'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
  try {
    return await transaction(async (connection) => {
      const requisition = await loadRequisition(connection, id, req, 'requestor');
      return { body: await submitRequisition(connection, requisition, req, text(req.body.response, 2000), parseAttachments(req.body.attachments), text(req.body.destination, 30)) };
    }, res, next);
  } catch (error) { return next(error); }
});

router.post('/requester/requisitions/:id/resubmit', allowRoles('requestor', 'supervisor'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
  try {
    return await transaction(async (connection) => {
      const requisition = await loadRequisition(connection, id, req, 'requestor');
      if (![REQUISITION_STATUS.INFORMATION, REQUISITION_STATUS.RETURNED_BY_HOD].includes(requisition.status)) {
        throw httpError(409, 'This request is not waiting for additional information.');
      }
      const requestedType = normalizeRequestType(req.body.requestType);
      if (requestedType) {
        const storedType = normalizeRequestType(requisition.requestType);
        if (storedType && storedType !== requestedType) {
          throw httpError(409, 'The Goods/Service request type is locked after submission. Ask an Administrator for an authorized correction.');
        }
        if (!storedType) {
          await connection.execute(
            'UPDATE requisitions SET request_type = ? WHERE id = ? AND request_type IS NULL',
            [requestedType, id]
          );
          requisition.requestType = requestedType;
          await recordActivity(connection, id, req.user.id, 'request_type_corrected', {
            requestType: requestedType, reference: requisition.reference
          }, { previousStatus: requisition.status, newStatus: requisition.status });
        }
      }
      return { body: await submitRequisition(connection, requisition, req, text(req.body.response, 2000), parseAttachments(req.body.attachments), text(req.body.destination, 30)) };
    }, res, next);
  } catch (error) { return next(error); }
});

router.post('/supervisor/requisitions/:id/decision', allowRoles('supervisor'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
  const decision = req.body.decision;
  if (decision !== 'Request Information') {
    return res.status(403).json({ message: 'Supervisors may request clarification, but cannot approve or reject requests.' });
  }
  const reason = text(req.body.reason, 2000);
  if (decision !== 'Approve' && !reason) {
    return res.status(400).json({ message: 'A reason is required when rejecting or requesting information.' });
  }
  const decisionValue = 'Information Required';
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    return await transaction(async (connection) => {
      const [rows] = await connection.execute(
        `SELECT r.id, r.reference, r.requester_id AS requesterId, r.status, r.department_id AS departmentId,
          r.title, u.name AS requesterName, ${REQUISITION_DISPLAY_SQL}
         FROM requisitions r JOIN users u ON u.id = r.requester_id
         WHERE r.id = ? AND r.department_id IN (${placeholderList(department.familyIds)}) FOR UPDATE`,
        [id, ...department.familyIds]
      );
      const requisition = rows[0];
      if (!requisition) throw httpError(404, 'Request not found in your Department.');
      requisition.displayReference = requisitionDisplayReference(requisition);
      if (requisition.status !== REQUISITION_STATUS.PENDING) {
        throw httpError(409, 'This request is not awaiting Supervisor review.');
      }
      const status = REQUISITION_STATUS.INFORMATION;
      await connection.execute(
        `UPDATE requisitions
           SET status = ?, supervisor_id = ?, supervisor_decision = ?, supervisor_decision_at = NOW(),
             supervisor_signature = NULL, supervisor_notes = ?
         WHERE id = ?`,
        [status, req.user.id, decisionValue, reason || null, id]
      );
      await recordActivity(connection, id, req.user.id, 'information_requested',
        { decision, reason },
        { previousStatus: requisition.status, newStatus: status });
      await createNotification(connection, requisition.requesterId, 'Additional information requested',
        `${requisition.displayReference} needs more information. ${reason}`, `#/supervisor/Department%20Messages?userId=${req.user.id}&request=${id}`);
      return {
        body: {
          id,
          reference: requisition.reference,
          message: 'Information request sent to the Requester.',
          status,
          statusLabel: statusLabel(status),
          forwardedAt: null,
          forwardedBySupervisor: null,
          forwardedToHodBy: null,
          hodId: null,
          hodName: null
        }
      };
    }, res, next);
  } catch (error) { return next(error); }
});

router.post('/supervisor/requisitions/:id/route', allowRoles('supervisor'), async (req, res, next) => {
  const id = parseId(req.params.id);
  const destination = text(req.body.destination, 30);
  const comments = text(req.body.comments, 2000);
  if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
  if (!['Stock Keeper', 'Head of Department'].includes(destination)) {
    return res.status(400).json({ message: 'Choose Stock Keeper or Head of Department as the request destination.' });
  }
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    return await transaction(async (connection) => {
      const [rows] = await connection.execute(
        `SELECT r.id, r.reference, r.status, r.department_id AS departmentId,
            r.requester_id AS requesterId, r.supervisor_id AS supervisorId,
            r.supervisor_decision AS supervisorDecision,
            r.routing_destination AS routingDestination, r.routed_by_supervisor AS routedBySupervisor,
            r.routed_at AS routedAt, r.forwarded_by_supervisor AS forwardedBySupervisor,
            r.forwarded_at AS forwardedAt, r.title, r.justification, r.required_by AS requiredBy,
            r.submitted_at AS submittedAt, u.name AS requesterName, d.name AS departmentName,
            ${REQUISITION_DISPLAY_SQL}
           FROM requisitions r
           JOIN users u ON u.id = r.requester_id
           LEFT JOIN departments d ON d.id = r.department_id
          WHERE r.id = ? AND r.department_id IN (${placeholderList(department.familyIds)})
          FOR UPDATE`,
        [id, ...department.familyIds]
      );
      const requisition = rows[0];
      if (!requisition) throw httpError(404, 'Request not found in your Department.');
      requisition.displayReference = requisitionDisplayReference(requisition);
      if (Number(requisition.supervisorId) !== Number(req.user.id)) {
        throw httpError(403, 'Only the Supervisor assigned to this request can forward it.');
      }
      const [supervisors] = await connection.execute(
        `SELECT u.id FROM users u
          JOIN user_roles ur ON ur.user_id = u.id
          JOIN roles role ON role.id = ur.role_id
          WHERE u.id = ? AND role.slug = 'supervisor' AND u.active = TRUE AND u.department_id IN (${placeholderList(department.familyIds)}) LIMIT 1`,
        [req.user.id, ...department.familyIds]
      );
      if (!supervisors.length) throw httpError(403, 'Your Supervisor assignment is no longer active.');
      if (requisition.routingDestination || requisition.routedBySupervisor != null || requisition.routedAt != null
          || requisition.forwardedBySupervisor != null || requisition.forwardedAt != null) {
        throw httpError(409, 'This request has already been routed and cannot be forwarded again.');
      }
      if (![REQUISITION_STATUS.PENDING, 'Pending Supervisor Approval'].includes(requisition.status)) {
        throw httpError(409, 'Only a request awaiting Supervisor review can be routed.');
      }

      return { body: await routeRequisition(connection, requisition, req, destination, comments) };
    }, res, next);
  } catch (error) { return next(error); }
});

// The Supervisor answers a Stock Keeper clarification request. The answer is
// stored on the original verification record and opens a new verification round;
// the request itself and all of its history remain intact.
router.post('/supervisor/requisitions/:id/stock-verification/:verificationId/respond',
  allowRoles('supervisor'), async (req, res, next) => {
    const id = parseId(req.params.id);
    const verificationId = parseId(req.params.verificationId);
    const response = text(req.body.response, 4000);
    if (!id || !verificationId) return res.status(400).json({ message: 'Invalid request identifier.' });
    if (!response) return res.status(400).json({ message: 'Enter the clarification information requested by the Stock Keeper.' });
    try {
      const department = await assignedDepartment(req, res);
      if (!department) return;
      return await transaction(async (connection) => {
        const [rows] = await connection.execute(
          `SELECT r.id, r.reference, r.status, r.supervisor_id AS supervisorId, r.requester_id AS requesterId,
              ${REQUISITION_DISPLAY_SQL}
             FROM requisitions r
            WHERE r.id = ? AND r.department_id IN (${placeholderList(department.familyIds)}) FOR UPDATE`,
          [id, ...department.familyIds]
        );
        const requisition = rows[0];
        if (!requisition) throw httpError(404, 'Request not found in your Department.');
        requisition.displayReference = requisitionDisplayReference(requisition);
        if (Number(requisition.supervisorId) !== Number(req.user.id)) {
          throw httpError(403, 'Only the Supervisor assigned to this request can answer the clarification.');
        }
        const [verificationRows] = await connection.execute(
          `SELECT id, store_request_id AS storeRequestId, round, outcome, supervisor_response AS supervisorResponse
             FROM stock_verifications
            WHERE id = ? AND requisition_id = ? FOR UPDATE`,
          [verificationId, id]
        );
        const verification = verificationRows[0];
        if (!verification) throw httpError(404, 'Stock verification response not found.');
        if (verification.outcome !== 'Clarification Requested') {
          throw httpError(409, 'This stock verification did not request clarification.');
        }
        if (verification.supervisorResponse) {
          throw httpError(409, 'This clarification request has already been answered.');
        }
        const [update] = await connection.execute(
          `UPDATE stock_verifications
              SET supervisor_response = ?, supervisor_responded_by = ?, supervisor_responded_at = UTC_TIMESTAMP()
            WHERE id = ? AND supervisor_response IS NULL`,
          [response, req.user.id, verificationId]
        );
        if (!update.affectedRows) throw httpError(409, 'This clarification request has already been answered.');
        await connection.execute(
          'UPDATE requisitions SET status = ? WHERE id = ?',
          [REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION, id]
        );
        await recordActivity(connection, id, req.user.id, 'stock_clarification_answered', {
          storeRequestId: Number(verification.storeRequestId),
          verificationId: Number(verification.id),
          round: Number(verification.round),
          response,
          supervisorName: req.user.name
        }, {
          previousStatus: requisition.status,
          newStatus: REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION
        });
        const [keepers] = await connection.execute(
          `SELECT u.id FROM store_request_assignments a
             JOIN users u ON u.id = a.user_id
            WHERE a.store_request_id = ? AND u.active = TRUE`,
          [verification.storeRequestId]
        );
        for (const keeper of keepers) {
          await createNotification(connection, keeper.id, 'Clarification answered',
            `${requisition.displayReference}: ${req.user.name} answered the Stock Keeper clarification request. Review the answer and submit the stock verification.`,
            `#/stockkeeper/Requests%20from%20Supervisors?request=${verification.storeRequestId}`, 'stock_verification');
        }
        await createNotification(connection, requisition.requesterId, 'Clarification answered',
          `${requisition.displayReference}: the Supervisor answered the Stock Keeper clarification request.`,
          `#/requester/My%20Procurement%20Requests?request=${id}`, 'stock_verification');
        return {
          body: {
            id,
            verificationId: Number(verification.id),
            status: REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION,
            statusLabel: statusLabel(REQUISITION_STATUS.AWAITING_STOCK_VERIFICATION),
            message: `Clarification for ${requisition.displayReference} sent to the Stock Keeper.`
          }
        };
      }, res, next);
    } catch (error) { return next(error); }
  });

// After a partially-available or unavailable verification the Supervisor can
// escalate the shortfall to the Head of Department. Available quantities stay
// with the Stock Keeper so partial issuance remains possible; nothing is
// purchased or issued automatically.
router.post('/supervisor/requisitions/:id/forward-shortfall', allowRoles('supervisor'), async (req, res, next) => {
  const id = parseId(req.params.id);
  const comments = text(req.body.comments, 2000);
  if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    return await transaction(async (connection) => {
      const [rows] = await connection.execute(
        `SELECT r.id, r.reference, r.status, r.supervisor_id AS supervisorId, r.requester_id AS requesterId,
            r.routed_at AS routedAt, r.routing_destination AS routingDestination,
            ${REQUISITION_DISPLAY_SQL}
           FROM requisitions r
          WHERE r.id = ? AND r.department_id IN (${placeholderList(department.familyIds)}) FOR UPDATE`,
        [id, ...department.familyIds]
      );
      const requisition = rows[0];
      if (!requisition) throw httpError(404, 'Request not found in your Department.');
      requisition.displayReference = requisitionDisplayReference(requisition);
      if (Number(requisition.supervisorId) !== Number(req.user.id)) {
        throw httpError(403, 'Only the Supervisor assigned to this request can forward the shortfall.');
      }
      const [verifications] = await connection.execute(
        `SELECT id, outcome, round FROM stock_verifications
          WHERE requisition_id = ? ORDER BY round DESC, id DESC LIMIT 1`,
        [id]
      );
      const latest = verifications[0];
      if (!latest || !['Partially Available', 'Not Available'].includes(latest.outcome)) {
        throw httpError(409, 'A partially-available or not-available stock verification is required before forwarding a shortfall.');
      }
      const hod = await activeHod(connection, department.id);
      if (!hod) throw httpError(409, 'No active Head of Department is assigned to this Department.');
      const nextStatus = REQUISITION_STATUS.PENDING_HOD_REVIEW;
      await connection.execute(
        `UPDATE requisitions
            SET status = ?, routing_comments = ?, forwarded_to_hod_by = ?, forwarded_to_hod_at = NOW(), hod_id = ?
          WHERE id = ?`,
        [nextStatus, comments || null, req.user.id, hod.id, id]
      );
      await recordActivity(connection, id, req.user.id, 'forwarded_shortfall_to_hod', {
        reference: requisition.reference,
        supervisorId: req.user.id,
        supervisorName: req.user.name,
        verificationId: Number(latest.id),
        verificationOutcome: latest.outcome,
        hodId: hod.id,
        hodName: hod.name,
        comments: comments || null
      }, { previousStatus: requisition.status, newStatus: nextStatus });
      await createNotification(connection, hod.id, 'Stock shortfall from Supervisor',
        `${requisition.displayReference} was escalated by ${req.user.name} after the Stock Keeper reported ${latest.outcome}.`
          + (comments ? ` Note: ${comments}` : ''),
        `#/hod/Requests%20from%20Supervisors?request=${id}`, 'stock_verification');
      await createNotification(connection, requisition.requesterId, 'Request forwarded to Head of Department',
        `${requisition.displayReference} was forwarded to the Head of Department by ${req.user.name} after stock verification.`,
        `#/requester/My%20Procurement%20Requests?request=${id}`, 'stock_verification');
      return {
        body: {
          id,
          status: nextStatus,
          statusLabel: statusLabel(nextStatus),
          verificationId: Number(latest.id),
          message: `Shortfall for ${requisition.displayReference} forwarded to ${hod.name}, Head of Department.`
        }
      };
    }, res, next);
  } catch (error) { return next(error); }
});

// ---------------------------------------------------------------------------
// Head of Department approval
//
// Supervisor routing creates a Pending HOD Review task when the Department
// needs purchasing or payment. The HOD must choose Procurement or Finance before a request
// can move on; rejection and clarification returns require a reason. Every
// transition is written to requisition_activity and audit_logs.
// ---------------------------------------------------------------------------

async function hodScope(user) {
  const primary = parseId(user.departmentId);
  const departments = await hodDepartments(user.id, primary);
  return { primary, departments, ids: departments.map((row) => Number(row.id)) };
}

const HOD_ACTIVE_STATUSES = [
  REQUISITION_STATUS.FORWARDED_TO_HOD,
  REQUISITION_STATUS.PENDING_HOD_REVIEW
];

function placeholders(values) {
  return values.map(() => '?').join(',');
}

router.get('/hod/summary', allowRoles('approver'), async (req, res, next) => {
  try {
    const scope = await hodScope(req.user);
    if (!scope.ids.length) {
      return res.status(403).json({ message: 'Your account is not assigned to a Department.' });
    }
    const list = placeholders(scope.ids);
    const [[stats]] = await pool.execute(
      `SELECT
         COUNT(*) AS total,
         COALESCE(SUM(status IN (${HOD_ACTIVE_STATUSES.map(() => '?').join(',')})), 0) AS pending,
         COALESCE(SUM(status IN (?, ?)), 0) AS approved,
         COALESCE(SUM(status = ?), 0) AS rejected,
         COALESCE(SUM(status = ?), 0) AS returned,
         COALESCE(SUM(status IN (?, ?, ?, ?)), 0) AS inProgress
       FROM requisitions
       WHERE department_id IN (${list})
         AND (forwarded_to_hod_at IS NOT NULL OR hod_id IS NOT NULL)`,
      [
        ...HOD_ACTIVE_STATUSES,
        REQUISITION_STATUS.HOD_APPROVED_PROCUREMENT, REQUISITION_STATUS.HOD_APPROVED_FINANCE,
        REQUISITION_STATUS.HOD_REJECTED,
        REQUISITION_STATUS.RETURNED_BY_HOD,
        REQUISITION_STATUS.HOD_APPROVED_PROCUREMENT, REQUISITION_STATUS.HOD_APPROVED_FINANCE,
        REQUISITION_STATUS.UNDER_REVIEW,
        REQUISITION_STATUS.UNDER_FINANCE_REVIEW,
        ...scope.ids
      ]
    );
    const [recent] = await pool.execute(
      `SELECT * FROM (${requisitionQuery()}) q
        WHERE q.departmentId IN (${list})
          AND (q.forwardedToHodAt IS NOT NULL OR q.hodId IS NOT NULL)
        ORDER BY q.forwardedToHodAt DESC, q.id DESC LIMIT 5`,
      scope.ids
    );
    return res.json({
      portal: 'hod',
      user: req.user,
      departments: scope.departments,
      stats: {
        ...Object.fromEntries(Object.entries(stats || {}).map(([key, value]) => [key, Number(value) || 0])),
        unreadNotifications: await unreadNotifications(req.user.id),
        unreadMessages: await unreadMessages(req.user.id)
      },
      recent: recent.map(mapRequisition)
    });
  } catch (error) { return next(error); }
});

router.get('/hod/requisitions', allowRoles('approver'), async (req, res, next) => {
  try {
    const scope = await hodScope(req.user);
    if (!scope.ids.length) {
      return res.status(403).json({ message: 'Your account is not assigned to a Department.' });
    }
    const page = positiveInt(req.query.page, 1);
    const limit = Math.min(positiveInt(req.query.limit, 10), 100);
    const where = [`q.departmentId IN (${placeholders(scope.ids)})`,
      '(q.forwardedToHodAt IS NOT NULL OR q.hodId IS NOT NULL)'];
    const params = [...scope.ids];
    const status = text(req.query.status, 100);
    if (status && status.toLowerCase() !== 'all') {
      const statuses = status.split(',').map((value) => value.trim()).filter(Boolean);
      if (statuses.length === 1) { where.push('q.status = ?'); params.push(statuses[0]); }
      else if (statuses.length > 1) {
        where.push(`q.status IN (${placeholders(statuses)})`);
        params.push(...statuses);
      }
    }
    const search = text(req.query.search, 120);
    if (search) {
      const pattern = `%${search}%`;
      where.push(`(q.reference LIKE ? OR q.title LIKE ? OR q.requester LIKE ? OR q.itemsSummary LIKE ?
        OR q.justification LIKE ? OR q.department LIKE ?)`);
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }
    const columns = {
      submitted: 'q.submittedAt', created: 'q.createdAt',
      forwarded: 'q.forwardedToHodAt', decided: 'q.hodDecisionAt'
    };
    const filter = parseDateFilter(req.query, columns, { defaultField: 'forwarded' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const dateClause = dateFilterClause(filter, columns, params);
    const base = `SELECT * FROM (${requisitionQuery()}) q WHERE ${where.join(' AND ')}${dateClause}`;
    const [[countRow]] = await pool.execute(`SELECT COUNT(*) AS total FROM (${base}) counted`, params);
    const [rows] = await pool.execute(
      `${base} ORDER BY q.forwardedToHodAt DESC, q.id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    const total = Number(countRow?.total) || 0;
    return res.json({
      requisitions: rows.map(mapRequisition),
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (error) { return next(error); }
});

router.get('/hod/requisitions/:id', allowRoles('approver'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
  try {
    return await transaction(async (connection) => {
      const requisition = await loadRequisition(connection, id, req, 'approver');
      const parts = await loadRequisitionParts(connection, id);
      const routing = await loadRoutingHistory(
        connection, id, requisition.routingDestination, requisition.routingComments,
        requisition.routedBySupervisor, requisition.routedAt
      );
      const stockVerifications = await loadStockVerifications(connection, id);
      return { body: { requisition: { ...requisition, ...parts, routing, stockVerifications } } };
    }, res, next);
  } catch (error) { return next(error); }
});

router.post('/hod/requisitions/:id/decision', allowRoles('approver'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
  const decision = text(req.body.decision, 30);
  const reason = text(req.body.reason ?? req.body.comments, 2000);
  if (!['Approve', 'Reject', 'Return'].includes(decision)) {
    return res.status(400).json({ message: 'Choose Approve, Reject, or Return for Clarification.' });
  }
  if (decision !== 'Approve' && !reason) {
    return res.status(400).json({ message: 'A reason is required when rejecting or returning a request.' });
  }
  try {
    return await transaction(async (connection) => {
      const [rows] = await connection.execute(
        `SELECT r.id, r.reference, r.title, r.status, r.department_id AS departmentId,
           r.requester_id AS requesterId, r.supervisor_id AS supervisorId,
           r.request_type AS requestType, r.revision AS revision, r.edit_locked_at AS editLockedAt,
           r.forwarded_to_hod_by AS forwardedToHodBy, r.forwarded_to_hod_at AS forwardedToHodAt,
           r.hod_id AS hodId, r.required_by AS requiredBy, u.name AS requesterName, su.name AS supervisorName,
           d.name AS departmentName, r.justification AS justification, ${REQUISITION_DISPLAY_SQL}
         FROM requisitions r
         JOIN users u ON u.id = r.requester_id
         LEFT JOIN users su ON su.id = r.supervisor_id
         LEFT JOIN departments d ON d.id = r.department_id
         WHERE r.id = ? FOR UPDATE`,
        [id]
      );
      const requisition = rows[0];
      if (!requisition) throw httpError(404, 'Request not found.');
      requisition.displayReference = requisitionDisplayReference(requisition);
      const scope = await hodScope(req.user);
      if (!scope.ids.includes(Number(requisition.departmentId))) {
        throw httpError(403, 'You are not authorized to review requests from this Department.');
      }
      if (!HOD_ACTIVE_STATUSES.includes(requisition.status)) {
        throw httpError(409, 'This request is not waiting for Head of Department review.');
      }
      if (requisition.editLockedAt) {
        throw httpError(409, 'This request was already approved and is permanently locked against edits.');
      }
      const expectedRevision = parseExpectedRevision(req.body.expectedRevision ?? req.body.revision);
      if (expectedRevision !== null && expectedRevision !== Number(requisition.revision || 0)) {
        throw httpError(409, 'This request was revised after you opened it. Reopen the latest version before deciding.');
      }
      if (requisition.hodId != null && Number(requisition.hodId) !== Number(req.user.id)) {
        // A second HOD may act only if they are also explicitly responsible for
        // this Department. The original owner is recorded but not locked out of
        // a shared Department.
      }

      // The saved Goods/Service classification is authoritative. A caller
      // cannot choose or override the destination in the request body.
      const requestType = normalizeRequestType(requisition.requestType);
      const destination = destinationForRequestType(requestType);
      if (decision === 'Approve' && !destination) {
        throw httpError(409, 'This request has no Goods or Service classification. Ask the Supervisor to correct it before approval.');
      }

      const requesterLink = `#/supervisor/My%20Procurement%20Requests?request=${id}`;
      const supervisorLink = `#/supervisor/Procurement%20Requests?request=${id}`;
      let status;
      if (decision === 'Approve') {
        if (destination === 'Procurement') {
          status = REQUISITION_STATUS.HOD_APPROVED_PROCUREMENT;
          await connection.execute(
            `UPDATE requisitions
                SET status = ?, hod_id = ?, hod_decision = 'Approved', hod_decision_at = NOW(),
                    hod_comments = ?, hod_rejection_reason = NULL, hod_destination = 'Procurement',
                    routing_destination = 'Procurement',
                    forwarded_by_supervisor = NULL,
                    forwarded_at = NOW(), edit_locked_at = NOW()
              WHERE id = ? AND edit_locked_at IS NULL AND revision = ?`,
            [status, req.user.id, reason || null, id, Number(requisition.revision || 0)]
          );
        } else {
          status = REQUISITION_STATUS.HOD_APPROVED_FINANCE;
          await connection.execute(
            `UPDATE requisitions
                SET status = ?, hod_id = ?, hod_decision = 'Approved', hod_decision_at = NOW(),
                    hod_comments = ?, hod_rejection_reason = NULL, hod_destination = 'Finance',
                    finance_forwarded_by = ?, finance_forwarded_at = NOW(),
                    finance_review_status = 'Pending', finance_reviewed_by = NULL,
                    finance_reviewed_at = NULL, finance_notes = NULL,
                    forwarded_by_supervisor = NULL,
                    forwarded_at = NOW(), edit_locked_at = NOW()
              WHERE id = ? AND edit_locked_at IS NULL AND revision = ?`,
            [status, req.user.id, reason || null, req.user.id, id, Number(requisition.revision || 0)]
          );

          const amount = '0.00';
          const currency = 'RWF';
          const recipientName = requisition.requesterName;
          const purpose = text(req.body.purpose, 3000) || requisition.justification || requisition.title;
          const paymentReference = `PAY-${randomBytes(8).toString('hex').toUpperCase()}`;
          await connection.execute(
            `INSERT INTO payment_requests
              (reference, requisition_id, original_document_ref, department_id, requester_id,
               supervisor_id, hod_id, title, purpose, amount, currency, required_payment_date,
               recipient_name, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Pending Finance Review')`,
            [
              paymentReference, id, requisition.reference, requisition.departmentId,
              requisition.requesterId, requisition.supervisorId, req.user.id,
              requisition.title, purpose, amount, currency, requisition.requiredBy,
              recipientName
            ]
          );
        }
        await recordActivity(connection, id, req.user.id, 'hod_approved', {
          decision, destination, requestType, reason: reason || null, reference: requisition.reference,
          department: requisition.departmentName, requesterName: requisition.requesterName,
          supervisorName: requisition.supervisorName,
          revision: Number(requisition.revision || 0), expectedRevision
        }, { previousStatus: requisition.status, newStatus: status });
        await notifyRoles(connection, destination === 'Finance' ? ['admin', 'finance'] : ['admin', 'procurement'],
          destination === 'Finance' ? 'HOD approved request for Finance' : 'HOD approved request for Procurement',
          destination === 'Finance'
            ? `${requisition.displayReference} from ${requisition.departmentName} was approved by ${req.user.name} and sent to Finance.`
            : `${requisition.displayReference} from ${requisition.departmentName} was approved by ${req.user.name} and sent to Procurement.`,
          destination === 'Finance'
            ? `#/finance/Payment%20Requests?request=${id}`
            : `#/admin/Requests%20Received%20from%20Departments?request=${id}`);
        await createNotification(connection, requisition.requesterId, 'Request approved by Head of Department',
          `${requisition.displayReference} was approved by ${req.user.name} and sent to ${destination}.`, requesterLink);
        if (requisition.supervisorId) {
          await createNotification(connection, requisition.supervisorId, 'Request approved by Head of Department',
            `${requisition.displayReference} was approved by ${req.user.name} and sent to ${destination}.`, supervisorLink);
        }
      } else {
        status = decision === 'Reject' ? REQUISITION_STATUS.HOD_REJECTED : REQUISITION_STATUS.RETURNED_BY_HOD;
        await connection.execute(
          `UPDATE requisitions
              SET status = ?, hod_id = ?, hod_decision = ?, hod_decision_at = NOW(),
                  hod_comments = ?, hod_rejection_reason = ?
            WHERE id = ? AND edit_locked_at IS NULL AND revision = ?`,
          [status, req.user.id,
            decision === 'Reject' ? 'Rejected' : 'Returned for Clarification',
            reason, reason, id, Number(requisition.revision || 0)]
        );
        await recordActivity(connection, id, req.user.id,
          decision === 'Reject' ? 'hod_rejected' : 'returned_by_hod',
          {
            decision, reason, requestType: normalizeRequestType(requisition.requestType),
            reference: requisition.reference,
            department: requisition.departmentName,
            revision: Number(requisition.revision || 0), expectedRevision
          }, { previousStatus: requisition.status, newStatus: status });
        const title = decision === 'Reject'
          ? 'Request rejected by Head of Department' : 'Request returned for clarification';
        const body = decision === 'Reject'
          ? `${requisition.displayReference} was rejected by ${req.user.name}. Reason: ${reason}`
          : `${requisition.displayReference} was returned by ${req.user.name} for clarification. ${reason}`;
        await createNotification(connection, requisition.requesterId, title, body, requesterLink);
        if (requisition.supervisorId) {
          await createNotification(connection, requisition.supervisorId, title, body, supervisorLink);
        }
      }

      return {
        body: {
          id,
          reference: requisition.reference,
          decision,
          destination: decision === 'Approve' ? destination : null,
          status,
          statusLabel: statusLabel(status),
          revision: Number(requisition.revision || 0),
          editLockedAt: decision === 'Approve' ? new Date().toISOString() : null,
          message: decision === 'Approve'
            ? `Request approved and sent to ${destination}.`
            : decision === 'Reject' ? 'Request rejected.' : 'Request returned to the Requester for clarification.'
        }
      };
    }, res, next);
  } catch (error) { return next(error); }
});

// ---------------------------------------------------------------------------
// Finance receiving workflow
//
// Finance only sees requests a HOD explicitly sent to Finance. It cannot see
// Procurement-routed requests and it never participates in stock issuance.
// ---------------------------------------------------------------------------

router.get('/finance/summary', allowRoles('finance'), async (req, res, next) => {
  try {
    const [[stats]] = await pool.execute(
      `SELECT COUNT(*) AS total,
         COALESCE(SUM(status = ?), 0) AS pending,
         COALESCE(SUM(status = ?), 0) AS underReview,
         COALESCE(SUM(status = ?), 0) AS completed
       FROM requisitions
       WHERE finance_forwarded_at IS NOT NULL`,
      [REQUISITION_STATUS.HOD_APPROVED_FINANCE, REQUISITION_STATUS.UNDER_FINANCE_REVIEW, REQUISITION_STATUS.COMPLETED]
    );
    return res.json({
      portal: 'admin',
      user: req.user,
      stats: {
        ...Object.fromEntries(Object.entries(stats || {}).map(([key, value]) => [key, Number(value) || 0])),
        unreadNotifications: await unreadNotifications(req.user.id),
        unreadMessages: await unreadMessages(req.user.id)
      }
    });
  } catch (error) { return next(error); }
});

router.get('/finance/requisitions', allowRoles('finance'), async (req, res, next) => {
  try {
    const page = positiveInt(req.query.page, 1);
    const limit = Math.min(positiveInt(req.query.limit, 10), 100);
    const where = ["q.hodDestination = 'Finance'", 'q.financeForwardedAt IS NOT NULL'];
    const params = [];
    const status = text(req.query.status, 100);
    if (status && status.toLowerCase() !== 'all') {
      const statuses = status.split(',').map((value) => value.trim()).filter(Boolean);
      if (statuses.length === 1) { where.push('q.status = ?'); params.push(statuses[0]); }
      else if (statuses.length > 1) {
        where.push(`q.status IN (${placeholders(statuses)})`);
        params.push(...statuses);
      }
    }
    const search = text(req.query.search, 120);
    if (search) {
      const pattern = `%${search}%`;
      where.push(`(q.reference LIKE ? OR q.title LIKE ? OR q.requester LIKE ? OR q.department LIKE ?
        OR q.itemsSummary LIKE ? OR q.justification LIKE ?)`);
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }
    const columns = { submitted: 'q.submittedAt', forwarded: 'q.financeForwardedAt', decided: 'q.financeReviewedAt' };
    const filter = parseDateFilter(req.query, columns, { defaultField: 'forwarded' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const dateClause = dateFilterClause(filter, columns, params);
    const base = `SELECT * FROM (${requisitionQuery()}) q WHERE ${where.join(' AND ')}${dateClause}`;
    const [[countRow]] = await pool.execute(`SELECT COUNT(*) AS total FROM (${base}) counted`, params);
    const [rows] = await pool.execute(
      `${base} ORDER BY q.financeForwardedAt DESC, q.id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    const total = Number(countRow?.total) || 0;
    return res.json({
      requisitions: rows.map(mapRequisition),
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (error) { return next(error); }
});

router.get('/finance/requisitions/:id', allowRoles('finance'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
  try {
    return await transaction(async (connection) => {
      const requisition = await loadRequisition(connection, id, req, 'finance');
      const parts = await loadRequisitionParts(connection, id);
      return { body: { requisition: { ...requisition, ...parts } } };
    }, res, next);
  } catch (error) { return next(error); }
});

router.post('/finance/requisitions/:id/review', allowRoles('finance'), async (req, res, next) => {
  const id = parseId(req.params.id);
  if (!id) return res.status(400).json({ message: 'Invalid request identifier.' });
  const action = text(req.body.action, 40);
  const notes = text(req.body.notes ?? req.body.comments, 3000);
  if (action !== 'Start Review') {
    return res.status(400).json({ message: 'Finance review completion must be recorded through the authorized payment workflow.' });
  }
  try {
    return await transaction(async (connection) => {
      const [rows] = await connection.execute(
        `SELECT r.id, r.reference, r.status, r.hod_destination AS hodDestination,
           r.finance_forwarded_at AS financeForwardedAt, r.requester_id AS requesterId,
           r.supervisor_id AS supervisorId, r.hod_id AS hodId,
           u.name AS requesterName, ${REQUISITION_DISPLAY_SQL}
         FROM requisitions r JOIN users u ON u.id = r.requester_id
         WHERE r.id = ? FOR UPDATE`,
        [id]
      );
      const requisition = rows[0];
      if (!requisition || requisition.hodDestination !== 'Finance' || !requisition.financeForwardedAt) {
        throw httpError(404, 'Finance request not found.');
      }
      requisition.displayReference = requisitionDisplayReference(requisition);
      const allowedFrom = [REQUISITION_STATUS.HOD_APPROVED_FINANCE];
      if (!allowedFrom.includes(requisition.status)) {
        throw httpError(409, 'This request cannot be actioned in its current status.');
      }
      const status = REQUISITION_STATUS.UNDER_FINANCE_REVIEW;
      await connection.execute(
        `UPDATE requisitions
            SET status = ?, finance_review_status = ?, finance_reviewed_by = ?,
                finance_reviewed_at = NOW(), finance_notes = COALESCE(?, finance_notes)
          WHERE id = ?`,
        [status, 'Under Review', req.user.id, notes || null, id]
      );
      await recordActivity(connection, id, req.user.id,
        'finance_review_started',
        { notes: notes || null, reference: requisition.reference },
        { previousStatus: requisition.status, newStatus: status });
      const title = 'Finance review started';
      const body = `${requisition.displayReference} is now under Finance review.${notes ? ` ${notes}` : ''}`;
      await createNotification(connection, requisition.requesterId, title, body,
        `#/supervisor/My%20Procurement%20Requests?request=${id}`);
      if (requisition.supervisorId) {
        await createNotification(connection, requisition.supervisorId, title, body,
          `#/supervisor/Procurement%20Requests?request=${id}`);
      }
      if (requisition.hodId) {
        await createNotification(connection, requisition.hodId, title, body,
          `#/hod/Requests?request=${id}`);
      }
      return {
        body: {
          id, reference: requisition.reference, status, statusLabel: statusLabel(status),
          message: 'Finance review started.'
        }
      };
    }, res, next);
  } catch (error) { return next(error); }
});

router.get('/requisitions/:id/attachments/:attachmentId', allowRoles('requestor', 'supervisor', 'admin', 'approver', 'finance'), async (req, res, next) => {
  try {
    const requisitionId = parseId(req.params.id);
    const attachmentId = parseId(req.params.attachmentId);
    if (!requisitionId || !attachmentId) return res.status(400).json({ message: 'Invalid attachment identifier.' });
    await loadRequisition(pool, requisitionId, req);
    const [rows] = await pool.execute(
      `SELECT file_name AS fileName, mime_type AS mimeType, file_size AS fileSize, file_data AS fileData
       FROM requisition_attachments WHERE id = ? AND requisition_id = ? LIMIT 1`,
      [attachmentId, requisitionId]
    );
    if (!rows[0]) return res.status(404).json({ message: 'Attachment not found.' });
    res.setHeader('Content-Type', rows[0].mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${String(rows[0].fileName).replace(/["\r\n]/g, '_')}"`);
    res.setHeader('Content-Length', rows[0].fileSize);
    return res.send(rows[0].fileData);
  } catch (error) { return next(error); }
});

function otherParty(req, otherId) {
  const id = parseId(otherId);
  if (!id) throw httpError(400, 'Invalid conversation participant.');
  if (id === Number(req.user.id)) throw httpError(400, 'You cannot start a conversation with your own account.');
  const departmentId = parseId(req.user.departmentId);
  if (!departmentId) throw httpError(403, 'Your account is not assigned to a Department.');
  const roles = new Set(
    Array.isArray(req.user.roles) && req.user.roles.length ? req.user.roles : [req.user.role]
  );
  // The Requester role was merged into Supervisor. Instead of restricting a
  // Supervisor to messaging Requesters (who no longer exist), any member of the
  // same Department may be contacted.
  if (!roles.has('supervisor') && !roles.has('requestor')) {
    throw httpError(403, 'This messaging area is not available to your role.');
  }
  return { id, departmentId };
}

async function validateConversation(req, otherId) {
  const party = otherParty(req, otherId);
  const [rows] = await pool.execute(
    `SELECT u.id, u.name, u.email,
        (SELECT GROUP_CONCAT(r.slug ORDER BY r.slug SEPARATOR ',')
           FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id) AS roleSlugs
       FROM users u
      WHERE u.id = ? AND u.department_id = ? AND u.active = TRUE
      LIMIT 1`,
    [party.id, party.departmentId]
  );
  if (!rows[0]) throw httpError(403, 'You can only communicate with members of your own Department.');
  return rows[0];
}

async function messageRows(connection, where, params, viewerId) {
  const [rows] = await connection.execute(
    `SELECT m.id, m.body, m.created_at AS createdAt, m.sender_id AS senderId,
      sender.name AS senderName, sender.profile_photo AS senderPhoto,
      m.recipient_id AS recipientId, recipient.name AS recipientName,
      recipient.profile_photo AS recipientPhoto,
      m.requisition_id AS requisitionId, r.reference AS requisitionReference,
      ${REQUISITION_DISPLAY_SQL},
      m.is_announcement AS isAnnouncement,
      CASE WHEN m.sender_id = ? THEN TRUE ELSE COALESCE(mr.is_read, FALSE) END AS isRead,
      (SELECT COUNT(*) FROM message_attachments ma WHERE ma.message_id = m.id) AS attachmentCount
     FROM messages m
     JOIN users sender ON sender.id = m.sender_id
     LEFT JOIN users recipient ON recipient.id = m.recipient_id
     LEFT JOIN requisitions r ON r.id = m.requisition_id
     LEFT JOIN message_recipients mr ON mr.message_id = m.id AND mr.user_id = ?
     WHERE ${where} ORDER BY m.created_at DESC, m.id DESC`,
    [viewerId, viewerId, ...params]
  );
  return rows.map((row) => ({
    ...row,
    requisitionDisplayReference: row.requisitionReference
      ? requisitionDisplayReference(row) : null,
    isAnnouncement: Boolean(row.isAnnouncement),
    isRead: Boolean(row.isRead),
    attachmentCount: Number(row.attachmentCount) || 0
  }));
}

router.get('/messages/conversations', allowRoles('supervisor', 'requestor'), async (req, res, next) => {
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    const [people] = await pool.execute(
      `SELECT u.id, u.name, u.email, u.profile_photo AS photo,
        u.role, u.department_id AS departmentId,
        (SELECT COUNT(*) FROM message_recipients mr
          JOIN messages m ON m.id = mr.message_id
         WHERE mr.user_id = ? AND mr.is_read = FALSE AND m.sender_id = u.id AND m.is_announcement = FALSE) AS unreadCount,
        last.body AS lastBody, last.created_at AS lastAt, last.requisition_id AS lastRequisitionId,
        r.reference AS lastRequisitionReference,
        ${REQUISITION_DISPLAY_SQL},
       FROM users u
       LEFT JOIN messages last ON last.id = (
         SELECT m.id FROM messages m
         WHERE m.department_id = ? AND m.is_announcement = FALSE
           AND ((m.sender_id = u.id AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = u.id))
         ORDER BY m.created_at DESC, m.id DESC LIMIT 1
       )
       LEFT JOIN requisitions r ON r.id = last.requisition_id
       WHERE u.department_id = ? AND u.id <> ? AND u.active = TRUE
       ORDER BY last.created_at DESC, u.name`,
      [req.user.id, department.id, req.user.id, req.user.id, department.id, req.user.id]
    );
    const [announcements] = await pool.execute(
      `SELECT m.id, m.body, m.created_at AS createdAt, m.is_announcement AS isAnnouncement,
        m.sender_id AS senderId,
        CASE WHEN m.sender_id = ? THEN TRUE ELSE COALESCE(mr.is_read, FALSE) END AS isRead,
        sender.name AS senderName, sender.profile_photo AS senderPhoto
       FROM messages m
       LEFT JOIN message_recipients mr ON mr.message_id = m.id AND mr.user_id = ?
       JOIN users sender ON sender.id = m.sender_id
       WHERE m.department_id = ? AND m.is_announcement = TRUE
         AND (m.sender_id = ? OR mr.user_id IS NOT NULL)
       ORDER BY m.created_at DESC, m.id DESC`,
      [req.user.id, req.user.id, department.id, req.user.id]
    );
    return res.json({
      conversations: people.map((person) => ({
        ...person,
        lastRequisitionDisplayReference: person.lastRequisitionReference
          ? requisitionDisplayReference(person) : null,
        unreadCount: Number(person.unreadCount) || 0
      })),
      announcements: announcements.map((notice) => ({ ...notice, isAnnouncement: Boolean(notice.isAnnouncement), isRead: Boolean(notice.isRead) })),
      department
    });
  } catch (error) { return next(error); }
});

router.get('/messages/thread', allowRoles('supervisor', 'requestor'), async (req, res, next) => {
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    const participant = await validateConversation(req, req.query.userId);
    // Loading a conversation never changes read state. Read state changes only
    // when the reader opens one message through PATCH /messages/:id/read, so
    // sibling messages and other recipients stay unread.
    const messages = await messageRows(pool,
      `m.department_id = ? AND m.is_announcement = FALSE
       AND ((m.sender_id = ? AND m.recipient_id = ?) OR (m.sender_id = ? AND m.recipient_id = ?))`,
      [department.id, req.user.id, participant.id, participant.id, req.user.id],
      req.user.id
    );
    return res.json({ participant, messages, department });
  } catch (error) { return next(error); }
});

router.post('/messages', allowRoles('supervisor', 'requestor'), async (req, res, next) => {
  try {
    const department = await assignedDepartment(req, res);
    if (!department) return;
    const body = text(req.body.body, 5000);
    const attachments = parseAttachments(req.body.attachments);
    if (!body && !attachments.length) return res.status(400).json({ message: 'Write a message or attach a document.' });
    const isAnnouncement = req.body.announcement === true || req.body.announcement === 'true';
    const assignedRoles = new Set(
      Array.isArray(req.user.roles) && req.user.roles.length ? req.user.roles : [req.user.role]
    );
    if (isAnnouncement && !assignedRoles.has('supervisor')) {
      return res.status(403).json({ message: 'Only Supervisors can send Department announcements.' });
    }
    let participant = null;
    let requisitionId = null;
    if (!isAnnouncement) participant = await validateConversation(req, req.body.recipientId);
    if (req.body.requisitionId) {
      requisitionId = parseId(req.body.requisitionId);
      if (!requisitionId) return res.status(400).json({ message: 'Invalid request reference.' });
      const requestScopes = [];
      const requestParams = [requisitionId];
      if (assignedRoles.has('requestor')) {
        requestScopes.push('requester_id = ?');
        requestParams.push(req.user.id);
      }
      if (assignedRoles.has('supervisor')) {
        requestScopes.push('department_id = ?');
        requestParams.push(department.id);
      }
      const [requests] = await pool.execute(
        `SELECT id, reference FROM requisitions WHERE id = ? AND (${requestScopes.join(' OR ')}) LIMIT 1`,
        requestParams
      );
      if (!requests.length) return res.status(403).json({ message: 'The message must relate to one of your authorized requests.' });
    }
    return await transaction(async (connection) => {
      const [result] = await connection.execute(
        `INSERT INTO messages (department_id, requisition_id, sender_id, recipient_id, body, is_announcement)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [department.id, requisitionId, req.user.id, participant?.id || null, body, isAnnouncement ? 1 : 0]
      );
      const messageId = Number(result.insertId);
      let recipients = [];
      if (isAnnouncement) {
        const [rows] = await connection.execute(
          `SELECT u.id FROM users u
            WHERE u.department_id = ? AND u.id <> ? AND u.active = TRUE`,
          [department.id, req.user.id]
        );
        recipients = rows.map((row) => row.id);
      } else {
        recipients = [participant.id];
      }
      for (const userId of recipients) {
        await connection.execute('INSERT INTO message_recipients (message_id, user_id) VALUES (?, ?)', [messageId, userId]);
      }
      await saveAttachments(connection, 'message_attachments', messageId, req.user.id, attachments);
      await writeAudit(connection, req.user.id, isAnnouncement ? 'department_announcement' : 'message_sent',
        'message', messageId, { departmentId: department.id, recipientCount: recipients.length, requisitionId });
      // Recipients can now belong to any Department role, so each notification
      // must open the messaging page of that recipient's own portal.
      const messagesPageFor = (roleSlugs) => {
        const roles = new Set(String(roleSlugs || '').split(',').filter(Boolean));
        if (roles.has('supervisor') || roles.has('requestor')) return '#/supervisor/Department%20Messages';
        if (roles.has('storekeeper')) return '#/stockkeeper/Messages';
        if (roles.has('approver')) return '#/hod/Messages';
        if (roles.has('finance')) return '#/finance/Messages';
        if (roles.has('petty_cash')) return '#/petty-cash/Messages';
        return '#/admin/Messages';
      };
      let recipientRolesByUser = new Map();
      if (isAnnouncement && recipients.length) {
        const [roleRows] = await connection.execute(
          `SELECT ur.user_id AS userId,
              GROUP_CONCAT(r.slug ORDER BY r.slug SEPARATOR ',') AS roleSlugs
             FROM user_roles ur JOIN roles r ON r.id = ur.role_id
            WHERE ur.user_id IN (${recipients.map(() => '?').join(',')})
            GROUP BY ur.user_id`,
          recipients
        );
        recipientRolesByUser = new Map(roleRows.map((row) => [Number(row.userId), row.roleSlugs]));
      }
      for (const userId of recipients) {
        const roleSlugs = recipientRolesByUser.get(Number(userId)) || participant?.roleSlugs || '';
        const link = isAnnouncement
          ? `${messagesPageFor(roleSlugs)}?message=${messageId}`
          : `${messagesPageFor(participant?.roleSlugs)}?userId=${req.user.id}&request=${requisitionId || ''}&message=${messageId}`;
        await createNotification(connection, userId, isAnnouncement ? 'Department announcement' : 'New message',
          `${req.user.name}: ${body || 'A document was attached.'}`, link, 'message');
      }
      return { status: 201, body: { id: messageId, message: isAnnouncement ? 'Announcement sent to your Department.' : 'Message sent.' } };
    }, res, next);
  } catch (error) { return next(error); }
});

router.patch('/messages/:id/read', allowRoles('supervisor', 'requestor'), async (req, res, next) => {
  const messageId = parseId(req.params.id);
  if (!messageId) return res.status(400).json({ message: 'Invalid message identifier.' });
  try {
    const [result] = await pool.execute(
      `UPDATE message_recipients SET is_read = TRUE, read_at = NOW()
       WHERE message_id = ? AND user_id = ?`,
      [messageId, req.user.id]
    );
    if (!result.affectedRows) return res.status(404).json({ message: 'Message not found.' });
    await pool.execute(
      `UPDATE notifications SET is_read = TRUE
        WHERE user_id = ? AND is_read = FALSE AND category = 'message'
          AND link LIKE CONCAT('%message=', ?)`,
      [req.user.id, messageId]
    );
    return res.json({ message: 'Message marked as read.' });
  } catch (error) { return next(error); }
});

router.get('/messages/attachments/:attachmentId', allowRoles('supervisor', 'requestor'), async (req, res, next) => {
  const attachmentId = parseId(req.params.attachmentId);
  if (!attachmentId) return res.status(400).json({ message: 'Invalid attachment identifier.' });
  try {
    const [rows] = await pool.execute(
      `SELECT ma.file_name AS fileName, ma.mime_type AS mimeType, ma.file_size AS fileSize,
        ma.file_data AS fileData, m.sender_id AS senderId, m.department_id AS departmentId, m.is_announcement AS isAnnouncement
       FROM message_attachments ma JOIN messages m ON m.id = ma.message_id
       WHERE ma.id = ? LIMIT 1`,
      [attachmentId]
    );
    const attachment = rows[0];
    if (!attachment) return res.status(404).json({ message: 'Attachment not found.' });
    const [readers] = await pool.execute(
      'SELECT user_id FROM message_recipients WHERE message_id = (SELECT message_id FROM message_attachments WHERE id = ?)',
      [attachmentId]
    );
    const assignedRoles = new Set(
      Array.isArray(req.user.roles) && req.user.roles.length ? req.user.roles : [req.user.role]
    );
    const allowed = attachment.senderId === req.user.id
      || readers.some((reader) => reader.user_id === req.user.id)
      || (assignedRoles.has('supervisor') && attachment.departmentId === parseId(req.user.departmentId));
    if (!allowed) return res.status(403).json({ message: 'You do not have access to this attachment.' });
    res.setHeader('Content-Type', attachment.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${String(attachment.fileName).replace(/["\r\n]/g, '_')}"`);
    res.setHeader('Content-Length', attachment.fileSize);
    return res.send(attachment.fileData);
  } catch (error) { return next(error); }
});

router.get('/supervisor/stock', strictSupervisor, async (req, res, next) => {
  try {
    const subStockIds = await loadSupervisorSubStockIds(pool, req.user.id, req.user.departmentId);
    const department = parseId(req.user.departmentId)
      ? await assignedDepartment(req, res)
      : null;
    if (parseId(req.user.departmentId) && !department) return;
    if (!subStockIds.length) {
      return res.json({
        department,
        items: [],
        categories: [],
        message: 'No Sub-Stock has been configured for your assigned Sub-Department yet.'
      });
    }
    const [rows] = await pool.execute(
      `SELECT i.id, i.sub_stock_id AS subStockId, s.name AS subStockName,
        s.code AS subStockCode, i.sku, i.name, i.category, NULL AS description,
        i.unit, i.quantity, i.reorder_level AS reorderLevel, i.storage_location AS storageLocation,
        i.unit_cost AS unitCost, i.updated_at AS updatedAt,
        (SELECT MAX(COALESCE(im.movement_at, im.created_at)) FROM inventory_movements im
          WHERE im.item_id = i.id AND im.sub_stock_id = i.sub_stock_id AND im.direction = 'In') AS lastStockInDate,
        (SELECT MAX(COALESCE(im.movement_at, im.created_at)) FROM inventory_movements im
          WHERE im.item_id = i.id AND im.sub_stock_id = i.sub_stock_id AND im.direction = 'Out') AS lastStockOutDate,
        COALESCE((SELECT SUM(im.quantity) FROM inventory_movements im
          WHERE im.item_id = i.id AND im.sub_stock_id = i.sub_stock_id
            AND im.movement_type = 'Issue'), 0) AS issuedQuantity,
        COALESCE((SELECT SUM(GREATEST(COALESCE(sri.accepted_quantity, sri.quantity) - sri.issued_quantity, 0))
          FROM store_request_items sri JOIN store_requests sr ON sr.id = sri.store_request_id
          WHERE sri.item_id = i.id AND sr.status = 'Approved'
            AND sr.stockkeeper_decision = 'Accepted'), 0) AS reservedQuantity,
        CASE WHEN i.quantity = 0 THEN 'Out of Stock'
          WHEN i.quantity <= i.reorder_level THEN 'Low Stock' ELSE 'Available' END AS stockStatus
       FROM items i JOIN sub_stocks s ON s.id = i.sub_stock_id
       WHERE i.sub_stock_id IN (${placeholderList(subStockIds)})
       ORDER BY i.category, i.name`,
      subStockIds
    );
    const search = text(req.query.search, 120).toLowerCase();
    const category = text(req.query.category, 100);
    const status = text(req.query.status, 30);
    let items = rows.map((row) => ({ ...row, issuedQuantity: Number(row.issuedQuantity) || 0, unitCost: Number(row.unitCost) }));
    if (search) items = items.filter((item) => `${item.sku} ${item.name} ${item.category} ${item.subStockName}`.toLowerCase().includes(search));
    if (category) items = items.filter((item) => item.category === category);
    if (status) items = items.filter((item) => item.stockStatus === status);
    return res.json({
      department,
      items,
      categories: [...new Set(rows.map((row) => row.category))].sort(),
      message: 'Read-only view of the existing Inventory module. Reserved quantities are not tracked in this system.'
    });
  } catch (error) { return next(error); }
});

router.post('/supervisor/stock/requests', strictSupervisor, async (req, res, next) => {
  const { input, error: validationError } = parseSupervisorStockRequest(req.body);
  if (validationError) return res.status(400).json({ message: validationError });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existingRows] = await connection.execute(
      `SELECT sr.id, sr.reference, sr.purpose, sr.destination, sr.request_comments,
          sri.item_id AS itemId, sri.quantity
         FROM store_requests sr
         JOIN store_request_items sri ON sri.store_request_id = sr.id
        WHERE sr.requester_id = ? AND sr.idempotency_key = ? FOR UPDATE`,
      [req.user.id, input.idempotencyKey]
    );
    if (existingRows[0]) {
      const previous = existingRows[0];
      const sameSubmission = Number(previous.itemId) === input.itemId
        && Number(previous.quantity) === input.quantity
        && previous.purpose === input.purpose
        && previous.destination === input.destination
        && (previous.request_comments || '') === input.comments;
      await connection.rollback();
      if (!sameSubmission) {
        return res.status(409).json({ message: 'This request key was already used for a different stock request.' });
      }
      return res.json({
        id: Number(previous.id), reference: previous.reference, duplicate: true,
        message: 'This stock request was already sent to the Stock Keeper.'
      });
    }

    const subStockIds = await loadSupervisorSubStockIds(connection, req.user.id, req.user.departmentId);
    if (!subStockIds.length) {
      await connection.rollback();
      return res.status(403).json({ message: 'No Sub-Stock is configured for your assigned Department.' });
    }
    const [items] = await connection.execute(
      `SELECT i.id, i.name, i.sku, i.unit, i.quantity, i.department_id AS departmentId,
          i.sub_stock_id AS subStockId, s.name AS subStockName, s.status AS subStockStatus
         FROM items i
         JOIN sub_stocks s ON s.id = i.sub_stock_id
        WHERE i.id = ? AND i.sub_stock_id IN (${placeholderList(subStockIds)})
        FOR UPDATE`,
      [input.itemId, ...subStockIds]
    );
    const item = items[0];
    if (!item || item.subStockStatus !== 'Active') {
      await connection.rollback();
      return res.status(404).json({ message: 'The selected item is not available in your authorized Sub-Stock.' });
    }
    const [[reserved]] = await connection.execute(
      `SELECT COALESCE(SUM(GREATEST(COALESCE(sri.accepted_quantity, sri.quantity) - sri.issued_quantity, 0)), 0) AS quantity
         FROM store_request_items sri
         JOIN store_requests sr ON sr.id = sri.store_request_id
        WHERE sri.item_id = ? AND sr.status = 'Approved'
          AND sr.stockkeeper_decision = 'Accepted'`,
      [input.itemId]
    );
    const availableQuantity = Math.max(0, Number(item.quantity) - Number(reserved.quantity || 0));
    if (input.quantity > availableQuantity) {
      await connection.rollback();
      return res.status(409).json({
        message: `Requested quantity exceeds the available quantity for ${item.name}. Available: ${availableQuantity} ${item.unit || 'unit'}.`
      });
    }

    const [stockkeepers] = await connection.execute(
      `SELECT DISTINCT u.id, u.name
         FROM sub_stock_assignments a
         JOIN users u ON u.id = a.user_id AND u.active = TRUE
        WHERE a.sub_stock_id = ? AND a.assignment_role = 'storekeeper'
          AND (u.role = 'storekeeper' OR EXISTS (
            SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
             WHERE ur.user_id = u.id AND r.slug = 'storekeeper'
          ))
        ORDER BY u.id`,
      [item.subStockId]
    );
    if (!stockkeepers.length) {
      await connection.rollback();
      return res.status(409).json({ message: `No active Stock Keeper is assigned to ${item.subStockName}.` });
    }

    const storeReference = `SR-${new Date().getUTCFullYear()}-${randomBytes(5).toString('hex').toUpperCase()}`;
    const [result] = await connection.execute(
      `INSERT INTO store_requests
        (reference, requester_id, department_id, purpose, destination, request_comments,
         idempotency_key, status, stockkeeper_decision, routed_by_supervisor, routed_at, submitted_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Approved', 'Pending', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP())`,
      [
        storeReference, req.user.id, req.user.departmentId || item.departmentId,
        input.purpose, input.destination, input.comments || null, input.idempotencyKey, req.user.id
      ]
    );
    const requestId = Number(result.insertId);
    await connection.execute(
      `INSERT INTO store_request_items
        (store_request_id, item_id, requested_item_name, requested_unit, quantity)
       VALUES (?, ?, ?, ?, ?)`,
      [requestId, item.id, item.name, item.unit || 'unit', input.quantity]
    );
    for (const stockkeeper of stockkeepers) {
      await connection.execute(
        'INSERT INTO store_request_assignments (store_request_id, user_id) VALUES (?, ?)',
        [requestId, stockkeeper.id]
      );
      await createNotification(
        connection, stockkeeper.id, 'Stock request from Supervisor',
        `${req.user.name} requested ${input.quantity} ${item.unit || 'unit'} of ${item.name} from ${item.subStockName}.`,
        `#/stockkeeper/Requests%20from%20Supervisors?request=${requestId}`, 'stock_request',
        { referenceType: 'store_request', referenceId: requestId, referenceLabel: storeReference }
      );
    }
    await writeAudit(connection, req.user.id, 'stock_request_submitted', 'store_request', requestId, {
      reference: storeReference, itemId: Number(item.id), itemName: item.name, sku: item.sku,
      subStockId: Number(item.subStockId), subStockName: item.subStockName,
      requestedQuantity: input.quantity, purpose: input.purpose,
      destination: input.destination, comments: input.comments || null
    }, { newStatus: 'Pending Review' });
    await notifyStockManagers(connection, {
      title: 'New stock request to monitor',
      body: `${storeReference} is awaiting Stock Keeper review for ${item.name} · ${item.subStockName}.`,
      link: '#/supervisor/Stock%20Management',
      metadata: { referenceType: 'store_request', referenceId: requestId, referenceLabel: storeReference }
    });
    await connection.commit();
    return res.status(201).json({
      id: requestId, reference: storeReference,
      message: `Stock request ${storeReference} sent to the assigned Stock Keeper.`
    });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(409).json({ message: 'This stock request was already submitted.' });
    }
    return next(error);
  } finally {
    connection.release();
  }
});

router.get('/supervisor/stock/requests', strictSupervisor, async (req, res, next) => {
  try {
    const [rows] = await pool.execute(
      `SELECT sr.id AS requestId, sr.reference, sr.purpose, sr.destination,
          sr.request_comments AS requestComments, sr.requester_response AS requesterResponse,
          sr.status AS requestStatus, sr.stockkeeper_decision AS stockkeeperDecision,
          sr.stockkeeper_comments AS stockkeeperComments, sr.rejection_reason AS rejectionReason,
          sr.stockkeeper_decision_at AS decisionAt, sr.submitted_at AS submittedAt,
          sr.routed_at AS routedAt, sr.issued_at AS completedAt,
          keeper.name AS stockkeeperName, sri.id AS storeRequestItemId,
          sri.item_id AS itemId, i.sku, COALESCE(i.name, sri.requested_item_name) AS itemName,
          COALESCE(i.unit, sri.requested_unit, 'unit') AS unit,
          sri.quantity AS requestedQuantity,
          COALESCE(sri.accepted_quantity,
            CASE WHEN sr.stockkeeper_decision = 'Accepted' THEN sri.quantity ELSE 0 END) AS acceptedQuantity,
          sri.issued_quantity AS issuedQuantity, s.name AS subStockName,
          i.quantity AS availableBalance
         FROM store_requests sr
         JOIN store_request_items sri ON sri.store_request_id = sr.id
         LEFT JOIN items i ON i.id = sri.item_id
         LEFT JOIN sub_stocks s ON s.id = i.sub_stock_id
         LEFT JOIN users keeper ON keeper.id = sr.stockkeeper_decision_by
        WHERE sr.requester_id = ? AND sr.requisition_id IS NULL
        ORDER BY sr.created_at DESC, sr.id DESC, sri.id`,
      [req.user.id]
    );
    if (!rows.length) return res.json({ requests: [] });
    const requestIds = [...new Set(rows.map((row) => Number(row.requestId)))];
    const [events] = await pool.execute(
      `SELECT a.id, a.entity_id AS requestId, a.action, a.details,
          a.previous_status AS previousStatus, a.new_status AS newStatus,
          a.created_at AS createdAt, u.name AS actor
         FROM audit_logs a
         LEFT JOIN users u ON u.id = a.user_id
        WHERE a.entity_type = 'store_request'
          AND a.entity_id IN (${placeholderList(requestIds)})
        ORDER BY a.created_at, a.id`,
      requestIds.map(String)
    );
    const historyByRequest = new Map(requestIds.map((id) => [id, []]));
    for (const event of events) {
      const requestId = Number(event.requestId);
      const entry = historyByRequest.get(requestId);
      if (entry) {
        let details = event.details;
        if (typeof details === 'string') {
          try { details = JSON.parse(details); } catch { details = {}; }
        }
        entry.push({ ...event, details: details || {} });
      }
    }
    const requestsById = new Map();
    for (const row of rows) {
      const id = Number(row.requestId);
      let request = requestsById.get(id);
      if (!request) {
        request = {
          ...row,
          id,
          lines: [],
          history: historyByRequest.get(id) || []
        };
        requestsById.set(id, request);
      }
      request.lines.push(row);
    }
    const requests = [...requestsById.values()].map((request) => {
      const totals = request.lines.reduce((result, line) => ({
        requestedQuantity: result.requestedQuantity + Number(line.requestedQuantity || 0),
        acceptedQuantity: result.acceptedQuantity + Number(line.acceptedQuantity || 0),
        issuedQuantity: result.issuedQuantity + Number(line.issuedQuantity || 0)
      }), { requestedQuantity: 0, acceptedQuantity: 0, issuedQuantity: 0 });
      return {
        ...request,
        ...totals,
        status: supervisorStockRequestStatus({ ...request, ...totals })
      };
    });
    return res.json({ requests });
  } catch (error) {
    return next(error);
  }
});

router.post('/supervisor/stock/requests/:id/clarification', strictSupervisor, async (req, res, next) => {
  const id = parseId(req.params.id);
  const response = text(req.body.response, 2000);
  if (!id) return res.status(400).json({ message: 'Invalid stock request identifier.' });
  if (!response) return res.status(400).json({ message: 'Enter a response to the Stock Keeper clarification.' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [requests] = await connection.execute(
      `SELECT id, reference FROM store_requests
        WHERE id = ? AND requester_id = ? AND requisition_id IS NULL
          AND stockkeeper_decision = 'Clarification'
        FOR UPDATE`,
      [id, req.user.id]
    );
    const request = requests[0];
    if (!request) {
      await connection.rollback();
      return res.status(409).json({ message: 'This request is not awaiting a clarification response.' });
    }
    await connection.execute(
      `UPDATE store_requests
          SET stockkeeper_decision = 'Pending', stockkeeper_viewed_at = NULL,
              requester_response = ?, status = 'Pending'
        WHERE id = ?`,
      [response, id]
    );
    await writeAudit(connection, req.user.id, 'stock_request_clarification_responded', 'store_request', id, {
      response
    }, { previousStatus: 'Returned for Clarification', newStatus: 'Pending Review' });
    const [stockkeepers] = await connection.execute(
      `SELECT DISTINCT u.id
         FROM store_request_assignments a
         JOIN users u ON u.id = a.user_id AND u.active = TRUE
         JOIN store_request_items sri ON sri.store_request_id = a.store_request_id
         JOIN items i ON i.id = sri.item_id
         JOIN sub_stock_assignments live_assignment
           ON live_assignment.sub_stock_id = i.sub_stock_id
          AND live_assignment.user_id = u.id
          AND live_assignment.assignment_role = 'storekeeper'
        WHERE a.store_request_id = ?`,
      [id]
    );
    for (const stockkeeper of stockkeepers) {
      await createNotification(
        connection, stockkeeper.id, 'Supervisor responded to stock clarification',
        `${request.reference} is ready for Stock Keeper review again.`,
        `#/stockkeeper/Requests%20from%20Supervisors?request=${id}`, 'stock_request',
        { referenceType: 'store_request', referenceId: id, referenceLabel: request.reference }
      );
    }
    await connection.commit();
    return res.json({ message: 'Clarification response sent to the assigned Stock Keeper.' });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});

router.get('/supervisor/stock/:id', strictSupervisor, async (req, res, next) => {
  try {
    if (parseId(req.user.departmentId) && !(await assignedDepartment(req, res))) return;
    const id = parseId(req.params.id);
    if (!id) return res.status(400).json({ message: 'Invalid stock item identifier.' });
    const subStockIds = await loadSupervisorSubStockIds(pool, req.user.id, req.user.departmentId);
    if (!subStockIds.length) return res.status(404).json({ message: 'No Sub-Stock is configured for your assigned Sub-Department.' });
    const [rows] = await pool.execute(
      `SELECT i.id, i.sub_stock_id AS subStockId, s.name AS subStockName,
        s.code AS subStockCode,
        i.sku, i.name, i.category, i.unit, i.quantity, i.reorder_level AS reorderLevel,
        i.unit_cost AS unitCost, i.updated_at AS updatedAt, d.name AS department,
        i.storage_location AS storageLocation,
        COALESCE((SELECT SUM(GREATEST(COALESCE(sri.accepted_quantity, sri.quantity) - sri.issued_quantity, 0))
          FROM store_request_items sri JOIN store_requests sr ON sr.id = sri.store_request_id
          WHERE sri.item_id = i.id AND sr.status = 'Approved'
            AND sr.stockkeeper_decision = 'Accepted'), 0) AS reservedQuantity,
        COALESCE((SELECT SUM(im.quantity) FROM inventory_movements im
          WHERE im.item_id = i.id AND im.sub_stock_id = i.sub_stock_id
            AND im.movement_type = 'Issue'), 0) AS issuedQuantity,
        CASE WHEN i.quantity = 0 THEN 'Out of Stock'
          WHEN i.quantity <= i.reorder_level THEN 'Low Stock' ELSE 'Available' END AS stockStatus
       FROM items i
       JOIN sub_stocks s ON s.id = i.sub_stock_id
       LEFT JOIN departments d ON d.id = i.department_id
       WHERE i.id = ? AND i.sub_stock_id IN (${placeholderList(subStockIds)}) LIMIT 1`,
      [id, ...subStockIds]
    );
    if (!rows[0]) return res.status(404).json({ message: 'Stock item not found for your Department.' });
    const [movements] = await pool.execute(
      `SELECT id, movement_type AS movementType, quantity, source, balance_after AS balanceAfter, created_at AS createdAt,
        (SELECT name FROM users WHERE users.id = inventory_movements.user_id) AS actor
       FROM inventory_movements WHERE item_id = ? AND sub_stock_id = ? ORDER BY created_at DESC, id DESC LIMIT 30`,
      [id, Number(rows[0].subStockId)]
    );
    return res.json({ item: rows[0], movements });
  } catch (error) { return next(error); }
});

export { PROCUREMENT_READY_STATUSES };
export default router;
