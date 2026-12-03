export const PORTALS = {
  ADMIN: 'admin',
  SUPERVISOR: 'supervisor',
  REQUESTER: 'requester',
  STOCKKEEPER: 'stockkeeper',
  HOD: 'hod',
  FINANCE: 'finance',
  PETTY_CASH: 'petty-cash'
};

// `requestor` is the existing database value; the UI calls this role Requester.
export const USER_ROLES = [
  'admin',
  'supervisor',
  'requestor',
  'approver',
  'procurement',
  'storekeeper',
  'finance',
  'committee',
  'head_of_department',
  'petty_cash'
];

export const PORTAL_ROLES = new Set([
  PORTALS.ADMIN, PORTALS.SUPERVISOR, PORTALS.REQUESTER, PORTALS.STOCKKEEPER,
  PORTALS.HOD, PORTALS.FINANCE, PORTALS.PETTY_CASH
]);
export const DEPARTMENT_ROLES = new Set([
  'supervisor', 'requestor', 'storekeeper', 'head_of_department'
]);

const PORTAL_BY_ROLE = {
  admin: PORTALS.ADMIN,
  approver: PORTALS.ADMIN,
  procurement: PORTALS.ADMIN,
  finance: PORTALS.FINANCE,
  committee: PORTALS.ADMIN,
  supervisor: PORTALS.SUPERVISOR,
  requestor: PORTALS.REQUESTER,
  storekeeper: PORTALS.STOCKKEEPER,
  head_of_department: PORTALS.HOD,
  petty_cash: PORTALS.PETTY_CASH
};

const ROLE_LABELS = {
  admin: 'Administrator',
  procurement: 'Procurement Officer',
  supervisor: 'Department Supervisor',
  requestor: 'Requester',
  storekeeper: 'Stock Keeper',
  head_of_department: 'Head of Department',
  finance: 'Finance Officer',
  petty_cash: 'Petty Cash Officer'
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
