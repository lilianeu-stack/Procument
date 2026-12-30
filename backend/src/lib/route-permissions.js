import { INTERNAL_CONFERENCING_PERMISSION_SUBJECT } from './conference-access.js';

const permission = (action, subject, scope = 'all') => ({ action, subject, scope });
const has = (subject, scope = 'all') => permission('read', subject, scope);
const manage = (subject) => permission('manage', subject);
const review = (subject) => permission('review', subject);
const internalConferencing = permission('read', INTERNAL_CONFERENCING_PERMISSION_SUBJECT);
const stockManagement = manage('Stock Management');

function isPath(path, prefix) {
  return path === prefix || path.startsWith(`${prefix}/`);
}

function actionForMethod(method, readPermission, writePermission = readPermission) {
  return method === 'GET' || method === 'HEAD' ? readPermission : writePermission;
}

export function permissionsForApiRequest(method, requestPath) {
  const verb = String(method || 'GET').toUpperCase();
  const path = String(requestPath || '/').replace(/\/+$/, '') || '/';
  const read = verb === 'GET' || verb === 'HEAD';

  if (path === '/auth/me') return null;

  if (isPath(path, '/stock-management')) {
    const stockReadRoute = path === '/stock-management/overview'
      || /^\/stock-management\/sub-stocks\/\d+\/(items|movements)$/.test(path);
    if (read && stockReadRoute) return [has('Inventory'), stockManagement];
    return [stockManagement];
  }
  if (isPath(path, '/admin/rbac/roles')) return [manage('Roles')];
  if (isPath(path, '/admin/rbac/permissions')) return [manage('Permissions')];
  if (isPath(path, '/admin/rbac/users')) return [manage('Users')];
  if (isPath(path, '/admin/users')) return [manage('Users')];
  if (isPath(path, '/admin/departments')) return [manage('Users')];
  if (isPath(path, '/admin/audit-logs') || isPath(path, '/auditor/audit-logs')) {
    return [has('AuditLog')];
  }
  if (isPath(path, '/admin/settings')) return [manage('Settings')];
  if (/^\/requisitions\/[^/]+\/decision$/.test(path)) {
    return [manage('RequisitionDecision')];
  }
  if (/^\/purchase-orders\/[^/]+\/decision$/.test(path)) {
    return [permission('approve', 'PurchaseOrderApproval')];
  }

  if (path === '/dashboard') {
    return [manage('PurchaseOrder'), manage('Supplier'), manage('Inventory')];
  }
  if (path === '/requisitions') {
    return [read ? review('ProcurementRequest') : permission('create', 'Requisition', 'own')];
  }

  if (isPath(path, '/messages')) {
    if (/\/read(?:\/|$)/.test(path)) return [has('Message', 'own')];
    return [actionForMethod(verb, has('Message', 'own'), permission('create', 'Message', 'own'))];
  }
  if (isPath(path, '/meetings')) {
    const participantAction = /^\/meetings\/\d+\/(join|leave|respond|chat)$/.test(path);
    return [actionForMethod(verb, has('Meeting'), participantAction ? has('Meeting') : manage('Meeting'))];
  }
  if (isPath(path, '/notifications')) {
    if (/\/read(?:\/|$)/.test(path) || path.includes('read-module') || path.includes('read-all')) {
      return [has('Notification', 'own')];
    }
    if (verb === 'POST' && path === '/notifications') {
      return [permission('create', 'Notification', 'own')];
    }
    return [actionForMethod(verb, has('Notification', 'own'), manage('Notification'))];
  }

  if (isPath(path, '/portal/requester')) {
    return [actionForMethod(verb, permission('read', 'Requisition', 'own'), permission('create', 'Requisition', 'own'))];
  }
  if (isPath(path, '/portal/supervisor')) {
    if (isPath(path, '/portal/supervisor/goods-receipts')) return [review('GoodsReceipt')];
    if (isPath(path, '/portal/supervisor/stock')) return [has('Inventory')];
    if (isPath(path, '/portal/supervisor/requesters') || isPath(path, '/portal/supervisor/department-users')) {
      return [has('DepartmentUser')];
    }
    return [review('Requisition')];
  }
  if (isPath(path, '/portal/hod')) return [review('Requisition')];
  if (isPath(path, '/portal/finance') || isPath(path, '/portal/petty-cash')) {
    return [actionForMethod(verb, has('Payment'), manage('Payment'))];
  }
  if (isPath(path, '/portal/stockkeeper')) {
    return [actionForMethod(verb, has('Inventory'), manage('Inventory'))];
  }
  if (isPath(path, '/portal/department')) {
    return [has('DepartmentUser'), permission('read', 'Requisition', 'own'), review('Requisition')];
  }
  if (isPath(path, '/portal/requisitions')) {
    return [permission('read', 'Requisition', 'own'), review('Requisition')];
  }
  if (isPath(path, '/portal/messages')) {
    return [actionForMethod(verb, has('Message', 'own'), permission('create', 'Message', 'own'))];
  }

  if (path === '/payments/finance/summary' || path === '/payments/finance/requests'
    || /^\/payments\/finance\/requests\/\d+$/.test(path)
    || /^\/payments\/finance\/requests\/\d+\/source-documents\/\d+$/.test(path)) {
    return [has('Payment'), permission('approve', 'Payment')];
  }
  if (/^\/payments\/finance\/requests\/\d+\/decision$/.test(path)) {
    return [permission('approve', 'Payment'), manage('Payment')];
  }
  if (/^\/payments\/finance\/requests\/\d+\/(payment-method|forward)$/.test(path)) {
    return [permission('approve', 'Payment'), manage('Payment')];
  }
  if (isPath(path, '/payments/petty-cash/emergency-requests')) {
    return [actionForMethod(verb, has('EmergencyPayment'), manage('EmergencyPayment'))];
  }
  if (isPath(path, '/payments')) {
    return [actionForMethod(verb, has('Payment'), manage('Payment')), review('Requisition')];
  }
  if (isPath(path, '/documents/archive')) {
    // Document Archive is its own permission. The archive service then applies
    // each source's role and record scope to every returned document.
    return [has('DocumentArchive')];
  }
  if (isPath(path, '/procurement/received-requests')) return [review('ProcurementRequest')];
  if (isPath(path, '/procurement/departments')) return [has('Users')];
  if (isPath(path, '/procurement-committee')) return [manage('RFQ')];

  if (isPath(path, '/inventory')) {
    // The stock item list also backs the Purchase Orders receive form and the
    // Goods Receipts page, so their managers may read it without an Inventory grant.
    if (path === '/inventory' && read) {
      return [has('Inventory'), manage('PurchaseOrder'), manage('GoodsReceipt')];
    }
    return [actionForMethod(verb, has('Inventory'), manage('Inventory'))];
  }
  if (isPath(path, '/suppliers')) {
    return [actionForMethod(verb, has('Supplier'), manage('Supplier'))];
  }
  if (isPath(path, '/store-requests')) {
    return [actionForMethod(verb, has('Inventory'), manage('Inventory'))];
  }
  if (isPath(path, '/rfqs')) {
    if (path === '/rfqs/committee-preview'
      || /\/email-deliveries(?:\/|$)/.test(path)
      || /\/emails(?:\/|$)/.test(path)
      || /\/committee-reviews\/[^/]+\/resend$/.test(path)) {
      return [manage('RFQ')];
    }
    if (path === '/rfqs/stats') return [manage('RFQ')];
    if (/\/award$/.test(path)) return [review('Quotation')];
    if (/\/quotations(?:\/|$)/.test(path) || /\/committee-reviews(?:\/|$)/.test(path)
      || path === '/rfqs' && read) {
      return [manage('RFQ'), review('Quotation')];
    }
    return [manage('RFQ')];
  }
  if (path === '/committee-recommendations') return [review('Quotation')];
  if (isPath(path, '/purchase-orders')) return [manage('PurchaseOrder')];
  if (verb === 'GET' && path === '/goods-receipts/finance-packages') {
    return [has('Payment')];
  }
  if (verb === 'GET'
    && /^\/goods-receipts\/finance-package\/\d+(?:\/document\/[A-Za-z0-9_-]+|\/uploaded\/\d+)?$/.test(path)) {
    return [has('Payment'), manage('GoodsReceipt'), manage('Inventory')];
  }
  if (isPath(path, '/purchase-order-pricing')) {
    const readRequirement = verb === 'GET'
      ? [manage('PurchaseOrder'), review('Quotation')]
      : [manage('PurchaseOrder')];
    return readRequirement;
  }
  if (/^\/goods-receipts\/\d+\/send-to-stockkeeper$/.test(path)) {
    return [manage('GoodsReceipt')];
  }
  if (isPath(path, '/goods-receipts')) return [manage('GoodsReceipt'), manage('Inventory')];

  if (isPath(path, '/invoices')) {
    if (path.endsWith('/decision')) return [review('Invoice')];
    return [actionForMethod(verb, has('Invoice'), manage('Invoice'))];
  }
  if (isPath(path, '/email')) return [manage('RFQ')];

  return null;
}

