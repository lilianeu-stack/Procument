import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pool from '../config/db.js';
import { allowRoles, apiError, authenticate, enforceApiPermission } from '../middleware/auth.js';
import { createNotification, notifyRoles, writeAudit } from '../lib/events.js';
import {
  UNREAD_NOTIFICATION_SQL, VALID_NOTIFICATION_SQL, countUnreadEmails,
  markNotificationRead, markNotificationsRead
} from '../lib/notification-reads.js';
import { countUnreadMessages } from '../services/message-service.js';
import { countNotifications } from '../services/notification-service.js';
import { withPortalIdentity } from '../utils/roles.js';
import { loadAuthorization } from '../lib/authorization.js';
import { hasApiPermission, permissionsForApiRequest } from '../lib/route-permissions.js';
import { dateFilterClause, parseDateFilter } from '../utils/dates.js';
import { RECEIVED_STATUS_GROUPS } from '../utils/requisition-status.js';
import { REQUISITION_DISPLAY_SQL, requisitionDisplayReference } from '../utils/requisition-display.js';
import admin from './admin.js';
import auditor from './auditor.js';
import exportsRouter from './exports.js';
import stockkeeper from './stockkeeper.js';
import portal from './portal.js';
import inventoryWorkflows from './inventory-workflows.js';
import workflows from './workflows.js';
import supplier from './supplier.js';
import purchaseOrderApprovals from './purchase-order-approvals.js';
import emergencyPaymentApprovals from './emergency-payment-approvals.js';
import pettyCashPaymentConfirmations from './petty-cash-payment-confirmations.js';
import purchaseOrderPricing, { publicRouter as supplierPricingPublicRouter } from './purchase-order-pricing.js';
import emails from './emails.js';
import googleEmail, { googleEmailPublicRouter } from './google-email.js';
import messages from './messages.js';
import notifications from './notifications.js';
import requestResponse from './request-response.js';
import committeeReview from './committee-review.js';
import profile from './profile.js';
import payments from './payments.js';
import documentArchive from './document-archive.js';
import meetings from './meetings.js';
import stockManagement from './stock-management.js';
import { loadStockkeeperSubStockIds } from '../services/stockkeeper-scope.js';

const router = Router();
const procurementRoles = ['admin', 'procurement'];
const administratorDecisionRoles = ['admin'];
const storeRoles = ['admin', 'storekeeper'];
const COMMITTEE_EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const SUPPLIER_ADDRESS_FIELDS = ['city', 'district', 'sector', 'cell'];

function supplierAddressValues(body, existing = {}) {
  const fields = {};
  for (const field of SUPPLIER_ADDRESS_FIELDS) {
    const raw = body[field] === undefined ? existing[field] : body[field];
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      return { error: `${field[0].toUpperCase()}${field.slice(1)} must be text.` };
    }
    const value = String(raw || '').trim();
    if (value.length > 60) {
      return { error: `${field[0].toUpperCase()}${field.slice(1)} must be 60 characters or fewer.` };
    }
    fields[field] = value || null;
  }

  const parts = SUPPLIER_ADDRESS_FIELDS.map((field) => fields[field]).filter(Boolean);
  const rawAddress = body.address === undefined ? existing.address : body.address;
  if (rawAddress !== undefined && rawAddress !== null && typeof rawAddress !== 'string') {
    return { error: 'Address must be text.' };
  }
  const legacyAddress = String(rawAddress || '').trim();
  if (legacyAddress.length > 255) return { error: 'Address must be 255 characters or fewer.' };

  return {
    ...fields,
    address: parts.length ? parts.join(', ') : legacyAddress || null
  };
}

// Sidebar badge keys are the real page names used by the front-end navigation.
// Counts are returned only for pages the current role can actually open.
const SIDEBAR_PAGES = {
  receivedRequests: 'Requests Received from Departments',
  rfqs: 'RFQs',
  emailInbox: 'Email Inbox',
  purchaseOrders: 'Purchase orders',
  financePayments: 'Payment Requests',
  hodDepartmentRequests: 'Requests from Supervisors',
  pettyCashInstructions: 'Instructions',
  pettyCashEmergencyRequests: 'Emergency Requests',
  pettyCashPayments: 'Payment Records',
  supervisorApprovals: 'Approvals',
  supervisorRequests: 'Procurement Requests',
  requesterRequests: 'My Procurement Requests',
  messages: 'Messages',
  departmentMessages: 'Department Messages',
  notifications: 'Notifications',
  displayBeforeDelivery: 'Display before delivery',
  stockRequests: 'Requests from Supervisors',
  stockOverview: 'Stock Overview',
  stockIn: 'Stock In',
  pendingGrns: 'Pending GRNs',
  stockOut: 'Stock Out',
  inventoryReports: 'Inventory Reports',
  binCard: 'Bin Card'
};

function sidebarPagesForRole(role) {
  if (role === 'admin' || role === 'procurement') {
    return [
      SIDEBAR_PAGES.receivedRequests, SIDEBAR_PAGES.rfqs,
      SIDEBAR_PAGES.emailInbox, SIDEBAR_PAGES.messages, SIDEBAR_PAGES.purchaseOrders,
      SIDEBAR_PAGES.notifications
    ];
  }
  if (role === 'auditor') {
    return [
      SIDEBAR_PAGES.receivedRequests, SIDEBAR_PAGES.rfqs,
      SIDEBAR_PAGES.emailInbox, SIDEBAR_PAGES.purchaseOrders,
      SIDEBAR_PAGES.notifications
    ];
  }
  if (role === 'committee') {
    return [
      SIDEBAR_PAGES.rfqs, SIDEBAR_PAGES.messages,
      SIDEBAR_PAGES.notifications
    ];
  }

  if (role === 'finance') {
    return [
      SIDEBAR_PAGES.financePayments, 'All Documents', 'Reports',
      SIDEBAR_PAGES.messages, SIDEBAR_PAGES.notifications
    ];
  }
  if (role === 'approver') return [
    SIDEBAR_PAGES.hodDepartmentRequests, SIDEBAR_PAGES.financePayments,
    SIDEBAR_PAGES.messages, SIDEBAR_PAGES.notifications
  ];
  if (role === 'petty_cash') return [
    SIDEBAR_PAGES.pettyCashInstructions, SIDEBAR_PAGES.pettyCashEmergencyRequests, SIDEBAR_PAGES.pettyCashPayments,
    'Ledger', 'Reports', 'All Documents', SIDEBAR_PAGES.messages, SIDEBAR_PAGES.notifications
  ];
  if (role === 'supervisor') {
    return [
      SIDEBAR_PAGES.supervisorApprovals, SIDEBAR_PAGES.supervisorRequests,
      SIDEBAR_PAGES.requesterRequests, SIDEBAR_PAGES.stockOverview,
      SIDEBAR_PAGES.departmentMessages, SIDEBAR_PAGES.notifications
    ];
  }
  if (role === 'requestor') {
    // Legacy accounts still resolve to the Supervisor portal pages.
    return [SIDEBAR_PAGES.requesterRequests, SIDEBAR_PAGES.departmentMessages, SIDEBAR_PAGES.notifications];
  }
  if (role === 'storekeeper') {
    return [
      SIDEBAR_PAGES.stockRequests, SIDEBAR_PAGES.stockOverview, SIDEBAR_PAGES.stockIn,
      SIDEBAR_PAGES.pendingGrns, SIDEBAR_PAGES.stockOut, SIDEBAR_PAGES.inventoryReports, SIDEBAR_PAGES.messages,
      SIDEBAR_PAGES.notifications, SIDEBAR_PAGES.displayBeforeDelivery, SIDEBAR_PAGES.binCard
    ];
  }
  return [];
}

function sidebarPagesForUser(user) {
  const assignedRoles = Array.isArray(user.roles) && user.roles.length ? user.roles : [user.role];
  const roles = new Set(assignedRoles);
  return [...new Set([...roles].flatMap(sidebarPagesForRole))];
}

function sidebarPagePermissions(page, role) {
  const all = (action, subject) => ({ action, subject, scope: 'all' });
  const own = (action, subject) => ({ action, subject, scope: 'own' });
  if ([SIDEBAR_PAGES.messages, SIDEBAR_PAGES.departmentMessages].includes(page)) {
    return [own('read', 'Message')];
  }
  if (page === SIDEBAR_PAGES.notifications) return [own('read', 'Notification')];
  if (page === SIDEBAR_PAGES.receivedRequests) {
    return [all('review', 'ProcurementRequest')];
  }
  if (page === SIDEBAR_PAGES.supervisorApprovals
    || page === SIDEBAR_PAGES.supervisorRequests) {
    return [all('review', 'Requisition')];
  }
  if (page === SIDEBAR_PAGES.hodDepartmentRequests) {
    return [all('review', 'Requisition'), all('read', 'Inventory')];
  }
  if (page === SIDEBAR_PAGES.rfqs) return [all('manage', 'RFQ'), all('review', 'Quotation')];
  if (page === SIDEBAR_PAGES.emailInbox) return [all('manage', 'RFQ')];
  if (page === SIDEBAR_PAGES.purchaseOrders) return [all('manage', 'PurchaseOrder')];
  if (page === SIDEBAR_PAGES.pettyCashEmergencyRequests) {
    return [all('read', 'EmergencyPayment')];
  }
  if (page === SIDEBAR_PAGES.financePayments
    || page === SIDEBAR_PAGES.pettyCashInstructions
    || page === SIDEBAR_PAGES.pettyCashPayments
    || ['All Documents', 'Reports', 'Ledger'].includes(page)) {
    return [all('read', 'Payment')];
  }
  if (page === SIDEBAR_PAGES.requesterRequests) {
    return [own('read', 'Requisition')];
  }
  if ([SIDEBAR_PAGES.displayBeforeDelivery,
    SIDEBAR_PAGES.stockOverview, SIDEBAR_PAGES.stockIn, SIDEBAR_PAGES.pendingGrns, SIDEBAR_PAGES.stockOut,
    SIDEBAR_PAGES.inventoryReports, SIDEBAR_PAGES.binCard].includes(page)) {
    return [all('read', 'Inventory')];
  }
  return [];
}

