export const PORTALS = {
  ADMIN: 'admin',
  SUPERVISOR: 'supervisor',
  REQUESTER: 'requester',
  STOCKKEEPER: 'stockkeeper',
  HOD: 'hod',
  FINANCE: 'finance',
  PETTY_CASH: 'petty-cash'
};

// `requestor` is retained only for the legacy database ENUM and existing rows;
// the Requester role has been merged into Supervisor, so it is never assignable.
export const USER_ROLES = [
  'admin',
  'supervisor',
  'requestor',
  'approver',
  'procurement',
  'storekeeper',
  'finance',
  'committee',
  'petty_cash',
  'auditor'
];

// Roles an administrator can assign or seed. `requestor` is deliberately
// excluded because Supervisors now create and track their own requests.
export const ASSIGNABLE_ROLES = USER_ROLES.filter((role) => role !== 'requestor');

export const PORTAL_ROLES = new Set([
  PORTALS.ADMIN, PORTALS.SUPERVISOR, PORTALS.REQUESTER, PORTALS.STOCKKEEPER,
  PORTALS.HOD, PORTALS.FINANCE, PORTALS.PETTY_CASH
]);
export const DEPARTMENT_ROLES = new Set([
  'supervisor', 'storekeeper', 'approver'
]);

const PORTAL_BY_ROLE = {
  admin: PORTALS.ADMIN,
  approver: PORTALS.HOD,
  procurement: PORTALS.ADMIN,
  finance: PORTALS.FINANCE,
  committee: PORTALS.ADMIN,
  supervisor: PORTALS.SUPERVISOR,
  // Legacy Requester accounts now open the Supervisor portal (the role merged).
  requestor: PORTALS.SUPERVISOR,
  storekeeper: PORTALS.STOCKKEEPER,
  petty_cash: PORTALS.PETTY_CASH,
  auditor: PORTALS.ADMIN
};

const ROLE_LABELS = {
  admin: 'Administrator',
  approver: 'Approver',
  procurement: 'Procurement',
  supervisor: 'Reviewer (Supervisor)',
  requestor: 'Requester',
  storekeeper: 'Stock Keeper',
  finance: 'Finance',
  petty_cash: 'Petty Cash',
  auditor: 'Auditors'
};

export function portalForRole(role) {
  return PORTAL_BY_ROLE[role] || null;
}

export function roleLabel(role) {
  return ROLE_LABELS[role] || String(role || '').replace(/^\w/, (letter) => letter.toUpperCase());
}

export function withPortalIdentity(user) {
  if (!user) return user;
  const role = user.role;
  return {
    ...user,
    role,
    roleLabel: roleLabel(role),
    portal: portalForRole(role),
    departmentId: user.departmentId ?? user.department_id ?? null
  };
}
