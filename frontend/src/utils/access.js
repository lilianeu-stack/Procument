export const PORTALS = {
  ADMIN: 'admin',
  SUPERVISOR: 'supervisor',
  REQUESTER: 'requester',
  STOCKKEEPER: 'stockkeeper',
  FINANCE: 'finance',
  HOD: 'hod',
  PETTY_CASH: 'petty-cash',
  // Public, signed-link portal used by Suppliers. It has no staff login.
  SUPPLIER: 'supplier',
  // Public token-link page used by recipients of a requisition form email.
  RESPONSE: 'response',
  // Public token-link page where a Committee member accepts/denies quotations.
  COMMITTEE_REVIEW: 'committee-review',
  // Public, token-gated portal where a Supplier supplies prices for a purchase
  // order. The token itself authorizes exactly one pricing response.
  SUPPLIER_PRICING: 'supplier-pricing',
  // Token-gated Purchase Order review page. A decision requires the intended
  // registered account to sign in.
  PURCHASE_ORDER_APPROVAL: 'po-approval',
  EMERGENCY_PAYMENT_APPROVAL: 'emergency-payment-approval',
  // Signed public form where the named recipient confirms or disputes a Petty
  // Cash disbursement and records a mandatory comment.
  PETTY_CASH_PAYMENT_CONFIRMATION: 'petty-cash-payment-confirmation'
};

export const SUPPLIER_PAGES = ['RFQ'];
export const RESPONSE_PAGES = ['Response'];
export const COMMITTEE_REVIEW_PAGES = ['Review'];
export const SUPPLIER_PRICING_PAGES = ['Quote'];
export const PETTY_CASH_PAYMENT_CONFIRMATION_PAGES = ['Payment Confirmation'];
// One canonical personal Profile route is shared by every authenticated portal.
export const PROFILE_PAGE = 'Profile';
export const INTERNAL_MEETINGS_PAGE = 'Internal Video & Audio Conferencing';
export const INTERNAL_CONFERENCING_PERMISSION_SUBJECT = INTERNAL_MEETINGS_PAGE;
export const STOCK_MANAGEMENT_PAGE = 'Stock Management';
export const ACCESS_CONTROL_PAGE = 'Access Control';
export const DOCUMENT_ARCHIVE_PAGE = 'Document Archive';
export const STOCKKEEPER_PAGES = [
  'Dashboard',
  'Requests from Supervisors',
  'Stock Overview',
  STOCK_MANAGEMENT_PAGE,
  'Stock In',
  'Pending GRNs',
  'Stock Out',
  'Display before delivery',
  'Bin Card',
  'Inventory Reports',
  'Messages',
  INTERNAL_MEETINGS_PAGE,
  'Notifications',
  DOCUMENT_ARCHIVE_PAGE,
  PROFILE_PAGE
];

export const SUPERVISOR_PAGES = [
  'Supervisor Dashboard',
  'Department Overview',
  'My Department',
  'Department Users',
  'Procurement Requests',
  'Approvals',
  // The Requester role was merged into Supervisor: Supervisors now create and
  // track their own procurement requests on the same portal.
  'My Procurement Requests',
  'Create Purchase Request',
  'Stock Overview',
  'My Stock Requests',
  STOCK_MANAGEMENT_PAGE,
  'Good Received Notes',
  'Department Messages',
  INTERNAL_MEETINGS_PAGE,
  'Notifications',
  DOCUMENT_ARCHIVE_PAGE,
  PROFILE_PAGE
];

// The Reviewer sidebar deliberately shows a reduced set of pages. The other
// Supervisor pages remain authorized (they are still reachable from dashboard
// cards, request links and notifications) but are not navigation entries.
export const SUPERVISOR_NAV_PAGES = [
  'Supervisor Dashboard',
  'My Procurement Requests',
  'Stock Overview',
  'My Stock Requests',
  STOCK_MANAGEMENT_PAGE,
  'Good Received Notes',
  INTERNAL_MEETINGS_PAGE,
  'Notifications',
  DOCUMENT_ARCHIVE_PAGE,
  PROFILE_PAGE
];

// Legacy Requester page names. The portal is gone (its role is merged into
// Supervisor), but these names stay so old bookmarks and notification links can
// still be recognised and redirected.
export const REQUESTER_PAGES = [
  'Requester Dashboard',
  'My Procurement Requests',
  'Create Purchase Request',
  STOCK_MANAGEMENT_PAGE,
  'Messages',
  INTERNAL_MEETINGS_PAGE,
  'Notifications',
  DOCUMENT_ARCHIVE_PAGE
];

export const FINANCE_PAGES = [
  'Finance Dashboard',
  STOCK_MANAGEMENT_PAGE,
  'Payment Requests',
  'Documents for payment',
  'Reports',
  'Messages',
  INTERNAL_MEETINGS_PAGE,
  'Notifications',
  DOCUMENT_ARCHIVE_PAGE,
  PROFILE_PAGE
];