// A page only clears notifications that actually belong to that module. Private
// message notifications are never cleared by a plain module/page load.
const MODULE_NOTIFICATION_CONDITIONS = {
  [SIDEBAR_PAGES.receivedRequests]: `(n.link LIKE '#/admin/Requests%' OR n.link LIKE '#/admin/Requests%20Received%')`,
  [SIDEBAR_PAGES.rfqs]: `n.link LIKE '#/admin/RFQs%'`,
  [SIDEBAR_PAGES.emailInbox]: `(n.link LIKE '#/admin/Email%20Inbox%' OR n.link LIKE '#/admin/Email Inbox%')`,
  [SIDEBAR_PAGES.purchaseOrders]: `(n.link LIKE '/purchase-orders/%' OR n.link LIKE '#/admin/Purchase%20orders%' OR n.link LIKE '#/admin/Purchase orders%')`,
  [SIDEBAR_PAGES.supervisorApprovals]: `n.link LIKE '#/supervisor/Approvals%'`,
  [SIDEBAR_PAGES.supervisorRequests]: `(n.link LIKE '#/supervisor/Procurement%20Requests%' OR n.link LIKE '#/supervisor/Procurement Requests%')`,
  [SIDEBAR_PAGES.requesterRequests]: `(n.link LIKE '#/supervisor/My%20Procurement%20Requests%'
    OR n.link LIKE '#/supervisor/My Procurement Requests%'
    OR n.link LIKE '#/requester/My%20Procurement%20Requests%'
    OR n.link LIKE '#/requester/My Procurement Requests%'
    OR (n.link LIKE '#/supervisor/Department%20Messages%request=%' AND n.link NOT LIKE '%message=%')
    OR (n.link LIKE '#/requester/Messages%request=%' AND n.link NOT LIKE '%message=%'))`,
  [SIDEBAR_PAGES.stockRequests]: `(n.link LIKE '#/stockkeeper/Requests%20from%20Supervisors%'
    OR n.link LIKE '#/stockkeeper/Requests%20to%20Issue%')`,
  [SIDEBAR_PAGES.stockOverview]: `(n.link LIKE '#/stockkeeper/Stock%20Overview%'
    OR n.link LIKE '#/supervisor/Stock%20Overview%')`,
  [SIDEBAR_PAGES.stockIn]: `n.link LIKE '#/stockkeeper/Stock%20In%'`,
  [SIDEBAR_PAGES.pendingGrns]: `n.link LIKE '#/stockkeeper/Pending%20GRNs%'`,
  [SIDEBAR_PAGES.stockOut]: `n.link LIKE '#/stockkeeper/Stock%20Out%'`,
  [SIDEBAR_PAGES.displayBeforeDelivery]: `n.link LIKE '#/stockkeeper/Display%20before%20delivery%'`,
  [SIDEBAR_PAGES.inventoryReports]: `n.link LIKE '#/stockkeeper/Inventory%20Reports%'`,
  [SIDEBAR_PAGES.binCard]: `n.link LIKE '#/stockkeeper/Bin%20Card%'`,
  [SIDEBAR_PAGES.financePayments]: `(n.link LIKE '#/finance/Payment%20Requests%' OR n.link LIKE '#/finance/Payment Requests%'
    OR n.link LIKE '#/hod/Payment%20Requests%' OR n.link LIKE '#/hod/Payment Requests%')`,
  [SIDEBAR_PAGES.pettyCashInstructions]: `n.link LIKE '#/petty-cash/Instructions%'`,
  [SIDEBAR_PAGES.pettyCashPayments]: `n.link LIKE '#/petty-cash/Payment%20Records%'`,
  'All Documents': `(n.link LIKE '#/finance/All%20Documents%' OR n.link LIKE '#/petty-cash/All%20Documents%')`,
  Reports: `(n.link LIKE '#/finance/Reports%' OR n.link LIKE '#/petty-cash/Reports%')`,
  Ledger: `n.link LIKE '#/petty-cash/Ledger%'`,
  [SIDEBAR_PAGES.notifications]: `(COALESCE(n.category, '') <> 'message' AND (n.link IS NULL OR n.link NOT LIKE '%message=%'))`
};
const HOD_REQUESTS_NOTIFICATION_CONDITION = `(n.link LIKE '#/hod/Requests%20from%20Supervisors%'
  OR n.link LIKE '#/hod/Requests from Supervisors%'
  OR n.link LIKE '#/hod/Department%20Requests%'
  OR n.link LIKE '#/hod/Department Requests%')`;

router.post('/auth/login', async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const password = String(req.body.password || '');
    if (!email || !password) return res.status(400).json({ message: 'Email and password are required.' });
    const [rows] = await pool.execute(
      `SELECT u.id, u.name, u.email, u.phone, u.password_hash, u.role, u.active,
        u.department_id AS departmentId, d.name AS department,
        u.created_at AS createdAt, u.last_login_at AS lastLoginAt,
        u.profile_photo AS profilePhoto
       FROM users u LEFT JOIN departments d ON d.id = u.department_id
       WHERE u.email = ? AND u.active = TRUE LIMIT 1`,
      [email]
    );
    const account = rows[0];
    if (!account || !(await bcrypt.compare(password, account.password_hash))) {
      return res.status(401).json({ message: 'Email or password is incorrect.' });
    }
    // Never expose the stored hash to the client.
    const { password_hash: _passwordHash, ...safeAccount } = account;
    const authorization = await loadAuthorization(pool, account.id, account.role);
    const user = withPortalIdentity({ ...safeAccount, ...authorization });
    if (!user.portal) {
      return next(apiError(403, 'Your role does not have an assigned portal. Contact an administrator.', 'FORBIDDEN'));
    }
    // Only the account ID identifies the session. Role and Department are
    // resolved from the database on every request, so stale claims cannot grant access.
    const token = jwt.sign({ id: user.id }, process.env.JWT_SECRET, { expiresIn: '8h' });
    // Account activity is audit metadata, not login input. Record it from the
    // server clock in UTC after credentials have been verified successfully.
    await pool.execute('UPDATE users SET last_login_at = UTC_TIMESTAMP() WHERE id = ?', [user.id]);
    return res.json({ token, user });
  } catch (error) {
    return next(error);
  }
});

// Token-gated Supplier quotation links and provider delivery webhooks must be
// reachable without a staff session. They are mounted before authenticate().
router.use(googleEmailPublicRouter);
router.use(supplier);
router.use(requestResponse);
router.use(committeeReview);
// Token-gated Purchase Order review links. They are public URLs but require the
// intended registered account before any decision can be recorded.
router.use(purchaseOrderApprovals);
router.use(emergencyPaymentApprovals);
// Petty Cash disbursements stay pending until the recipient uses this signed
// form. It is public, but the token is hashed at rest and never reused.
router.use(pettyCashPaymentConfirmations);
// Token-gated supplier pricing links are public URLs; the 256-bit token is the
// only credential and is looked up as a hash.
router.use(supplierPricingPublicRouter);

router.use(authenticate);
router.use(enforceApiPermission);

router.get('/auth/me', (req, res) => res.json({ user: req.user }));

// One grouped request supplies every sidebar badge. Message counts come from
// per-recipient read state; notification counts come from the notification rows
// addressed to this user (or broadcast to everyone). Message notifications are
// excluded from the generic Notifications count because the message badge
// already represents the same unread conversation/announcement.
router.get('/sidebar-counts', async (req, res, next) => {
  try {
    const userId = req.user.id;
    const [messageUnread, notificationCounts] = await Promise.all([
      countUnreadMessages(pool, userId),
      countNotifications(pool, userId)
    ]);
    const [[notificationRow]] = await pool.execute(
      `SELECT
         COALESCE(SUM(CASE WHEN COALESCE(n.category, '') <> 'message'
           AND (n.link IS NULL OR (
             n.link NOT LIKE '#/requester/Messages%'
             AND n.link NOT LIKE '#/supervisor/Department%20Messages%'
             AND n.link NOT LIKE '#/supervisor/Department Messages%'
             AND n.link NOT LIKE '#/stockkeeper/Display%20before%20delivery%'
             AND n.link NOT LIKE '#/stockkeeper/Pending%20GRNs%'
             AND n.link NOT LIKE '%message=%'
           ))
         THEN 1 ELSE 0 END), 0) AS general,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/admin/Requests%' THEN 1 ELSE 0 END), 0) AS receivedRequests,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/admin/RFQs%' THEN 1 ELSE 0 END), 0) AS rfqs,
         COALESCE(SUM(CASE WHEN n.link LIKE '/purchase-orders/%'
           OR n.link LIKE '#/admin/Purchase%20orders%'
           OR n.link LIKE '#/admin/Purchase orders%' THEN 1 ELSE 0 END), 0) AS purchaseOrders,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/finance/Payment%20Requests%'
           OR n.link LIKE '#/finance/Payment Requests%' OR n.link LIKE '#/hod/Payment%20Requests%'
           OR n.link LIKE '#/hod/Payment Requests%' THEN 1 ELSE 0 END), 0) AS financePayments,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/hod/Requests%20from%20Supervisors%'
           OR n.link LIKE '#/hod/Requests from Supervisors%'
           OR n.link LIKE '#/hod/Department%20Requests%'
           OR n.link LIKE '#/hod/Department Requests%' THEN 1 ELSE 0 END), 0) AS hodDepartmentRequests,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/petty-cash/Instructions%' THEN 1 ELSE 0 END), 0) AS pettyCashInstructions,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/petty-cash/Payment%20Records%' THEN 1 ELSE 0 END), 0) AS pettyCashPayments,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/supervisor/Approvals%' THEN 1 ELSE 0 END), 0) AS approvals,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/supervisor/Procurement%20Requests%'
           OR n.link LIKE '#/supervisor/Procurement Requests%' THEN 1 ELSE 0 END), 0) AS supervisorRequests,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/supervisor/My%20Procurement%20Requests%'
           OR n.link LIKE '#/supervisor/My Procurement Requests%'
           OR n.link LIKE '#/requester/My%20Procurement%20Requests%'
           OR n.link LIKE '#/requester/My Procurement Requests%' THEN 1 ELSE 0 END), 0) AS requesterRequests,
         COALESCE(SUM(CASE WHEN (n.link LIKE '#/supervisor/Department%20Messages%request=%'
           OR n.link LIKE '#/requester/Messages%request=%')
           AND n.link NOT LIKE '%message=%'
           THEN 1 ELSE 0 END), 0) AS requesterRequestMessages,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/stockkeeper/Display%20before%20delivery%' THEN 1 ELSE 0 END), 0) AS displayBeforeDelivery,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/stockkeeper/Requests%20from%20Supervisors%'
           OR n.link LIKE '#/stockkeeper/Requests%20to%20Issue%' THEN 1 ELSE 0 END), 0) AS stockRequests,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/stockkeeper/Stock%20Overview%'
           OR n.link LIKE '#/supervisor/Stock%20Overview%' THEN 1 ELSE 0 END), 0) AS stockOverview,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/stockkeeper/Stock%20In%' THEN 1 ELSE 0 END), 0) AS stockIn,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/stockkeeper/Pending%20GRNs%' THEN 1 ELSE 0 END), 0) AS pendingGrns,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/stockkeeper/Stock%20Out%' THEN 1 ELSE 0 END), 0) AS stockOut,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/stockkeeper/Inventory%20Reports%' THEN 1 ELSE 0 END), 0) AS inventoryReports,
         COALESCE(SUM(CASE WHEN n.link LIKE '#/stockkeeper/Bin%20Card%' THEN 1 ELSE 0 END), 0) AS binCard
       FROM notifications n
       WHERE ${UNREAD_NOTIFICATION_SQL} AND ${VALID_NOTIFICATION_SQL}
        AND (n.user_id = ? OR n.user_id IS NULL)`,
      [userId, userId]
    );
    const unreadEmails = await countUnreadEmails(pool, userId);

    const unreadMessages = messageUnread;
    const generalNotifications = Number(notificationRow?.general) || 0;
    const allCounts = {
      [SIDEBAR_PAGES.messages]: unreadMessages,
      [SIDEBAR_PAGES.departmentMessages]: unreadMessages,
      [SIDEBAR_PAGES.notifications]: generalNotifications,
      [SIDEBAR_PAGES.receivedRequests]: Number(notificationRow?.receivedRequests) || 0,
      [SIDEBAR_PAGES.rfqs]: Number(notificationRow?.rfqs) || 0,
      [SIDEBAR_PAGES.emailInbox]: unreadEmails,
      [SIDEBAR_PAGES.purchaseOrders]: Number(notificationRow?.purchaseOrders) || 0,
      [SIDEBAR_PAGES.financePayments]: Number(notificationRow?.financePayments) || 0,
      [SIDEBAR_PAGES.hodDepartmentRequests]: Number(notificationRow?.hodDepartmentRequests) || 0,
      [SIDEBAR_PAGES.pettyCashInstructions]: Number(notificationRow?.pettyCashInstructions) || 0,
      [SIDEBAR_PAGES.pettyCashPayments]: Number(notificationRow?.pettyCashPayments) || 0,
      [SIDEBAR_PAGES.supervisorApprovals]: Number(notificationRow?.approvals) || 0,
      [SIDEBAR_PAGES.supervisorRequests]: Number(notificationRow?.supervisorRequests) || 0,
      [SIDEBAR_PAGES.requesterRequests]: (Number(notificationRow?.requesterRequests) || 0)
        + (Number(notificationRow?.requesterRequestMessages) || 0),
      [SIDEBAR_PAGES.displayBeforeDelivery]: Number(notificationRow?.displayBeforeDelivery) || 0,
      [SIDEBAR_PAGES.stockRequests]: Number(notificationRow?.stockRequests) || 0,
      [SIDEBAR_PAGES.stockOverview]: Number(notificationRow?.stockOverview) || 0,
      [SIDEBAR_PAGES.stockIn]: Number(notificationRow?.stockIn) || 0,
      [SIDEBAR_PAGES.pendingGrns]: Number(notificationRow?.pendingGrns) || 0,
      [SIDEBAR_PAGES.stockOut]: Number(notificationRow?.stockOut) || 0,
      [SIDEBAR_PAGES.inventoryReports]: Number(notificationRow?.inventoryReports) || 0,
      [SIDEBAR_PAGES.binCard]: Number(notificationRow?.binCard) || 0
    };
    const counts = {};
    for (const page of sidebarPagesForUser(req.user)) {
      const requirements = sidebarPagePermissions(page, req.user.role);
      if (!hasApiPermission(req.user.permissions, requirements)) continue;
      const assignedRoles = Array.isArray(req.user.roles) && req.user.roles.length
        ? req.user.roles : [req.user.role];
      const count = assignedRoles.includes('approver') && page === SIDEBAR_PAGES.hodDepartmentRequests
        ? Number(notificationRow?.hodDepartmentRequests) || 0
        : allCounts[page] || 0;
      counts[page] = count;
    }
    // The navbar bell counts every unread notice, including private messages;
    // the Notifications sidebar badge intentionally excludes message notices
    // because the separate Messages badge represents those conversations.
    if (hasApiPermission(req.user.permissions, sidebarPagePermissions(SIDEBAR_PAGES.notifications, req.user.role))) {
      counts.notificationUnread = notificationCounts.unread;
      counts.notificationCounts = notificationCounts;
    }
    return res.json({ counts });
  } catch (error) { return next(error); }
});