function actionMatches(granted, requested) {
  if (granted === 'manage') return true;
  if (granted === requested) return true;
  return requested === 'read' && granted === 'review';
}

export function hasApiPermission(permissions, requirements) {
  if (!Array.isArray(permissions) || !Array.isArray(requirements)) return false;
  return requirements.some((required) => permissions.some((granted) =>
    granted.subject === required.subject
    && actionMatches(granted.action, required.action)
    && (required.scope !== 'all' || !granted.ownUserOnly)
  ));
}

export function enforceApiPermission(req, res, next) {
  const path = String(req.path || '').replace(/\/+$/, '') || '/';
  const method = String(req.method || 'GET').toUpperCase();
  const assignedRoles = Array.isArray(req.user?.roles) && req.user.roles.length
    ? req.user.roles : [req.user?.role].filter(Boolean);
  const procurementOnly = assignedRoles.length === 1 && assignedRoles[0] === 'procurement';
  const inventoryMutation = method !== 'GET' && method !== 'HEAD'
    && (isPath(path, '/inventory') || isPath(path, '/stock-management')
      || isPath(path, '/portal/stockkeeper'));
  if (procurementOnly && inventoryMutation) {
    const error = new Error('Procurement accounts have read-only access to inventory.');
    error.status = 403;
    error.code = 'FORBIDDEN';
    return next(error);
  }

  if (isPath(path, '/meetings')
    && !hasApiPermission(req.user?.permissions, [internalConferencing])) {
    const error = new Error('You do not have permission to access this area.');
    error.status = 403;
    error.code = 'FORBIDDEN';
    return next(error);
  }

  const requirements = permissionsForApiRequest(req.method, req.path);
  if (!requirements) return next();
  if (!hasApiPermission(req.user?.permissions, requirements)) {
    const error = new Error('You do not have permission to access this area.');
    error.status = 403;
    error.code = 'FORBIDDEN';
    return next(error);
  }
  req.permissionAuthorized = true;
  return next();
}