export const HOD_PAGES = [
  'HOD Dashboard',
  STOCK_MANAGEMENT_PAGE,
  'Requests from Supervisors',
  'Payment Requests',
  'PO Approvals',
  'Messages',
  INTERNAL_MEETINGS_PAGE,
  'Notifications',
  DOCUMENT_ARCHIVE_PAGE,
  PROFILE_PAGE,
  'Stock Overview',
  'My Stock Requests'
];

export const PETTY_CASH_PAGES = [
  'Petty Cash Dashboard',
  STOCK_MANAGEMENT_PAGE,
  'Instructions',
  'Emergency Requests',
  'Payment Records',
  'Ledger',
  'Reports',
  'All Documents',
  'Messages',
  INTERNAL_MEETINGS_PAGE,
  'Notifications',
  DOCUMENT_ARCHIVE_PAGE,
  PROFILE_PAGE
];

// Procurement uses the Administrator-side shell but only the pages below.
export const RECEIVED_REQUESTS_PAGE = 'Requests Received from Departments';

// Internal continuation of a forwarded department request. It is opened from
// the document page, not from the Administrator sidebar.
export const PROCUREMENT_PROCESSING_PAGE = 'Procurement Processing';
export const PROCUREMENT_COMMITTEE_PAGE = 'Procurement Committee';
// Existing global purchase-order workspace. It is reachable from Overview so the
// dashboard's View All action has a real destination without inventing a route.
export const PURCHASE_ORDERS_PAGE = 'Purchase orders';
export const PAYMENT_DOCUMENTS_PAGE = 'Documents for payment';
export const SETTINGS_PAGE = 'Settings';

// These pages remain in the code for their own portals/history, but are no
// longer active Administrator-side pages. Direct admin routes are denied.
const ADMIN_HIDDEN_PAGES = new Set([
  'Requisitions',
  'Approvals',
  'Audit logs',
  // System settings remain available to backend services, but the user-facing
  // Administrator Settings page has been replaced by the personal Profile page.
  SETTINGS_PAGE
]);

// Supervisor-facing label for the request queue; the established route name is
// kept as the canonical page so existing links and notifications keep working.
export const SUPERVISOR_INCOMING_PAGE = 'Incoming Requests';

// Pages that are reachable from inside a portal (a dashboard card, a document
// view, a notification link) but are never listed in a navigation menu. The
// portal sidebars list their pages explicitly; the workspace groups below must
// not add these back for any role.
export const NAVIGATION_HIDDEN_PAGES = new Set([
  PROCUREMENT_PROCESSING_PAGE,
  'Department Overview',
  'Department Users'
]);

export const PROCUREMENT_PAGES = [
  'Overview',
  RECEIVED_REQUESTS_PAGE,
  PROCUREMENT_PROCESSING_PAGE,
  PROCUREMENT_COMMITTEE_PAGE,
  'RFQs',
  'Email Inbox',
  'Messages',
  INTERNAL_MEETINGS_PAGE,
  'Notifications',
  PURCHASE_ORDERS_PAGE,
  PAYMENT_DOCUMENTS_PAGE,
  'Goods receipts',
  'Suppliers',
  'Stock overview',
  'Stock movements',
  'Store requests',
  DOCUMENT_ARCHIVE_PAGE
];

const ADMIN_WORKSPACE_PAGES = new Set([
  ...PROCUREMENT_PAGES,
  'Users',
  ACCESS_CONTROL_PAGE,
  'Audit logs',
  PROFILE_PAGE
]);

// Older notification links may use the longer stock page name.
const PAGE_ALIASES = {
  'Department Requests': 'Requests from Supervisors',
  'Department Stock Overview': 'Stock Overview',
  'Department Procurement Requests': 'Procurement Requests',
  [SUPERVISOR_INCOMING_PAGE]: 'Approvals',
  'Supervisor Incoming Requests': 'Approvals',
  // Older Stock Keeper links keep working but open the redesigned pages.
  'Requests to Issue': 'Requests from Supervisors',
  'List of Requesters': 'Requests from Supervisors',
  'Notification': 'Notifications',
  // The Requester role was merged into Supervisor. Old Requester dashboards and
  // page names now resolve to the equivalent Supervisor page.
  'Requester Dashboard': 'Supervisor Dashboard',
  Requesters: 'Department Users',
  // Existing bookmarks/links continue to open the unified Profile page.
  'My Profile': PROFILE_PAGE
};

export function canonicalPage(page) {
  return PAGE_ALIASES[page] || page;
}

const restrictedPages = {
  Approvals: ['admin'],
  'Stock movements': ['admin', 'procurement', 'storekeeper'],
  [RECEIVED_REQUESTS_PAGE]: ['admin', 'procurement'],
  [PROCUREMENT_PROCESSING_PAGE]: ['admin', 'procurement'],
  'Email Inbox': ['admin', 'procurement'],
  Messages: ['admin', 'procurement'],
  [INTERNAL_MEETINGS_PAGE]: ['admin', 'procurement', 'committee', 'approver', 'finance', 'supervisor', 'storekeeper', 'petty_cash'],
  [PROCUREMENT_COMMITTEE_PAGE]: ['admin', 'procurement', 'committee', 'finance'],
  [PURCHASE_ORDERS_PAGE]: ['admin', 'procurement'],
  [PAYMENT_DOCUMENTS_PAGE]: ['admin', 'procurement'],
  Users: ['admin'],
  [ACCESS_CONTROL_PAGE]: ['admin'],
  'Audit logs': ['auditor']
};