// Called only after a module page has loaded its own data successfully. The
// page name and module grant are validated, so a user cannot clear another
// portal's module or a private-message badge by guessing a page name.
router.patch('/notifications/read-module', async (req, res, next) => {
  try {
    const page = String(req.body?.page || '');
    // This is a best-effort badge cleanup after a page loads. It must never
    // surface a console error: if the module is not available to this user,
    // there is simply nothing to clear. Returning a successful no-op also
    // avoids leaking whether another portal has a module with that name.
    if (!sidebarPagesForUser(req.user).includes(page)) {
      return res.json({ updated: 0, ids: [] });
    }
    if (!hasApiPermission(req.user.permissions, sidebarPagePermissions(page, req.user.role))) {
      return res.json({ updated: 0, ids: [] });
    }
    const assignedRoles = Array.isArray(req.user.roles) && req.user.roles.length
      ? req.user.roles : [req.user.role];
    const condition = assignedRoles.includes('approver') && page === SIDEBAR_PAGES.hodDepartmentRequests
      ? HOD_REQUESTS_NOTIFICATION_CONDITION
      : MODULE_NOTIFICATION_CONDITIONS[page];
    if (!condition) {
      return res.json({ updated: 0, ids: [] });
    }
    const ids = await markNotificationsRead(pool, req.user.id, condition);
    return res.json({ updated: ids.length, ids });
  } catch (error) { return next(error); }
});

// Explicit "mark all" action on the Notifications pages. It deliberately keeps
// message-category notifications unread: opening a notification list is not the
// same as opening a private message.
router.patch('/notifications/read-all', async (req, res, next) => {
  try {
    const condition = MODULE_NOTIFICATION_CONDITIONS[SIDEBAR_PAGES.notifications];
    const ids = await markNotificationsRead(pool, req.user.id, condition);
    return res.json({ updated: ids.length, ids });
  } catch (error) { return next(error); }
});

// Personal Profile and the shared messaging API are available to their
// authorized roles before the portal allow-lists below. Conversation privacy
// is enforced inside the messaging service, not by the shell's route list.
router.use('/profile', profile);
router.use('/messages', messages);
router.use('/meetings', meetings);
router.use('/notifications', notifications);
router.use(documentArchive);

// Portal boundaries are evaluated against every assigned role. Permission
// middleware still guards the requested feature; this only blocks unrelated
// legacy routes for accounts whose assigned roles have isolated workspaces.
router.use((req, res, next) => {
  const assignedRoles = Array.isArray(req.user.roles) && req.user.roles.length
    ? req.user.roles : [req.user.role];
  const roles = new Set(assignedRoles);
  if (['admin', 'procurement'].some((role) => roles.has(role))) return next();
  const isolatedRoles = ['finance', 'approver', 'petty_cash', 'storekeeper', 'supervisor', 'requestor', 'committee', 'auditor'];
  if (!isolatedRoles.some((role) => roles.has(role))) return next();
  const canApprovePayments = Array.isArray(req.user.permissions)
    && req.user.permissions.some((permission) =>
      permission.action === 'approve' && permission.subject === 'Payment' && !permission.ownUserOnly
    );
  const approvalFinanceRoute = canApprovePayments && (
    req.method === 'GET' && (
      req.path === '/payments/finance/summary'
      || req.path === '/payments/finance/requests'
      || /^\/payments\/finance\/requests\/\d+$/.test(req.path)
      || /^\/payments\/finance\/requests\/\d+\/source-documents\/\d+$/.test(req.path)
    )
    || req.method === 'POST'
      && /^\/payments\/finance\/requests\/\d+\/(decision|payment-method|forward)$/.test(req.path)
  );
  const financePackageReadRoute = req.method === 'GET' && (
    req.path === '/goods-receipts/finance-packages'
    || /^\/goods-receipts\/finance-package\/\d+(?:\/document\/[A-Za-z0-9_-]+|\/uploaded\/\d+)?$/.test(req.path)
  );
  const userManagementRoute = ['/admin/users', '/admin/rbac/users', '/admin/departments']
    .some((prefix) => req.path === prefix || req.path.startsWith(`${prefix}/`));
  if (userManagementRoute && req.permissionAuthorized) return next();
  // Auditor access is permission-driven across the Admin workspace. The
  // permission middleware has already authorized this request when set.
  if (roles.has('auditor') && req.permissionAuthorized) return next();

  // Permissions an administrator added to a role (or granted directly) open
  // their matching API routes even when the account's primary role belongs to
  // another portal. Baseline role permissions stay inside their own portal.
  const addedPermissions = (req.user.permissions || []).filter((permission) =>
    permission.addedByAdmin
  );
  const addedPermissionAuthorized = addedPermissions.length > 0
    && hasApiPermission(addedPermissions, permissionsForApiRequest(req.method, req.path));
  const allowed = addedPermissionAuthorized
    || req.path === '/auth/me'
    || req.path === '/sidebar-counts'
    || req.path === '/profile' || req.path.startsWith('/profile/')
    || req.path === '/notifications' || req.path.startsWith('/notifications/')
    || req.path === '/messages' || req.path.startsWith('/messages/')
    || req.path === '/portal/session'
    || req.path === '/documents/archive' || req.path.startsWith('/documents/archive/')
    || req.path === '/exports' || req.path.startsWith('/exports/')
    || roles.has('auditor') && (req.path === '/auditor/audit-logs' || req.path.startsWith('/auditor/audit-logs/'))
    || roles.has('committee') && (req.path === '/rfqs' || req.path.startsWith('/rfqs/')
      || req.path === '/committee-recommendations' || req.path.startsWith('/committee-recommendations/')
      || req.path.startsWith('/purchase-order-pricing/requests/'))
    || (roles.has('supervisor') || roles.has('requestor'))
      && (req.path.startsWith('/portal/supervisor/') || req.path.startsWith('/portal/requester/'))
    || (roles.has('approver') || roles.has('reviewer'))
      && req.path.startsWith('/portal/supervisor/stock')
    || roles.has('storekeeper') && req.path.startsWith('/portal/stockkeeper/')
    || roles.has('approver') && req.path.startsWith('/portal/hod/')
    || roles.has('finance') && req.path.startsWith('/portal/finance/')
    || roles.has('petty_cash') && req.path.startsWith('/portal/petty-cash/')
    || (roles.has('finance') || roles.has('approver') || roles.has('petty_cash'))
      && req.path.startsWith('/payments/')
    || approvalFinanceRoute
    || roles.has('finance') && financePackageReadRoute
    || (roles.has('supervisor') || roles.has('requestor'))
      && (req.path === '/portal/department' || req.path.startsWith('/portal/department/')
        || req.path === '/portal/requisitions' || req.path.startsWith('/portal/requisitions/')
        || req.path === '/portal/messages' || req.path.startsWith('/portal/messages/'));
  if (allowed) return next();
  return next(apiError(403, 'This area is not available in your portal.', 'FORBIDDEN'));
});

router.use('/portal/stockkeeper', stockkeeper);
router.use('/payments', payments);
router.use('/portal', portal);
router.use('/exports', exportsRouter);