const ROLE_LABELS = {
  admin: 'Administrator',
  supervisor: 'Reviewer (Supervisor)',
  requestor: 'Requester',
  storekeeper: 'Stock Keeper',
  approver: 'Approver',
  procurement: 'Procurement',
  finance: 'Finance',
  committee: 'Committee Member',
  petty_cash: 'Petty Cash',
  auditor: 'Auditors'
};

export function portalForRole(role) {
  if (['admin', 'procurement', 'committee', 'auditor'].includes(role)) {
    return PORTALS.ADMIN;
  }
  if (role === 'supervisor') return PORTALS.SUPERVISOR;
  // The Requester role was merged into Supervisor; legacy `requestor` accounts
  // therefore open the Supervisor portal.
  if (role === 'requestor') return PORTALS.SUPERVISOR;
  if (role === 'storekeeper') return PORTALS.STOCKKEEPER;
  if (role === 'finance') return PORTALS.FINANCE;
  if (role === 'approver') return PORTALS.HOD;
  if (role === 'petty_cash') return PORTALS.PETTY_CASH;
  return null;
}

export function roleLabel(role) {
  return ROLE_LABELS[role] || String(role || 'Unknown').replace(/^\w/, (letter) => letter.toUpperCase());
}

export function roleLabelForUser(user) {
  const roles = rolesForUser(user);
  return roles.length ? roles.map(roleLabel).join(' · ') : roleLabel(user?.role);
}

export function defaultPageForPortal(portal) {
  if (portal === PORTALS.ADMIN) return 'Overview';
  if (portal === PORTALS.SUPERVISOR) return 'Supervisor Dashboard';
  if (portal === PORTALS.REQUESTER) return 'Requester Dashboard';
  if (portal === PORTALS.STOCKKEEPER) return 'Dashboard';
  if (portal === PORTALS.FINANCE) return 'Finance Dashboard';
  if (portal === PORTALS.HOD) return 'HOD Dashboard';
  if (portal === PORTALS.PETTY_CASH) return 'Petty Cash Dashboard';
  if (portal === PORTALS.SUPPLIER) return 'RFQ';
  if (portal === PORTALS.RESPONSE) return 'Response';
  if (portal === PORTALS.COMMITTEE_REVIEW) return 'Review';
  if (portal === PORTALS.SUPPLIER_PRICING) return 'Quote';
  if (portal === PORTALS.PURCHASE_ORDER_APPROVAL) return 'Approval';
  if (portal === PORTALS.EMERGENCY_PAYMENT_APPROVAL) return 'Emergency Approval';
  if (portal === PORTALS.PETTY_CASH_PAYMENT_CONFIRMATION) return 'Payment Confirmation';
  return null;
}

export function defaultPageForRole(role) {
  if (role === 'auditor') return 'Audit logs';
  return defaultPageForPortal(portalForRole(role));
}

// The public pricing link is authorized by its token, never by a staff role.
const SUPPLIER_PRICING_PAGE_NAMES = new Set(SUPPLIER_PRICING_PAGES.flatMap((page) => [page, page.toLowerCase()]));
const PETTY_CASH_PAYMENT_CONFIRMATION_PAGE_NAMES = new Set(
  PETTY_CASH_PAYMENT_CONFIRMATION_PAGES.flatMap((page) => [page, page.toLowerCase()])
);

// Pages below belong to another role's portal. The Administrator shell may
// still own shared pages such as Messages and Notifications, which are also
// listed by the department portals.
const OTHER_PORTAL_PAGES = new Set([
  ...SUPERVISOR_PAGES, ...REQUESTER_PAGES, ...STOCKKEEPER_PAGES,
  ...FINANCE_PAGES, ...HOD_PAGES, ...PETTY_CASH_PAGES
]);