router.get('/dashboard', async (req, res, next) => {
  try {
    const assignedRoles = Array.isArray(req.user.roles) && req.user.roles.length
      ? req.user.roles : [req.user.role];
    const quotationActivity = assignedRoles.some((role) => ['admin', 'procurement'].includes(role))
      ? `UNION ALL
         SELECT CONCAT('quotation-', response.id) AS id, 'quotation' AS kind,
           'submitted' AS action, p.reference AS reference, response.status AS status,
           response.supplier_name AS actor, response.submitted_at AS createdAt,
           NULL AS itemName, NULL AS quantity
          FROM purchase_order_pricing_responses response
          JOIN purchase_orders p ON p.id = response.purchase_order_id
         WHERE response.status = 'Submitted' AND response.submitted_at IS NOT NULL`
      : '';
    const [
      [requestStatusRows],
      [purchaseOrderStatusRows],
      [[inventoryStats]],
      [[stockStats]],
      [[supplierStats]],
      [recent],
      [recentPurchaseOrders],
      [recentSuppliers],
      [monthlyActivityRows],
      [recentActivities]
    ] = await Promise.all([
      pool.query('SELECT status, COUNT(*) AS statusCount FROM requisitions GROUP BY status'),
      pool.query('SELECT status, COUNT(*) AS statusCount FROM purchase_orders GROUP BY status'),
      pool.query(
        `SELECT COUNT(*) AS items, COALESCE(SUM(quantity <= reorder_level), 0) AS lowStock,
          COALESCE(SUM(quantity), 0) AS available
         FROM items`
      ),
      pool.query(
        `SELECT COALESCE(SUM(CASE WHEN direction = 'In' THEN quantity ELSE 0 END), 0) AS totalStockIn,
          COALESCE(SUM(CASE WHEN direction = 'Out' THEN quantity ELSE 0 END), 0) AS totalStockOut
         FROM inventory_movements`
      ),
      pool.query(
        `SELECT COUNT(*) AS total,
          COALESCE(SUM(status = 'Active'), 0) AS active,
          COALESCE(SUM(status = 'Inactive'), 0) AS inactive
         FROM suppliers`
      ),
      pool.query(
        `SELECT r.id, r.reference, r.status, r.created_at AS createdAt, u.name AS requester,
          d.name AS department
         FROM requisitions r
         JOIN users u ON u.id = r.requester_id
         LEFT JOIN departments d ON d.id = r.department_id
         ORDER BY r.created_at DESC LIMIT 6`
      ),
      pool.query(
        `SELECT p.id, p.reference, p.status, p.created_at AS createdAt, p.total,
          s.name AS supplier, r.id AS requisitionId, r.reference AS requisition
         FROM purchase_orders p
         LEFT JOIN suppliers s ON s.id = p.supplier_id
         LEFT JOIN rfqs f ON f.id = p.rfq_id
         LEFT JOIN requisitions r ON r.id = f.requisition_id
         ORDER BY p.created_at DESC LIMIT 6`
      ),
      pool.query(
        `SELECT id, name, status, created_at AS createdAt
         FROM suppliers ORDER BY created_at DESC, id DESC LIMIT 5`
      ),
      pool.query(
        `SELECT monthKey, SUM(requestCount) AS requests, SUM(purchaseOrderCount) AS purchaseOrders
         FROM (
           SELECT DATE_FORMAT(r.created_at, '%Y-%m') AS monthKey, COUNT(*) AS requestCount, 0 AS purchaseOrderCount
           FROM requisitions r
           WHERE r.created_at >= DATE_FORMAT(DATE_SUB(UTC_DATE(), INTERVAL 5 MONTH), '%Y-%m-01')
           GROUP BY monthKey
           UNION ALL
           SELECT DATE_FORMAT(p.created_at, '%Y-%m') AS monthKey, 0 AS requestCount, COUNT(*) AS purchaseOrderCount
           FROM purchase_orders p
           WHERE p.created_at >= DATE_FORMAT(DATE_SUB(UTC_DATE(), INTERVAL 5 MONTH), '%Y-%m-01')
           GROUP BY monthKey
         ) activity
         GROUP BY monthKey ORDER BY monthKey`
      ),
      pool.query(
        `SELECT CONCAT('request-', activity.id) AS id, 'request' AS kind,
          activity.action, r.reference AS reference, COALESCE(activity.new_status, r.status) AS status,
          u.name AS actor, activity.created_at AS createdAt, NULL AS itemName, NULL AS quantity
         FROM requisition_activity activity
         JOIN requisitions r ON r.id = activity.requisition_id
         LEFT JOIN users u ON u.id = activity.user_id
         UNION ALL
         SELECT CONCAT('purchase-order-', audit.id) AS id, 'purchase-order' AS kind,
          audit.action,
          COALESCE(JSON_UNQUOTE(JSON_EXTRACT(audit.details, '$.reference')), audit.entity_id) AS reference,
          COALESCE(audit.new_status, audit.previous_status) AS status,
          u.name AS actor, audit.created_at AS createdAt, NULL AS itemName, NULL AS quantity
         FROM audit_logs audit
         LEFT JOIN users u ON u.id = audit.user_id
         WHERE audit.entity_type = 'purchase_order'
           AND audit.action IN ('created', 'approved', 'rejected')
         UNION ALL
         SELECT CONCAT('stock-', movement.id) AS id, 'stock' AS kind,
          movement.direction AS action, movement.reference_no AS reference,
          movement.movement_type AS status, u.name AS actor,
          COALESCE(movement.movement_at, movement.created_at) AS createdAt,
          item.name AS itemName, movement.quantity AS quantity
         FROM inventory_movements movement
         JOIN items item ON item.id = movement.item_id
         LEFT JOIN users u ON u.id = movement.user_id
         ${quotationActivity}
         ORDER BY createdAt DESC LIMIT 10`
      )
    ]);

    const requestStatuses = requestStatusRows.map((row) => ({
      status: row.status,
      count: Number(row.statusCount)
    }));
    const purchaseOrderStatuses = purchaseOrderStatusRows.map((row) => ({
      status: row.status,
      count: Number(row.statusCount)
    }));
    const countStatuses = (rows, statuses) => rows
      .filter((row) => statuses.includes(row.status))
      .reduce((total, row) => total + row.count, 0);
    const requisitions = {
      total: requestStatuses.reduce((total, row) => total + row.count, 0),
      pending: countStatuses(requestStatuses, [
        'Pending', 'Submitted', 'Pending Supervisor Review', 'Pending Supervisor Approval', 'Information Required',
        'Under Procurement Review', 'In procurement'
      ]),
      approved: countStatuses(requestStatuses, [
        'Approved', 'Approved by Supervisor', 'Forwarded to Procurement',
        'Procurement Approved', 'Processing', 'Completed'
      ]),
      rejected: countStatuses(requestStatuses, [
        'Rejected', 'Rejected by Supervisor', 'Procurement Rejected'
      ]),
      forwarded: countStatuses(requestStatuses, ['Forwarded to Procurement']),
      underReview: countStatuses(requestStatuses, ['Under Procurement Review']),
      byStatus: requestStatuses
    };
    const purchaseOrders = {
      total: purchaseOrderStatuses.reduce((total, row) => total + row.count, 0),
      pending: countStatuses(purchaseOrderStatuses, ['Pending approval']),
      approved: countStatuses(purchaseOrderStatuses, ['Approved', 'Partially received', 'Received']),
      rejected: countStatuses(purchaseOrderStatuses, ['Rejected']),
      byStatus: purchaseOrderStatuses
    };
    const currentDate = new Date();
    const monthlyActivity = Array.from({ length: 6 }, (_value, index) => {
      const monthDate = new Date(Date.UTC(
        currentDate.getUTCFullYear(),
        currentDate.getUTCMonth() - 5 + index,
        1
      ));
      const monthKey = `${monthDate.getUTCFullYear()}-${String(monthDate.getUTCMonth() + 1).padStart(2, '0')}`;
      const row = monthlyActivityRows.find((entry) => entry.monthKey === monthKey);
      return {
        monthKey,
        month: monthDate.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' }),
        requests: Number(row?.requests || 0),
        purchaseOrders: Number(row?.purchaseOrders || 0)
      };
    });

    const canReadRequisitions = hasApiPermission(req.user.permissions, [
      { action: 'review', subject: 'ProcurementRequest', scope: 'all' }
    ]);
    const canReadPurchaseOrders = hasApiPermission(req.user.permissions, [
      { action: 'manage', subject: 'PurchaseOrder', scope: 'all' }
    ]);
    const canReadInventory = hasApiPermission(req.user.permissions, [
      { action: 'read', subject: 'Inventory', scope: 'all' }
    ]);
    const canReadSuppliers = hasApiPermission(req.user.permissions, [
      { action: 'read', subject: 'Supplier', scope: 'all' }
    ]);
    const canReadRfqs = hasApiPermission(req.user.permissions, [
      { action: 'manage', subject: 'RFQ', scope: 'all' },
      { action: 'review', subject: 'Quotation', scope: 'all' }
    ]);
    const recentActivitiesForUser = recentActivities.filter((activity) => (
      activity.kind === 'request' ? canReadRequisitions
        : activity.kind === 'purchase-order' ? canReadPurchaseOrders
          : activity.kind === 'stock' ? canReadInventory
            : activity.kind === 'quotation' ? canReadRfqs : false
    ));

    return res.json({
      ...(canReadRequisitions ? { requisitions, recent } : {}),
      ...(canReadPurchaseOrders ? { purchaseOrders, recentPurchaseOrders } : {}),
      ...(canReadInventory ? { inventory: {
        items: Number(inventoryStats.items),
        lowStock: Number(inventoryStats.lowStock),
        available: Number(inventoryStats.available)
      } } : {}),
      ...(canReadInventory ? { stock: {
        totalStockIn: Number(stockStats.totalStockIn),
        totalStockOut: Number(stockStats.totalStockOut)
      } } : {}),
      ...(canReadSuppliers ? { suppliers: {
        total: Number(supplierStats.total),
        active: Number(supplierStats.active),
        inactive: Number(supplierStats.inactive)
      }, recentSuppliers } : {}),
      monthlyActivity: monthlyActivity.map((activity) => ({
        ...activity,
        requests: canReadRequisitions ? activity.requests : 0,
        purchaseOrders: canReadPurchaseOrders ? activity.purchaseOrders : 0
      })),
      recentActivities: recentActivitiesForUser
    });
  } catch (error) {
    return next(error);
  }
});