const PAGE_PERMISSIONS = {
  Overview: [
    ['manage', 'PurchaseOrder'], ['manage', 'Supplier'], ['manage', 'Inventory']
  ],
  [RECEIVED_REQUESTS_PAGE]: [['review', 'ProcurementRequest']],
  [PROCUREMENT_PROCESSING_PAGE]: [['review', 'ProcurementRequest']],
  [PROCUREMENT_COMMITTEE_PAGE]: [['manage', 'RFQ']],
  RFQs: [['manage', 'RFQ'], ['review', 'Quotation']],
  'Email Inbox': [['manage', 'RFQ']],
  Messages: [['read', 'Message', 'own']],
  'Department Messages': [['read', 'Message', 'own']],
  [INTERNAL_MEETINGS_PAGE]: [['read', 'Meeting']],
  [STOCK_MANAGEMENT_PAGE]: [['manage', 'Stock Management']],
  Notifications: [['read', 'Notification', 'own']],
  [PURCHASE_ORDERS_PAGE]: [['manage', 'PurchaseOrder']],
  [PAYMENT_DOCUMENTS_PAGE]: [['manage', 'PurchaseOrder'], ['read', 'Payment']],
  'Goods receipts': [['manage', 'GoodsReceipt'], ['manage', 'Inventory']],
  Suppliers: [['read', 'Supplier']],
  'Stock overview': [['read', 'Inventory']],
  'Stock movements': [['read', 'Inventory']],
  'Store requests': [['read', 'Inventory']],
  Users: [['manage', 'Users']],
  [ACCESS_CONTROL_PAGE]: [['manage', 'Roles'], ['manage', 'Permissions']],
  'Audit logs': [['read', 'AuditLog']],
  [SETTINGS_PAGE]: [['manage', 'Settings']],
  Requisitions: [['review', 'Requisition']],
  Approvals: [['review', 'Requisition']],
  'Requester Dashboard': [['read', 'Requisition', 'own']],
  'My Procurement Requests': [['read', 'Requisition', 'own']],
  'Create Purchase Request': [['create', 'Requisition', 'own']],
  'Supervisor Dashboard': [['review', 'Requisition']],
  'Department Overview': [['read', 'DepartmentUser']],
  'My Department': [['read', 'DepartmentUser'], ['read', 'Requisition']],
  'Department Users': [['read', 'DepartmentUser']],
  Requesters: [['read', 'DepartmentUser']],
  'Procurement Requests': [['review', 'Requisition']],
  'Stock Overview': [['read', 'Inventory']],
  'My Stock Requests': [['read', 'Inventory']],
  'Good Received Notes': [['review', 'GoodsReceipt']],
  'Stock In': [['read', 'Inventory']],
  'Pending GRNs': [['read', 'Inventory']],
  'Stock Out': [['read', 'Inventory']],
  'Requests from Supervisors': [['review', 'Requisition'], ['read', 'Inventory']],
  'Display before delivery': [['read', 'Inventory']],
  'Bin Card': [['read', 'Inventory']],
  'Inventory Reports': [['read', 'Inventory']],
  'Finance Dashboard': [['read', 'Payment']],
  'Payment Requests': [['read', 'Payment']],
  'All Documents': [['read', 'Payment']],
  [DOCUMENT_ARCHIVE_PAGE]: [['read', 'DocumentArchive']],
  Reports: [['read', 'Payment']],
  'HOD Dashboard': [['review', 'Requisition'], ['read', 'Payment']],
  'PO Approvals': [['review', 'Requisition']],

  'Petty Cash Dashboard': [['read', 'Payment']],
  Instructions: [['read', 'Payment']],
  'Emergency Requests': [['read', 'EmergencyPayment'], ['manage', 'EmergencyPayment']],
  'Payment Records': [['read', 'Payment']],
  Ledger: [['read', 'Payment']],
  Dashboard: [['read', 'Inventory']]
};

// Every staff portal owns a page list. A user can open a page when that page
// belongs to one of the user's portals AND their effective permissions satisfy
// PAGE_PERMISSIONS. Pages owned by exactly one portal are the signal used to
// derive portals for custom roles and direct permission grants: shared pages
// (Messages, Notifications, Document Archive, Profile, Stock Management) never
// grant a portal on their own, so reading a message or notification cannot leak
// another portal.
const PORTAL_PAGE_LISTS = {
  [PORTALS.ADMIN]: new Set([...PROCUREMENT_PAGES, ...ADMIN_WORKSPACE_PAGES, STOCK_MANAGEMENT_PAGE]),
  [PORTALS.SUPERVISOR]: new Set(SUPERVISOR_PAGES),
  [PORTALS.STOCKKEEPER]: new Set(STOCKKEEPER_PAGES),
  [PORTALS.FINANCE]: new Set([...FINANCE_PAGES, PROCUREMENT_COMMITTEE_PAGE]),
  [PORTALS.HOD]: new Set(HOD_PAGES),
  [PORTALS.PETTY_CASH]: new Set(PETTY_CASH_PAGES)
};

export const PORTAL_DISTINCTIVE_PAGES = Object.fromEntries(
  Object.entries(PORTAL_PAGE_LISTS).map(([portal, pages]) => [
    portal,
    [...pages].filter((page) => Object.entries(PORTAL_PAGE_LISTS).every(([other, otherPages]) =>
      other === portal || !otherPages.has(page)
    ))
  ])
);

// Roles with a fixed shell. Any other role slug in `user.roles` is a custom
// role whose workspace is derived from the permissions assigned to that role.
const BUILT_IN_ROLES = new Set([
  'admin', 'procurement', 'committee', 'auditor', 'supervisor', 'requestor',
  'storekeeper', 'finance', 'approver', 'petty_cash'
]);

export const ROLE_DASHBOARD_PAGES = [
  'Overview',
  'Supervisor Dashboard',
  'Requester Dashboard',
  'Finance Dashboard',
  'HOD Dashboard',
  'Petty Cash Dashboard'
];

const WORKSPACE_PAGE_GROUPS = [
  {
    section: 'PROCUREMENT',
    pages: [
      'Overview', RECEIVED_REQUESTS_PAGE, PROCUREMENT_PROCESSING_PAGE, PROCUREMENT_COMMITTEE_PAGE,
      'RFQs', 'Email Inbox', 'Messages', INTERNAL_MEETINGS_PAGE, 'Notifications', PURCHASE_ORDERS_PAGE,
      PAYMENT_DOCUMENTS_PAGE, 'Goods receipts', 'Suppliers'
    ]
  },
  { section: 'INVENTORY', pages: ['Stock overview', 'Stock movements', 'Goods receipts', 'Store requests'] },
  { section: 'ADMINISTRATION', pages: ['Users', ACCESS_CONTROL_PAGE, 'Audit logs', PROFILE_PAGE] },
  { section: 'SUPERVISOR', pages: SUPERVISOR_NAV_PAGES },
  { section: 'STOCK KEEPER', pages: STOCKKEEPER_PAGES },
  { section: 'FINANCE', pages: FINANCE_PAGES },
  { section: 'APPROVER', pages: HOD_PAGES },
  { section: 'PETTY CASH', pages: PETTY_CASH_PAGES }
];

export function rolesForUser(user) {
  if (!user || typeof user !== 'object') return [];
  const assigned = [...(user.roles || []), ...(user.roleSlugs || [])].filter(Boolean);
  return [...new Set(assigned.length ? assigned : [user.role].filter(Boolean))];
}

export function hasPaymentApprovalPermission(user) {
  return Array.isArray(user?.permissions) && user.permissions.some((permission) =>
    permission.action === 'approve' && permission.subject === 'Payment' && !permission.ownUserOnly
  );
}

function portalsForPermissions(permissions) {
  if (!Array.isArray(permissions) || !permissions.length) return [];
  const grants = { permissions };
  return Object.entries(PORTAL_DISTINCTIVE_PAGES)
    .filter(([, pages]) => pages.some((page) =>
      hasPagePermission(grants, PAGE_PERMISSIONS[page] || [])
    ))
    .map(([portal]) => portal);
}

function permissionKeysForPortal(portal) {
  return new Set((PORTAL_DISTINCTIVE_PAGES[portal] || []).flatMap((page) =>
    (PAGE_PERMISSIONS[page] || []).map(([action, subject]) => `${action}:${subject}`)
  ));
}

// Custom roles have no hardcoded sidebar or portal. Their permissions, and any
// permission an administrator added on top of a built-in role's defaults,
// decide which additional portal workspaces they open. A permission that is
// already used by one of the user's built-in portals (such as Read Inventory)
// stays inside those portals rather than leaking another portal's pages.
export function permissionDerivedPortalsForUser(user) {
  if (!user || typeof user !== 'object') return [];
  const basePortals = rolesForUser(user).map(portalForRole).filter(Boolean);
  const baseKeys = new Set(basePortals.flatMap((portal) => [...permissionKeysForPortal(portal)]));
  const customRoles = rolesForUser(user).filter((role) => !BUILT_IN_ROLES.has(role));
  const permissionBySlug = new Map((user.permissions || []).map((permission) =>
    [permission.actionSlug, permission]
  ));
  const grantSets = [];
  for (const role of customRoles) {
    const roleGrants = user.rolePermissions?.[role];
    grantSets.push(Array.isArray(roleGrants)
      ? roleGrants
      : [...permissionBySlug.values()]);
  }
  grantSets.push((user.permissions || []).filter((permission) => permission.addedByAdmin));
  const directSlugs = new Set(user.directPermissionSlugs || []);
  if (directSlugs.size) {
    grantSets.push((user.permissions || []).filter((permission) =>
      directSlugs.has(permission.actionSlug)
      && !['manage_users', 'approve_payments'].includes(permission.actionSlug)
    ));
  }
  const portals = [];
  for (const grants of grantSets) {
    for (const portal of portalsForPermissions(grants)) {
      const addsNewPermission = [...permissionKeysForPortal(portal)]
        .some((key) => !baseKeys.has(key));
      if (addsNewPermission) portals.push(portal);
    }
  }
  return [...new Set(portals)];
}

export function portalsForUser(user) {
  const portals = rolesForUser(user).map(portalForRole).filter(Boolean);
  if (hasPaymentApprovalPermission(user)) portals.push(PORTALS.FINANCE);
  if (canAccessPermission(user, 'manage', 'Users')) portals.push(PORTALS.ADMIN);
  portals.push(...permissionDerivedPortalsForUser(user));
  return [...new Set(portals)];
}