router.get('/requisitions', async (req, res, next) => {
  try {
    const columns = {
      created: 'r.created_at', submitted: 'r.submitted_at',
      approved: 'r.supervisor_decision_at', forwarded: 'r.forwarded_at',
      required: 'r.required_by'
    };
    const filter = parseDateFilter(req.query, columns, { defaultField: 'created' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const params = [];
    const clause = dateFilterClause(filter, columns, params);
    const [rows] = await pool.query(
      `SELECT r.id, r.reference, r.title, r.status, r.justification, r.budget_code AS budgetCode,
        r.priority, r.required_by AS requiredBy, r.submitted_at AS submittedAt, r.forwarded_at AS forwardedAt,
        r.supervisor_decision_at AS supervisorDecisionAt, r.procurement_decision_at AS procurementDecisionAt,
        r.completed_at AS completedAt,
        r.created_at AS createdAt, r.updated_at AS updatedAt, u.name AS requester, d.name AS department,
        su.name AS supervisorName, r.supervisor_decision AS supervisorDecision,
        r.supervisor_notes AS supervisorNotes,
      r.request_type AS requestType,
        (SELECT COUNT(*) FROM requisitions rr
           WHERE rr.requester_id = r.requester_id
             AND rr.department_id <=> r.department_id
             AND rr.id <= r.id) AS departmentSequence,
        GROUP_CONCAT(CONCAT(ri.item_name, ' (', ri.quantity, ')') ORDER BY ri.id SEPARATOR ', ') AS items
       FROM requisitions r JOIN users u ON u.id = r.requester_id
       LEFT JOIN departments d ON d.id = r.department_id
       LEFT JOIN users su ON su.id = r.supervisor_id
       LEFT JOIN requisition_items ri ON ri.requisition_id = r.id
       WHERE 1 = 1 ${clause}
       GROUP BY r.id ORDER BY COALESCE(r.submitted_at, r.created_at) DESC`,
      params
    );
    return res.json({ requisitions: rows });
  } catch (error) {
    return next(error);
  }
});

router.post('/requisitions', allowRoles('requestor', 'supervisor'), async (req, res, next) => {
  const { justification, budgetCode } = req.body;
  const items = Array.isArray(req.body.items) ? req.body.items : [{
    itemName: req.body.itemName,
    quantity: req.body.quantity
  }];
  const validatedItems = items.map((item) => ({
    itemName: String(item.itemName || '').trim(),
    quantity: Number(item.quantity)
  }));
  if (!validatedItems.length || validatedItems.some((item) =>
    !item.itemName || !Number.isInteger(item.quantity) || item.quantity < 1
  ) || !String(justification || '').trim() || !String(budgetCode || '').trim()) {
    return res.status(400).json({ message: 'Add an item, positive quantity, justification, and budget code.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [userRows] = await connection.execute('SELECT department_id FROM users WHERE id = ?', [req.user.id]);
    const reference = `PR-${new Date().getFullYear()}-${Date.now().toString().slice(-6)}`;
    const [result] = await connection.execute(
      'INSERT INTO requisitions (reference, requester_id, department_id, justification, budget_code) VALUES (?, ?, ?, ?, ?)',
      [reference, req.user.id, userRows[0]?.department_id || null, String(justification).trim(), String(budgetCode).trim()]
    );
    for (const item of validatedItems) {
      await connection.execute(
        'INSERT INTO requisition_items (requisition_id, item_name, quantity, estimated_unit_cost) VALUES (?, ?, ?, 0)',
        [result.insertId, item.itemName, item.quantity]
      );
    }
    await writeAudit(connection, req.user.id, 'submitted', 'requisition', result.insertId, { reference });
    await notifyRoles(connection, ['admin', 'approver'], 'Purchase requisition submitted', `${reference} is waiting for approval.`, '/approvals');
    await connection.commit();
    return res.status(201).json({ message: 'Requisition submitted for approval.', reference, id: result.insertId });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});

router.patch('/requisitions/:id/decision', allowRoles(...administratorDecisionRoles), async (req, res, next) => {
  const { decision } = req.body;
  if (!['Approved', 'Rejected'].includes(decision)) {
    return res.status(400).json({ message: 'Decision must be Approved or Rejected.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute(
      `UPDATE requisitions
         SET status = ?, reviewed_by = ?, reviewed_at = UTC_TIMESTAMP(),
             supervisor_decision = ?, supervisor_decision_at = UTC_TIMESTAMP()
       WHERE id = ? AND status = 'Pending'`,
      [decision, req.user.id, decision, req.params.id]
    );
    if (!result.affectedRows) {
      await connection.rollback();
      return res.status(404).json({ message: 'Pending requisition not found.' });
    }
    const [[request]] = await connection.execute(
      `SELECT reference, requester_id, ${REQUISITION_DISPLAY_SQL}
         FROM requisitions r WHERE r.id = ?`,
      [req.params.id]
    );
    await writeAudit(
      connection, req.user.id, decision.toLowerCase(), 'requisition', req.params.id,
      {}, { previousStatus: 'Pending', newStatus: decision }
    );
    await createNotification(connection, request.requester_id, `Requisition ${decision.toLowerCase()}`, `${requisitionDisplayReference(request)} was ${decision.toLowerCase()}.`, '/requisitions');
    await connection.commit();
    return res.json({ message: `Requisition ${decision.toLowerCase()}.` });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});

// ---------------------------------------------------------------------------
// Requests received from Departments
//
// These endpoints are the only way Procurement can read Department requests.
// Every query is anchored on a completed Supervisor-to-HOD or HOD-to-Procurement
// transition, so pending and rejected requests cannot leak into this queue.
// ---------------------------------------------------------------------------

function receivedPositiveInt(value, fallback) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
}

const RECEIVED_SORT_FIELDS = {
  reference: 'q.reference',
  department: 'q.department',
  requester: 'q.requester',
  supervisor: 'q.supervisorName',
  title: 'q.title',
  submittedAt: 'q.submittedAt',
  forwardedAt: 'q.forwardedAt',
  total: 'q.total',
  itemCount: 'q.itemCount',
  status: 'q.status'
};

function receivedListQuery() {
  return `
    SELECT r.id, r.reference, r.title, r.location, r.justification, r.status, r.priority,
      r.budget_code AS budgetCode, r.required_by AS requiredBy,
      r.created_at AS createdAt, r.submitted_at AS submittedAt, r.forwarded_at AS forwardedAt,
      r.supervisor_decision AS supervisorDecision,
      r.supervisor_decision_at AS supervisorDecisionAt,
      r.supervisor_notes AS supervisorNotes,
      r.request_type AS requestType,
      r.department_id AS departmentId, d.name AS department,
      r.requester_id AS requesterId, u.name AS requester, u.email AS requesterEmail, u.phone AS requesterPhone,
      r.supervisor_id AS supervisorId, su.name AS supervisorName,
      r.forwarded_by_supervisor AS forwardedBySupervisor,
      COALESCE(fwd.name, routeHod.name) AS forwardedByName,
      r.routing_destination AS routingDestination, r.routing_comments AS routingComments,
      r.routed_by_supervisor AS routedBySupervisor, r.routed_at AS routedAt,
      router.name AS routedByName, fwd_d.name AS supervisorDepartment,
      (SELECT COUNT(*) FROM requisition_items ri WHERE ri.requisition_id = r.id) AS itemCount,
      (SELECT COUNT(*) FROM requisition_attachments ra WHERE ra.requisition_id = r.id) AS attachmentCount,
      (SELECT COUNT(*) FROM requisitions rr
         WHERE rr.requester_id = r.requester_id
           AND rr.department_id <=> r.department_id
           AND rr.id <= r.id) AS departmentSequence
    FROM requisitions r
    JOIN users u ON u.id = r.requester_id
    LEFT JOIN departments d ON d.id = r.department_id
    LEFT JOIN users su ON su.id = r.supervisor_id
    LEFT JOIN users fwd ON fwd.id = r.forwarded_by_supervisor
    LEFT JOIN users routeHod ON routeHod.id = r.hod_id
    LEFT JOIN users router ON router.id = r.routed_by_supervisor
    LEFT JOIN departments fwd_d ON fwd_d.id = fwd.department_id
    WHERE (r.forwarded_by_supervisor IS NOT NULL AND r.forwarded_at IS NOT NULL)
       OR (r.hod_decision = 'Approved' AND r.hod_destination = 'Procurement' AND r.hod_id IS NOT NULL)`;
}

function mapReceivedRow(row) {
  return {
    ...row,
    title: row.title || `${row.reference} procurement request`,
    itemCount: Number(row.itemCount) || 0,
    attachmentCount: Number(row.attachmentCount) || 0,
    forwardedBySupervisor: row.forwardedBySupervisor == null ? null : Number(row.forwardedBySupervisor),
    routedBySupervisor: row.routedBySupervisor == null ? null : Number(row.routedBySupervisor)
  };
}

router.get('/procurement/departments', allowRoles(...procurementRoles), async (_req, res, next) => {
  try {
    const [departments] = await pool.query('SELECT id, name FROM departments ORDER BY name');
    return res.json({ departments });
  } catch (error) { return next(error); }
});

router.get('/procurement/received-requests', allowRoles(...procurementRoles), async (req, res, next) => {
  try {
    const page = receivedPositiveInt(req.query.page, 1);
    const limit = Math.min(receivedPositiveInt(req.query.limit, 10), 100);
    const where = [];
    const params = [];
    const search = String(req.query.search || '').trim().slice(0, 120);
    if (search) {
      const pattern = `%${search}%`;
      where.push('(q.reference LIKE ? OR q.title LIKE ? OR q.requester LIKE ? OR q.supervisorName LIKE ? OR q.department LIKE ? OR q.justification LIKE ?)');
      params.push(pattern, pattern, pattern, pattern, pattern, pattern);
    }
    const reference = String(req.query.reference || '').trim().slice(0, 120);
    if (reference) { where.push('q.reference LIKE ?'); params.push(`%${reference}%`); }
    const requester = String(req.query.requester || '').trim().slice(0, 120);
    if (requester) { where.push('q.requester LIKE ?'); params.push(`%${requester}%`); }
    const departmentQuery = String(req.query.departmentQuery || '').trim().slice(0, 120);
    if (departmentQuery) { where.push('q.department LIKE ?'); params.push(`%${departmentQuery}%`); }
    const department = String(req.query.department || '').trim().slice(0, 120);
    if (department) { where.push('q.department = ?'); params.push(department); }
    const status = String(req.query.status || '').trim().slice(0, 60);
    if (status) { where.push('q.status = ?'); params.push(status); }
    const statusGroup = String(req.query.statusGroup || '').trim().slice(0, 40);
    if (RECEIVED_STATUS_GROUPS[statusGroup]) {
      const statuses = RECEIVED_STATUS_GROUPS[statusGroup];
      where.push(`q.status IN (${statuses.map(() => '?').join(',')})`);
      params.push(...statuses);
    }
    const columns = {
      forwarded: 'q.forwardedAt', submitted: 'q.submittedAt',
      created: 'q.createdAt', approved: 'q.supervisorDecisionAt'
    };
    const filter = parseDateFilter(req.query, columns, { defaultField: 'forwarded' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    if (filter.from) { where.push(`${columns[filter.field]} >= ?`); params.push(filter.from); }
    if (filter.to) { where.push(`${columns[filter.field]} <= ?`); params.push(filter.to); }

    const base = `SELECT * FROM (${receivedListQuery()}) q ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
    const [[countRow]] = await pool.execute(`SELECT COUNT(*) AS total FROM (${base}) counted`, params);
    const sort = RECEIVED_SORT_FIELDS[String(req.query.sort || '')] || 'q.forwardedAt';
    const direction = String(req.query.direction || '').toLowerCase() === 'asc' ? 'ASC' : 'DESC';
    const [rows] = await pool.execute(
      `${base} ORDER BY ${sort} ${direction}, q.id DESC LIMIT ? OFFSET ?`,
      [...params, limit, (page - 1) * limit]
    );
    const total = Number(countRow?.total) || 0;
    return res.json({
      requisitions: rows.map(mapReceivedRow),
      pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) }
    });
  } catch (error) { return next(error); }
});

router.get('/procurement/received-requests/stats', allowRoles(...procurementRoles), async (_req, res, next) => {
  try {
    const groups = Object.entries(RECEIVED_STATUS_GROUPS);
    const selects = groups.map(([key, statuses]) =>
      `COALESCE(SUM(status IN (${statuses.map(() => '?').join(',')})), 0) AS \`${key}\``
    ).join(', ');
    const params = groups.flatMap(([, statuses]) => statuses);
    const [[row]] = await pool.execute(
      `SELECT COUNT(*) AS total, ${selects}
         FROM requisitions
        WHERE (forwarded_by_supervisor IS NOT NULL AND forwarded_at IS NOT NULL)
           OR (hod_decision = 'Approved' AND hod_destination = 'Procurement' AND hod_id IS NOT NULL)`,
      params
    );
    return res.json({
      stats: {
        total: Number(row?.total) || 0,
        new: Number(row?.new) || 0,
        underReview: Number(row?.underReview) || 0,
        processing: Number(row?.processing) || 0,
        completed: Number(row?.completed) || 0,
        rejected: Number(row?.rejected) || 0
      }
    });
  } catch (error) { return next(error); }
});

async function markReceivedByProcurement(connection, requisitionId, userId) {
  await connection.execute(
    `INSERT INTO requisition_activity (requisition_id, user_id, action, details)
      SELECT ?, ?, 'received_by_procurement', JSON_OBJECT('destination', 'Procurement')
      WHERE NOT EXISTS (
        SELECT 1 FROM requisition_activity
        WHERE requisition_id = ? AND action = 'received_by_procurement'
      )`,
    [requisitionId, userId, requisitionId]
  );
}

router.get('/procurement/received-requests/:id', allowRoles(...procurementRoles), async (req, res, next) => {
  const requisitionId = Number(req.params.id);
  if (!Number.isInteger(requisitionId) || requisitionId < 1) {
    return res.status(400).json({ message: 'Invalid request identifier.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT q.* FROM (${receivedListQuery()}) q WHERE q.id = ? LIMIT 1`,
      [requisitionId]
    );
    const requisition = rows[0];
    if (!requisition) {
      await connection.rollback();
      return res.status(404).json({ message: 'Forwarded request not found.' });
    }
    await markReceivedByProcurement(connection, requisitionId, req.user.id);
    const [signatureRows] = await connection.execute(
      'SELECT supervisor_signature AS supervisorSignature FROM requisitions WHERE id = ? LIMIT 1',
      [requisitionId]
    );
    const [items] = await connection.execute(
      `SELECT ri.id, ri.item_name AS itemName, ri.description, ri.remarks,
        CASE WHEN EXISTS (
          SELECT 1 FROM requisition_routing_lines routed
          WHERE routed.requisition_id = ri.requisition_id
        ) THEN COALESCE((
          SELECT SUM(routed.quantity) FROM requisition_routing_lines routed
          WHERE routed.requisition_id = ri.requisition_id
            AND routed.requisition_item_id = ri.id
            AND routed.destination = 'Procurement'
        ), 0) ELSE ri.quantity END AS quantity,
        ri.unit
       FROM requisition_items ri WHERE ri.requisition_id = ? ORDER BY ri.id`,
      [requisitionId]
    );
    const [attachments] = await connection.execute(
      `SELECT id, file_name AS fileName, mime_type AS mimeType, file_size AS fileSize,
        created_at AS createdAt, uploader_id AS uploaderId
       FROM requisition_attachments WHERE requisition_id = ? ORDER BY id`,
      [requisitionId]
    );
    const [activity] = await connection.execute(
      `SELECT id, action, details,
        previous_status AS previousStatus, new_status AS newStatus,
        created_at AS createdAt,
        (SELECT name FROM users WHERE users.id = requisition_activity.user_id) AS actor
       FROM requisition_activity WHERE requisition_id = ? ORDER BY created_at ASC, id ASC`,
      [requisitionId]
    );
    const [emailComments] = await connection.execute(
      `SELECT id, sender, subject, comment,
        received_at AS receivedAt, gmail_message_id AS gmailMessageId
       FROM requisition_email_comments
       WHERE requisition_id = ? ORDER BY received_at DESC, id DESC`,
      [requisitionId]
    );
    await connection.commit();
    return res.json({
      requisition: {
        ...mapReceivedRow(requisition),
        supervisorSignature: signatureRows[0]?.supervisorSignature || null,
        items: items.map((item) => ({ ...item, quantity: Number(item.quantity) })),
        attachments,
        activity: activity.map((entry) => ({
          ...entry,
          details: typeof entry.details === 'string' ? JSON.parse(entry.details) : (entry.details || {})
        })),
        emailComments
      }
    });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});

router.post('/procurement/received-requests/:id/review', allowRoles(...procurementRoles), async (req, res, next) => {
  const requisitionId = Number(req.params.id);
  if (!Number.isInteger(requisitionId) || requisitionId < 1) {
    return res.status(400).json({ message: 'Invalid request identifier.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[forwarded]] = await connection.execute(
      `SELECT id, reference FROM requisitions WHERE id = ?
        AND ((forwarded_by_supervisor IS NOT NULL AND forwarded_at IS NOT NULL)
          OR (hod_decision = 'Approved' AND hod_destination = 'Procurement' AND hod_id IS NOT NULL))
        LIMIT 1`,
      [requisitionId]
    );
    if (!forwarded) {
      await connection.rollback();
      return res.status(404).json({ message: 'Forwarded request not found.' });
    }
    await markReceivedByProcurement(connection, requisitionId, req.user.id);
    await connection.execute(
      `INSERT INTO requisition_activity (requisition_id, user_id, action, details)
       VALUES (?, ?, 'procurement_review_started', JSON_OBJECT('reviewer', ?, 'reference', ?))`,
      [requisitionId, req.user.id, req.user.name, forwarded.reference]
    );
    await writeAudit(connection, req.user.id, 'reviewed', 'requisition', requisitionId, { reference: forwarded.reference });
    await connection.commit();
    return res.json({ message: 'Review recorded. You can continue Procurement processing.' });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});

// Procurement hands a received request to Finance for payment. Finance sees it
// in its Payment Requests queue exactly like a request the HOD sent to Finance.
router.post('/procurement/received-requests/:id/send-to-finance', allowRoles(...procurementRoles), async (req, res, next) => {
  const requisitionId = Number(req.params.id);
  if (!Number.isInteger(requisitionId) || requisitionId < 1) {
    return res.status(400).json({ message: 'Invalid request identifier.' });
  }
  const comments = String(req.body?.comments || '').trim().slice(0, 3000);
  const rawAmount = String(req.body?.amount ?? '').trim();
  const amount = rawAmount ? Number(rawAmount) : 0;
  if (!Number.isFinite(amount) || amount < 0) {
    return res.status(400).json({ message: 'Enter a valid amount, or leave it empty for Finance to fill in.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[requisition]] = await connection.execute(
      `SELECT r.id, r.reference, r.title, r.justification, r.status, r.required_by AS requiredBy,
        r.department_id AS departmentId, r.requester_id AS requesterId, r.supervisor_id AS supervisorId,
        r.hod_id AS hodId, u.name AS requesterName, d.name AS departmentName, ${REQUISITION_DISPLAY_SQL}
       FROM requisitions r
       JOIN users u ON u.id = r.requester_id
       LEFT JOIN departments d ON d.id = r.department_id
       WHERE r.id = ?
        AND ((r.forwarded_by_supervisor IS NOT NULL AND r.forwarded_at IS NOT NULL)
          OR (r.hod_decision = 'Approved' AND r.hod_destination = 'Procurement' AND r.hod_id IS NOT NULL))
       LIMIT 1 FOR UPDATE`,
      [requisitionId]
    );
    if (!requisition) {
      await connection.rollback();
      return res.status(404).json({ message: 'Forwarded request not found.' });
    }
    if (requisition.status === 'Completed') {
      await connection.rollback();
      return res.status(409).json({ message: 'This request is completed and cannot be sent to Finance.' });
    }
    const [[open]] = await connection.execute(
      `SELECT id FROM payment_requests WHERE requisition_id = ?
        AND status NOT IN ('Finance Rejected', 'Petty Cash Rejected', 'Cancelled') LIMIT 1`,
      [requisitionId]
    );
    if (open) {
      await connection.rollback();
      return res.status(409).json({ message: 'This request has already been sent to Finance.' });
    }
    const displayReference = requisitionDisplayReference(requisition);
    await connection.execute(
      `UPDATE requisitions
          SET finance_forwarded_by = ?, finance_forwarded_at = NOW(), finance_review_status = 'Pending',
              finance_reviewed_by = NULL, finance_reviewed_at = NULL, finance_notes = NULL
        WHERE id = ?`,
      [req.user.id, requisitionId]
    );
    const paymentReference = `PAY-${randomBytes(8).toString('hex').toUpperCase()}`;
    const [inserted] = await connection.execute(
      `INSERT INTO payment_requests
        (reference, requisition_id, original_document_ref, department_id, requester_id,
         supervisor_id, hod_id, title, purpose, amount, currency, required_payment_date,
         recipient_name, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'RWF', ?, ?, 'Pending Finance Review')`,
      [
        paymentReference, requisitionId, requisition.reference, requisition.departmentId,
        requisition.requesterId, requisition.supervisorId, requisition.hodId, requisition.title,
        comments || requisition.justification || requisition.title, amount.toFixed(2),
        requisition.requiredBy, requisition.requesterName
      ]
    );
    await connection.execute(
      `INSERT INTO requisition_activity (requisition_id, user_id, action, details, previous_status, new_status)
       VALUES (?, ?, 'sent_to_finance', ?, ?, ?)`,
      [requisitionId, req.user.id, JSON.stringify({
        sentBy: req.user.name, reference: requisition.reference, paymentReference,
        amount: amount.toFixed(2), comments: comments || null
      }), requisition.status, requisition.status]
    );
    await writeAudit(connection, req.user.id, 'sent_to_finance', 'requisition', requisitionId,
      { reference: requisition.reference, paymentReference, amount: amount.toFixed(2) });
    const [financeUsers] = await connection.execute(
      `SELECT DISTINCT u.id FROM users u
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id
        WHERE u.active = TRUE AND r.slug IN ('finance', 'admin')`
    );
    const body = `${displayReference} from ${requisition.departmentName || 'the requesting Department'} was sent to Finance by ${req.user.name}.`
      + (comments ? ` Comment: ${comments}` : '');
    for (const user of financeUsers) {
      await createNotification(connection, user.id, 'Procurement sent a request to Finance', body,
        `#/finance/Payment%20Requests?request=${inserted.insertId}`);
    }
    await connection.commit();
    return res.json({ message: `${displayReference} was sent to Finance.` });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});

router.get('/procurement/received-requests/:id/attachments/:attachmentId', allowRoles(...procurementRoles), async (req, res, next) => {
  const requisitionId = Number(req.params.id);
  const attachmentId = Number(req.params.attachmentId);
  if (!Number.isInteger(requisitionId) || requisitionId < 1 ||
      !Number.isInteger(attachmentId) || attachmentId < 1) {
    return res.status(400).json({ message: 'Invalid attachment identifier.' });
  }
  try {
    const [[forwarded]] = await pool.execute(
      `SELECT id FROM requisitions WHERE id = ?
        AND ((forwarded_by_supervisor IS NOT NULL AND forwarded_at IS NOT NULL)
          OR (hod_decision = 'Approved' AND hod_destination = 'Procurement' AND hod_id IS NOT NULL))
        LIMIT 1`,
      [requisitionId]
    );
    if (!forwarded) return res.status(404).json({ message: 'Forwarded request not found.' });
    const [rows] = await pool.execute(
      `SELECT file_name AS fileName, mime_type AS mimeType, file_size AS fileSize, file_data AS fileData
       FROM requisition_attachments WHERE id = ? AND requisition_id = ? LIMIT 1`,
      [attachmentId, requisitionId]
    );
    if (!rows[0]) return res.status(404).json({ message: 'Attachment not found.' });
    const inlineValue = req.query.inline;
    const inline = Array.isArray(inlineValue)
      ? inlineValue.includes('1')
      : String(inlineValue || '') === '1';
    const disposition = inline ? 'inline' : 'attachment';
    res.setHeader('Content-Type', rows[0].mimeType);
    res.setHeader('Content-Disposition', `${disposition}; filename="${String(rows[0].fileName).replace(/["\r\n]/g, '_')}"`);
    res.setHeader('Content-Length', rows[0].fileSize);
    return res.send(rows[0].fileData);
  } catch (error) { return next(error); }
});

router.get('/inventory', async (req, res, next) => {
  try {
    const columns = { updated: 'i.updated_at' };
    const filter = parseDateFilter(req.query, columns, { defaultField: 'updated' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const params = [];
    const clause = dateFilterClause(filter, columns, params);
    const userRoles = Array.isArray(req.user.roles) && req.user.roles.length ? req.user.roles : [req.user.role];
    let stockScope = '';
    if (userRoles.includes('storekeeper')) {
      const subStockIds = await loadStockkeeperSubStockIds(pool, req.user.id);
      stockScope = subStockIds.length
        ? ` AND i.sub_stock_id IN (${subStockIds.map(() => '?').join(',')})`
        : ' AND 1 = 0';
      params.push(...subStockIds);
    } else if (userRoles.includes('supervisor')) {
      const [assigned] = await pool.execute(
        `SELECT DISTINCT s.id
           FROM sub_stocks s
          WHERE s.status = 'Active'
            AND (s.department_id = ?
              OR EXISTS (SELECT 1 FROM sub_stock_assignments a
                WHERE a.sub_stock_id = s.id AND a.user_id = ? AND a.assignment_role = 'supervisor'))`,
        [req.user.departmentId || 0, req.user.id]
      );
      const subStockIds = assigned.map((row) => Number(row.id));
      stockScope = subStockIds.length
        ? ` AND i.sub_stock_id IN (${subStockIds.map(() => '?').join(',')})`
        : ' AND 1 = 0';
      params.push(...subStockIds);
    }
    const [items] = await pool.query(
      `SELECT i.id, i.sub_stock_id AS subStockId, s.name AS subStockName,
        i.sku, i.name, i.category, i.unit, i.quantity,
        i.reorder_level AS reorderLevel, i.unit_cost AS unitCost,
        i.updated_at AS updatedAt
       FROM items i
       LEFT JOIN sub_stocks s ON s.id = i.sub_stock_id
       WHERE 1 = 1 ${clause} ${stockScope} ORDER BY i.name`,
      params
    );
    return res.json({ items });
  } catch (error) {
    return next(error);
  }
});

router.get('/inventory/categories', async (_req, res, next) => {
  try {
    const [categories] = await pool.query('SELECT DISTINCT category AS name FROM items ORDER BY category');
    return res.json({ categories });
  } catch (error) {
    return next(error);
  }
});

router.post('/inventory/items', allowRoles('admin', 'storekeeper'), async (req, res, next) => {
  const subStockId = Number(req.body.subStockId);
  const sku = String(req.body.sku || '').trim().toUpperCase();
  const name = String(req.body.name || '').trim();
  const category = String(req.body.category || '').trim();
  const unit = String(req.body.unit || 'unit').trim();
  const reorderLevel = Number(req.body.reorderLevel ?? 10);
  const unitCost = Number(req.body.unitCost ?? 0);
  if (!Number.isSafeInteger(subStockId) || subStockId < 1 || !sku || !name || !category || !unit ||
      !Number.isInteger(reorderLevel) || reorderLevel < 0 ||
      !Number.isFinite(unitCost) || unitCost < 0) {
    return res.status(400).json({ message: 'Choose a Sub-Stock and enter a SKU, item name, category, unit, non-negative reorder level, and valid unit cost.' });
  }
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [[subStock]] = await connection.execute(
      `SELECT id, department_id AS departmentId, status
         FROM sub_stocks WHERE id = ? FOR UPDATE`,
      [subStockId]
    );
    if (!subStock || subStock.status !== 'Active') {
      await connection.rollback();
      return res.status(subStock ? 409 : 404).json({
        message: subStock ? 'Items can only be added to an active Sub-Stock.' : 'Sub-Stock not found.'
      });
    }
    const userRoles = Array.isArray(req.user.roles) && req.user.roles.length ? req.user.roles : [req.user.role];
    if (userRoles.includes('storekeeper')) {
      const [assigned] = await connection.execute(
        `SELECT 1 FROM sub_stock_assignments
          WHERE sub_stock_id = ? AND user_id = ? AND assignment_role = 'storekeeper' LIMIT 1`,
        [subStockId, req.user.id]
      );
      if (!assigned.length) {
        await connection.rollback();
        return res.status(403).json({ message: 'You are not assigned to this Sub-Stock.' });
      }
    }
    const [result] = await connection.execute(
      `INSERT INTO items (department_id, sub_stock_id, sku, name, category, unit, reorder_level, unit_cost)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [subStock.departmentId, subStockId, sku, name, category, unit, reorderLevel, unitCost]
    );
    await writeAudit(connection, req.user.id, 'created', 'inventory_item', result.insertId, {
      subStockId, sku, name
    });
    await connection.commit();
    return res.status(201).json({ id: result.insertId, message: 'Inventory item created.' });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});

router.patch('/inventory/items/:id', allowRoles('admin', 'storekeeper'), async (req, res, next) => {
  const name = String(req.body.name || '').trim();
  const category = String(req.body.category || '').trim();
  const reorderLevel = Number(req.body.reorderLevel);
  const unitCost = Number(req.body.unitCost);
  if (!name || !category || !Number.isInteger(reorderLevel) || reorderLevel < 0 ||
      !Number.isFinite(unitCost) || unitCost < 0) {
    return res.status(400).json({ message: 'Enter a name, category, non-negative reorder level, and valid unit cost.' });
  }
  try {
    const [[item]] = await pool.execute(
      'SELECT id, sub_stock_id AS subStockId FROM items WHERE id = ?',
      [req.params.id]
    );
    if (!item) return res.status(404).json({ message: 'Inventory item not found.' });
    const userRoles = Array.isArray(req.user.roles) && req.user.roles.length ? req.user.roles : [req.user.role];
    if (userRoles.includes('storekeeper')) {
      const [assigned] = await pool.execute(
        `SELECT 1 FROM sub_stock_assignments
          WHERE sub_stock_id = ? AND user_id = ? AND assignment_role = 'storekeeper' LIMIT 1`,
        [item.subStockId, req.user.id]
      );
      if (!assigned.length) return res.status(404).json({ message: 'Inventory item not found in your assigned Sub-Stocks.' });
    }
    await pool.execute(
      'UPDATE items SET name = ?, category = ?, reorder_level = ?, unit_cost = ? WHERE id = ?',
      [name, category, reorderLevel, unitCost, req.params.id]
    );
    await pool.execute(
      'INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?)',
      [req.user.id, 'updated', 'inventory_item', req.params.id, JSON.stringify({ name, category, reorderLevel, unitCost })]
    );
    return res.json({ message: 'Inventory item updated.' });
  } catch (error) {
    return next(error);
  }
});

router.post('/inventory/receipts', allowRoles(...storeRoles), async (req, res, next) => {
  const itemId = Number(req.body.itemId);
  const quantity = Number(req.body.quantity);
  const source = String(req.body.source || '').trim();
  if (!Number.isInteger(itemId) || !Number.isInteger(quantity) || quantity < 1 || !source) {
    return res.status(400).json({ message: 'Choose an item, enter a positive quantity, and specify the source.' });
  }
  const connection = await pool.getConnection();
  const referenceNo = `RCV-${new Date().getUTCFullYear()}-${randomBytes(5).toString('hex').toUpperCase()}`;
  try {
    await connection.beginTransaction();
    const [[item]] = await connection.execute(
      `SELECT i.id, i.quantity, i.department_id AS departmentId,
          i.sub_stock_id AS subStockId, s.status AS subStockStatus
         FROM items i LEFT JOIN sub_stocks s ON s.id = i.sub_stock_id
        WHERE i.id = ? FOR UPDATE`,
      [itemId]
    );
    if (!item) {
      await connection.rollback();
      return res.status(404).json({ message: 'Inventory item not found.' });
    }
    if (!item.subStockId || item.subStockStatus !== 'Active') {
      await connection.rollback();
      return res.status(409).json({ message: 'Assign this item to an active Sub-Stock before receiving stock.' });
    }
    const balance = item.quantity + quantity;
    const userRoles = Array.isArray(req.user.roles) && req.user.roles.length ? req.user.roles : [req.user.role];
    if (userRoles.includes('storekeeper')) {
      const [assigned] = await connection.execute(
        `SELECT 1 FROM sub_stock_assignments
          WHERE sub_stock_id = ? AND user_id = ? AND assignment_role = 'storekeeper' LIMIT 1`,
        [item.subStockId, req.user.id]
      );
      if (!assigned.length) {
        await connection.rollback();
        return res.status(403).json({ message: 'You are not assigned to manage this Sub-Stock.' });
      }
    }
    await connection.execute('UPDATE items SET quantity = ? WHERE id = ?', [balance, itemId]);
    await connection.execute(
      "INSERT INTO inventory_movements (item_id, sub_stock_id, user_id, movement_type, direction, quantity, reference_no, source, department_id, balance_after, movement_at) VALUES (?, ?, ?, 'Receipt', 'In', ?, ?, ?, ?, ?, UTC_TIMESTAMP())",
      [itemId, item.subStockId, req.user.id, quantity, referenceNo, source, item.departmentId, balance]
    );
    const [stockkeepers] = await connection.execute(
      `SELECT DISTINCT u.id
         FROM sub_stock_assignments a
         JOIN users u ON u.id = a.user_id AND u.active = TRUE
        WHERE a.sub_stock_id = ? AND a.assignment_role = 'storekeeper'`,
      [item.subStockId]
    );
    for (const stockkeeper of stockkeepers) {
      await createNotification(
        connection, stockkeeper.id, 'Stock received',
        `${quantity} units were received from ${source} · ${referenceNo}.`,
        `#/stockkeeper/Bin%20Card?item=${itemId}`, 'stock_in'
      );
    }
    await writeAudit(connection, req.user.id, 'stock_in', 'inventory_item', itemId, {
      quantity, source, referenceNo, balance
    });
    await connection.commit();
    return res.status(201).json({ message: 'Stock receipt recorded.', referenceNo, balance });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});

router.get('/inventory/movements', allowRoles(...storeRoles, ...procurementRoles), async (req, res, next) => {
  try {
    const columns = { movement: 'COALESCE(m.movement_at, m.created_at)', created: 'm.created_at' };
    const filter = parseDateFilter(req.query, columns, { defaultField: 'movement' });
    if (filter.error) return res.status(400).json({ message: filter.error });
    const reference = String(req.query.reference || '').trim();
    if (reference.length > 100) return res.status(400).json({ message: 'Movement reference is too long.' });
    const params = [];
    let clause = dateFilterClause(filter, columns, params);
    if (reference) {
      clause += ' AND (m.reference_no = ? OR m.reference_no LIKE ?)';
      params.push(reference, `${reference}-%`);
    }
    const [movements] = await pool.query(
      `SELECT m.id, m.movement_type AS type, m.quantity, m.reference_no AS referenceNo,
        m.source, m.description, m.balance_after AS balance, m.store_request_id AS storeRequestId,
        i.storage_location AS sourceLocation, source_department.name AS sourceDepartment,
        destination_department.name AS destinationDepartment,
        request.reference AS requestReference, requester.name AS requesterName,
        m.received_by AS receivedBy, recorder.name AS issuedBy,
        m.movement_at AS movementAt, m.created_at AS createdAt,
        i.name AS item, i.sku, recorder.name AS recordedBy
       FROM inventory_movements m JOIN items i ON i.id = m.item_id
       LEFT JOIN users recorder ON recorder.id = m.user_id
       LEFT JOIN store_requests sr ON sr.id = m.store_request_id
       LEFT JOIN requisitions request ON request.id = sr.requisition_id
       LEFT JOIN users requester ON requester.id = COALESCE(m.requester_id, sr.requester_id)
       LEFT JOIN departments source_department ON source_department.id = i.department_id
       LEFT JOIN departments destination_department ON destination_department.id = m.department_id
       WHERE 1 = 1 ${clause}
       ORDER BY COALESCE(m.movement_at, m.created_at) DESC LIMIT 100`,
      params
    );
    return res.json({ movements });
  } catch (error) {
    return next(error);
  }
});

router.get('/suppliers', async (_req, res, next) => {
  try {
    const [suppliers] = await pool.query(
      `SELECT id, name, company, contact_name AS contactName, email, phone, address,
        city, district, sector, cell, rating, status
       FROM suppliers ORDER BY name`
    );
    return res.json({ suppliers });
  } catch (error) {
    return next(error);
  }
});

router.post('/suppliers', allowRoles(...procurementRoles), async (req, res, next) => {
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ message: 'Supplier name is required.' });
  const company = String(req.body.company || '').trim().slice(0, 180) || null;
  const address = supplierAddressValues(req.body);
  if (address.error) return res.status(400).json({ message: address.error });
  try {
    const [result] = await pool.execute(
      `INSERT INTO suppliers
        (name, company, contact_name, email, phone, address, city, district, sector, cell)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [name, company, req.body.contactName || null, req.body.email || null, req.body.phone || null,
        address.address, address.city, address.district, address.sector, address.cell]
    );
    await pool.execute(
      'INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details) VALUES (?, ?, ?, ?, ?)',
      [req.user.id, 'created', 'supplier', String(result.insertId), JSON.stringify({ name })]
    );
    return res.status(201).json({ id: result.insertId, message: 'Supplier added.' });
  } catch (error) {
    return next(error);
  }
});

router.patch('/suppliers/:id', allowRoles(...procurementRoles), async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid supplier identifier.' });
  const name = String(req.body.name || '').trim();
  if (!name) return res.status(400).json({ message: 'Supplier name is required.' });
  const email = String(req.body.email || '').trim() || null;
  const phone = String(req.body.phone || '').trim() || null;
  const company = String(req.body.company || '').trim().slice(0, 180) || null;
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.execute(
      `SELECT id, name, address, city, district, sector, cell
       FROM suppliers WHERE id = ? LIMIT 1 FOR UPDATE`, [id]
    );
    if (!existing.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Supplier not found.' });
    }
    const address = supplierAddressValues(req.body, existing[0]);
    if (address.error) {
      await connection.rollback();
      return res.status(400).json({ message: address.error });
    }
    await connection.execute(
      `UPDATE suppliers
       SET name = ?, company = ?, email = ?, phone = ?, address = ?, city = ?, district = ?, sector = ?, cell = ?
       WHERE id = ?`,
      [name, company, email, phone, address.address, address.city, address.district, address.sector, address.cell, id]

    );
    await writeAudit(connection, req.user.id, 'updated', 'supplier', String(id), {
      name: existing[0].name, updatedName: name
    });
    await connection.commit();
    return res.json({ id, message: 'Supplier updated.' });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.delete('/suppliers/:id', allowRoles(...procurementRoles), async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid supplier identifier.' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.execute(
      'SELECT id, name, status FROM suppliers WHERE id = ? LIMIT 1 FOR UPDATE', [id]
    );
    if (!existing.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Supplier not found.' });
    }
    await connection.execute("UPDATE suppliers SET status = 'Inactive' WHERE id = ?", [id]);
    await writeAudit(connection, req.user.id, 'deleted', 'supplier', String(id), {
      name: existing[0].name, softDeleted: true
    }, { previousStatus: existing[0].status, newStatus: 'Inactive' });
    await connection.commit();
    return res.json({ deleted: true, softDeleted: true, message: 'Supplier removed from the directory.' });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

function committeeMemberInput(body = {}) {
  const member = {
    firstName: String(body.firstName || '').trim(),
    lastName: String(body.lastName || '').trim(),
    email: String(body.email || '').trim().toLowerCase(),
    phone: String(body.phone || '').trim()
  };
  if (!member.firstName || !member.lastName || !member.email || !member.phone) {
    return { error: 'First name, last name, email, and phone number are required.' };
  }
  if (member.firstName.length > 100 || member.lastName.length > 100 ||
    member.email.length > 190 || member.phone.length > 50) {
    return { error: 'One or more fields exceed the maximum allowed length.' };
  }
  if (!COMMITTEE_EMAIL_PATTERN.test(member.email)) {
    return { error: 'Enter a valid email address.' };
  }
  return { member };
}

router.get('/procurement-committee', allowRoles(...procurementRoles, 'committee', 'finance'), async (_req, res, next) => {
  try {
    await pool.execute(`
      INSERT IGNORE INTO procurement_committee_members
        (first_name, last_name, email, phone)
      SELECT
        CASE WHEN LOCATE(' ', COALESCE(NULLIF(TRIM(u.name), ''), 'Committee')) > 0
          THEN LEFT(TRIM(u.name), LOCATE(' ', TRIM(u.name)) - 1)
          ELSE COALESCE(NULLIF(TRIM(u.name), ''), 'Committee') END,
        CASE WHEN LOCATE(' ', COALESCE(NULLIF(TRIM(u.name), ''), 'Committee')) > 0
          THEN SUBSTRING(TRIM(u.name), LOCATE(' ', TRIM(u.name)) + 1)
          ELSE 'Member' END,
        u.email,
        COALESCE(NULLIF(TRIM(u.phone), ''), 'Not provided')
      FROM users u
      WHERE u.active = TRUE AND u.role = 'committee'
    `);
    const [members] = await pool.query(
      `SELECT m.id, m.first_name AS firstName, m.last_name AS lastName, m.email, m.phone,
        m.created_at AS createdAt, m.updated_at AS updatedAt,
        u.id AS userId, u.name AS userName, u.role AS userRole
       FROM procurement_committee_members m
       LEFT JOIN users u ON LOWER(u.email) = LOWER(m.email) AND u.active = TRUE
       ORDER BY m.last_name, m.first_name, m.id`
    );
    return res.json({ members });
  } catch (error) {
    return next(error);
  }
});

router.post('/procurement-committee', allowRoles(...procurementRoles), async (req, res, next) => {
  const { member, error: validationError } = committeeMemberInput(req.body);
  if (validationError) return res.status(400).json({ message: validationError });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [result] = await connection.execute(
      `INSERT INTO procurement_committee_members (first_name, last_name, email, phone)
       VALUES (?, ?, ?, ?)`,
      [member.firstName, member.lastName, member.email, member.phone]
    );
    await writeAudit(connection, req.user.id, 'created', 'procurement_committee_member', String(result.insertId), member);
    await connection.commit();
    return res.status(201).json({ id: result.insertId, message: 'Committee member added.' });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'A committee member with this email already exists.' });
    return next(error);
  } finally { connection.release(); }
});

router.patch('/procurement-committee/:id', allowRoles(...procurementRoles), async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid committee member identifier.' });
  const { member, error: validationError } = committeeMemberInput(req.body);
  if (validationError) return res.status(400).json({ message: validationError });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.execute(
      'SELECT id, first_name AS firstName, last_name AS lastName, email, phone FROM procurement_committee_members WHERE id = ? LIMIT 1 FOR UPDATE',
      [id]
    );
    if (!existing.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Committee member not found.' });
    }
    await connection.execute(
      `UPDATE procurement_committee_members
       SET first_name = ?, last_name = ?, email = ?, phone = ?
       WHERE id = ?`,
      [member.firstName, member.lastName, member.email, member.phone, id]
    );
    await writeAudit(connection, req.user.id, 'updated', 'procurement_committee_member', String(id), {
      before: existing[0], after: member
    });
    await connection.commit();
    return res.json({ id, message: 'Committee member updated.' });
  } catch (error) {
    await connection.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ message: 'A committee member with this email already exists.' });
    return next(error);
  } finally { connection.release(); }
});

router.delete('/procurement-committee/:id', allowRoles(...procurementRoles), async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid committee member identifier.' });
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [existing] = await connection.execute(
      'SELECT id, first_name AS firstName, last_name AS lastName, email, phone FROM procurement_committee_members WHERE id = ? LIMIT 1 FOR UPDATE',
      [id]
    );
    if (!existing.length) {
      await connection.rollback();
      return res.status(404).json({ message: 'Committee member not found.' });
    }
    await connection.execute('DELETE FROM procurement_committee_members WHERE id = ?', [id]);
    await writeAudit(connection, req.user.id, 'deleted', 'procurement_committee_member', String(id), existing[0]);
    await connection.commit();
    return res.json({ deleted: true, message: 'Committee member deleted.' });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally { connection.release(); }
});

router.use(emails);
router.use(googleEmail);
router.use(purchaseOrderPricing);
router.use(workflows);
router.use(inventoryWorkflows);
router.use('/stock-management', stockManagement);
router.use('/admin', admin);
router.use('/auditor', auditor);

export default router;