export function portalForPage(user, page, currentPortal = null) {
  const target = canonicalPage(page);
  const roles = rolesForUser(user);
  const availablePortals = portalsForUser(user);
  if (currentPortal && !availablePortals.includes(currentPortal)) return null;
  if (target === 'Dashboard') {
    return availablePortals.includes(PORTALS.STOCKKEEPER) ? PORTALS.STOCKKEEPER : null;
  }
  const pageGroups = [
    [PORTALS.ADMIN, [
      'Overview', RECEIVED_REQUESTS_PAGE, PROCUREMENT_PROCESSING_PAGE,
      PROCUREMENT_COMMITTEE_PAGE, 'RFQs', 'Email Inbox', 'Messages', INTERNAL_MEETINGS_PAGE, 'Notifications',
      PURCHASE_ORDERS_PAGE, PAYMENT_DOCUMENTS_PAGE, 'Goods receipts', 'Suppliers', 'Stock overview',
      'Stock movements', 'Store requests', 'Users', ACCESS_CONTROL_PAGE, 'Audit logs', DOCUMENT_ARCHIVE_PAGE, PROFILE_PAGE
    ]],
    [PORTALS.SUPERVISOR, SUPERVISOR_PAGES],
    [PORTALS.STOCKKEEPER, STOCKKEEPER_PAGES],
    [PORTALS.FINANCE, FINANCE_PAGES],
    [PORTALS.HOD, HOD_PAGES],
    [PORTALS.PETTY_CASH, PETTY_CASH_PAGES],
    [PORTALS.ADMIN, PROCUREMENT_PAGES]
  ];
  const matchingPortals = pageGroups
    .filter(([, pages]) => pages.includes(target))
    .map(([portal]) => portal)
    .filter((portal, index, list) => list.indexOf(portal) === index);
  const assignedMatches = matchingPortals.filter((portal) => availablePortals.includes(portal));
  if (assignedMatches.includes(currentPortal)) return currentPortal;
  for (const role of roles) {
    const rolePortal = portalForRole(role);
    if (assignedMatches.includes(rolePortal)) return rolePortal;
  }
  if (assignedMatches.length && hasPagePermission(user, PAGE_PERMISSIONS[target] || [])) {
    return assignedMatches[0];
  }
  return availablePortals.includes(currentPortal) ? currentPortal : availablePortals[0] || null;
}

function actionIsAllowed(granted, requested) {
  if (granted === 'manage' || granted === requested) return true;
  return requested === 'read' && ['review', 'approve'].includes(granted);
}

function hasPagePermission(user, requirements) {
  if (!Array.isArray(user?.permissions)) return false;
  return requirements.some(([action, subject, scope = 'all']) =>
    canAccessPermission(user, action, subject, scope)
  );
}

export function canAccessPermission(user, action, subject, scope = 'all') {
  if (!Array.isArray(user?.permissions)) return false;
  return user.permissions.some((granted) =>
    granted.subject === subject && actionIsAllowed(granted.action, action)
    && (scope === 'own' || !granted.ownUserOnly)
  );
}

export function canAccessPage(roleOrUser, page) {
  // Before /auth/me resolves there is no session, so no staff page may open.
  if (!roleOrUser) return false;
  const user = roleOrUser && typeof roleOrUser === 'object' ? roleOrUser : null;
  const role = user ? user.role : roleOrUser;
  const target = canonicalPage(page);
  if (target === INTERNAL_MEETINGS_PAGE
    && (!user || !canAccessPermission(user, 'read', INTERNAL_CONFERENCING_PERMISSION_SUBJECT))) {
    return false;
  }
  if (user) {
    const assignedRoles = rolesForUser(user);
    if (!assignedRoles.length) return false;
    if (target === 'Dashboard' && assignedRoles.length > 1) {
      return assignedRoles.includes('storekeeper')
        && hasPagePermission(user, PAGE_PERMISSIONS.Dashboard || []);
    }
    // Staff may reach their personal profile, except accounts limited to the
    // Requester role, whose workspace is intentionally restricted.
    if (target === PROFILE_PAGE) return assignedRoles.some((assignedRole) => assignedRole !== 'requestor');
    // Public supplier links and signed response pages are never staff pages.
    if (SUPPLIER_PRICING_PAGE_NAMES.has(target)
      || target === 'Response' || target === 'Review' || target === 'Quote'
      || target === 'Approval') return false;
    if (target === 'Users') return canAccessPermission(user, 'manage', 'Users');
    // Audit logs are an Auditor-only workspace page, even when an Administrator
    // happens to hold the underlying read permission.
    if (target === 'Audit logs') {
      return assignedRoles.includes('auditor')
        && hasPagePermission(user, PAGE_PERMISSIONS['Audit logs'] || []);
    }
    // Every page a user sees must be inside one of their portals AND backed by
    // an effective permission assigned to the user through a role or directly.
    // This makes newly assigned role permissions visible immediately and hides
    // pages whose last supporting permission was removed.
    const pageInAssignedPortal = portalsForUser(user).some((portal) => {
      const portalPages = PORTAL_PAGE_LISTS[portal];
      if (!portalPages || !portalPages.has(target)) return false;
      if (portal === PORTALS.ADMIN && (
        ADMIN_HIDDEN_PAGES.has(target)
        || (OTHER_PORTAL_PAGES.has(target)
          && !PROCUREMENT_PAGES.includes(target)
          && target !== STOCK_MANAGEMENT_PAGE)
      )) return false;
      return true;
    });
    if (!pageInAssignedPortal) return false;
    return hasPagePermission(user, PAGE_PERMISSIONS[target] || []);
  }
  // The response form is public and token-gated; it has no staff role.
  if (role === PORTALS.RESPONSE) return RESPONSE_PAGES.includes(target);
  if (role === PORTALS.COMMITTEE_REVIEW) return COMMITTEE_REVIEW_PAGES.includes(target);
  if (role === PORTALS.SUPPLIER_PRICING) return SUPPLIER_PRICING_PAGE_NAMES.has(target);
  // No back-office role may open the public supplier pricing page through the
  // staff shell; the signed token is the only credential for that portal.
  if (SUPPLIER_PRICING_PAGE_NAMES.has(target)) return false;
  if (role === PORTALS.PURCHASE_ORDER_APPROVAL) return ['Approval'].includes(target);
  if (role === PORTALS.EMERGENCY_PAYMENT_APPROVAL) return ['Emergency Approval'].includes(target);
  if (role === PORTALS.PETTY_CASH_PAYMENT_CONFIRMATION) {
    return PETTY_CASH_PAYMENT_CONFIRMATION_PAGE_NAMES.has(target);
  }
  // The confirmation form is authorized by its signed token, never by a staff
  // session. No back-office role may open it through the dashboard shell.
  if (PETTY_CASH_PAYMENT_CONFIRMATION_PAGE_NAMES.has(target)) return false;

  const portal = portalForRole(role);
  // Every authenticated staff account owns the same personal Profile page,
  // including roles that otherwise share the restricted Administrator shell.
  if (target === PROFILE_PAGE) return Boolean(portal) && role !== 'requestor';
  if (role === 'auditor') {
    const auditorPageAllowed = target === 'Audit logs';
    const requirements = PAGE_PERMISSIONS[target];
    return auditorPageAllowed && (!user || !requirements || hasPagePermission(user, requirements));
  }
  if (role === 'admin') {
    return !ADMIN_HIDDEN_PAGES.has(target)
      && (!OTHER_PORTAL_PAGES.has(target) || PROCUREMENT_PAGES.includes(target));
  }
  if (role === 'procurement') return PROCUREMENT_PAGES.includes(target);
  if (role === 'committee') {
    return [
      PROCUREMENT_COMMITTEE_PAGE, 'RFQs', 'Messages', INTERNAL_MEETINGS_PAGE,
      'Notifications', DOCUMENT_ARCHIVE_PAGE
    ].includes(target);
  }
  // Department portals use their own page lists; the admin-side restricted
  // pages only apply to Administrator-side roles.
  if (portal === PORTALS.SUPERVISOR) {
    const allowed = SUPERVISOR_PAGES.includes(target);
    return allowed && (!user || !PAGE_PERMISSIONS[target] || hasPagePermission(user, PAGE_PERMISSIONS[target]));
  }
  if (portal === PORTALS.REQUESTER) {
    const allowed = REQUESTER_PAGES.includes(target);
    return allowed && (!user || !PAGE_PERMISSIONS[target] || hasPagePermission(user, PAGE_PERMISSIONS[target]));
  }
  if (portal === PORTALS.STOCKKEEPER) {
    const allowed = STOCKKEEPER_PAGES.includes(target);
    return allowed && (!user || !PAGE_PERMISSIONS[target] || hasPagePermission(user, PAGE_PERMISSIONS[target]));
  }
  if (portal === PORTALS.FINANCE) {
    const allowed = FINANCE_PAGES.includes(target) || target === PROCUREMENT_COMMITTEE_PAGE;
    return allowed && (!user || !PAGE_PERMISSIONS[target] || hasPagePermission(user, PAGE_PERMISSIONS[target]));
  }
  if (portal === PORTALS.HOD) {
    const allowed = HOD_PAGES.includes(target);
    return allowed && (!user || !PAGE_PERMISSIONS[target] || hasPagePermission(user, PAGE_PERMISSIONS[target]));
  }
  if (portal === PORTALS.PETTY_CASH) {
    const allowed = PETTY_CASH_PAGES.includes(target);
    return allowed && (!user || !PAGE_PERMISSIONS[target] || hasPagePermission(user, PAGE_PERMISSIONS[target]));
  }
  if (portal === PORTALS.SUPPLIER) return SUPPLIER_PAGES.includes(target);
  if (portal === PORTALS.RESPONSE) return RESPONSE_PAGES.includes(target);

  const allowedRoles = restrictedPages[target];
  if (allowedRoles && !allowedRoles.includes(role)) return false;
  if (portal === PORTALS.ADMIN) {
    if (ADMIN_HIDDEN_PAGES.has(target)) return false;
    // Administrator keeps full access to all remaining pages; Procurement only
    // gets its own pages. Other back-office roles share this shell but remain
    // subject to the role-specific backend authorization on each action.
    const allowed = role === 'procurement' ? PROCUREMENT_PAGES.includes(target) : true;
    return allowed && (!user || !PAGE_PERMISSIONS[target] || hasPagePermission(user, PAGE_PERMISSIONS[target]));
  }
  return !allowedRoles || allowedRoles.includes(role);
}

// A user with several roles has exactly one dashboard: the combined Dashboard.
// Any older link to a single role's dashboard resolves to that one page.
export function resolvePageForUser(user, page) {
  let target = canonicalPage(page);
  const roles = rolesForUser(user);
  // Legacy Requester bookmarks pointed at `#/requester/Messages`. The Requester
  // portal is now the Supervisor portal, where messaging is the
  // "Department Messages" page. Only redirect when the user has no other role
  // that owns the shared "Messages" page (Administrator side).
  if (target === 'Messages' && roles.includes('supervisor')
    && !roles.some((role) => ['admin', 'procurement', 'committee'].includes(role))
    && SUPERVISOR_PAGES.includes('Department Messages')) {
    target = 'Department Messages';
  }
  if (rolesForUser(user).length > 1 && ROLE_DASHBOARD_PAGES.includes(target)
    && canAccessPage(user, 'Dashboard')) {
    return 'Dashboard';
  }
  return target;
}

export function defaultPageForUser(user) {
  const roles = rolesForUser(user);
  if (!roles.length) return null;
  const prioritizedRoles = [
    ...(roles.includes(user.role) ? [user.role] : []),
    ...roles.filter((role) => role !== user.role)
  ];
  const candidates = [];
  for (const role of prioritizedRoles) {
    const rolePages = role === 'admin'
      ? ['Overview', RECEIVED_REQUESTS_PAGE, 'Users', ACCESS_CONTROL_PAGE, 'Messages', 'Notifications', PROFILE_PAGE]
      : role === 'procurement'
        ? [...PROCUREMENT_PAGES]

        : role === 'committee' ? [PROCUREMENT_COMMITTEE_PAGE, 'RFQs', 'Messages', INTERNAL_MEETINGS_PAGE, 'Notifications', PROFILE_PAGE]
          : role === 'auditor' ? ['Audit logs', PROFILE_PAGE]
            : portalForRole(role) === PORTALS.SUPERVISOR ? SUPERVISOR_PAGES
              : portalForRole(role) === PORTALS.REQUESTER ? REQUESTER_PAGES
                : portalForRole(role) === PORTALS.STOCKKEEPER ? STOCKKEEPER_PAGES
                  : portalForRole(role) === PORTALS.FINANCE ? FINANCE_PAGES
                    : portalForRole(role) === PORTALS.HOD ? HOD_PAGES
                      : portalForRole(role) === PORTALS.PETTY_CASH ? PETTY_CASH_PAGES : [];
    candidates.push(...rolePages);
  }
  candidates.push(...WORKSPACE_PAGE_GROUPS.flatMap((group) => group.pages));
  candidates.push(PROFILE_PAGE);
  return [...new Set(candidates)].find((candidate) => canAccessPage(user, candidate)) || PROFILE_PAGE;
}

// After a stored route loses its portal (or a role is removed), the shell must
// recover to a route the account still owns. Stay in the current portal when
// that portal is assigned and its dashboard is permitted; otherwise use the
// first permitted page across the account's remaining roles.
export function recoveryTargetForUser(user, portal) {
  if (!user || !rolesForUser(user).length) return { portal: null, page: null };
  const requestedPortalIsAssigned = Boolean(portal && portalsForUser(user).includes(portal));
  const portalDefaultPage = requestedPortalIsAssigned ? defaultPageForPortal(portal) : null;
  if (portalDefaultPage
    && canAccessPage(user, portalDefaultPage)
    && portalForPage(user, portalDefaultPage, portal) === portal) {
    return { portal, page: portalDefaultPage };
  }
  const page = defaultPageForUser(user);
  return { portal: page ? portalForPage(user, page) : null, page };
}

export function workspacePageGroupsForUser(user) {
  if (rolesForUser(user).length > 1) return [];
  const seen = new Set();
  return WORKSPACE_PAGE_GROUPS.map((group) => ({
    section: group.section,
    pages: group.pages.filter((page) => {
      if (seen.has(page) || NAVIGATION_HIDDEN_PAGES.has(page) || !canAccessPage(user, page)) return false;
      seen.add(page);
      return true;
    })
  })).filter((group) => group.pages.length);
}

// Display names for pages whose internal name differs from what users see.
// The internal name stays unchanged so routes, permissions and counts keep working.
const PAGE_DISPLAY_LABELS = {
  Overview: 'Dashboard',
  Instructions: 'Request form from Finance'
};

export function pageDisplayLabel(page) {
  return PAGE_DISPLAY_LABELS[page] || page;
}
