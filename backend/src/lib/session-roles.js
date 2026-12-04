import { portalForRole } from '../utils/roles.js';

// The frontend names the workspace it is currently showing with this header.
// It can only select a role that is actually assigned to the account, so it
// never grants access; it only decides which assigned role scopes the request.
export const ACTIVE_ROLE_HEADER = 'x-active-role';

function unique(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value))];
}

// Chooses the role that represents the account by default. The stored
// `users.role` column wins when it is still assigned; otherwise the account
// falls back to an assigned role that owns a portal so the user can sign in.
export function resolvePrimaryRole(storedRole, roles) {
  const assigned = unique(roles);
  if (!assigned.length) return storedRole || null;
  if (storedRole && assigned.includes(storedRole)) return storedRole;
  if (assigned.includes('admin')) return 'admin';
  return assigned.find((role) => portalForRole(role)) || assigned[0];
}

// Resolves the role set for one request. `requestedRole` comes from the
// active-workspace header and is honoured only when it is assigned.
export function resolveSessionRoles({ storedRole, roles, requestedRole }) {
  const assigned = unique(roles && roles.length ? roles : [storedRole]);
  const primaryRole = resolvePrimaryRole(storedRole, assigned);
  const requested = typeof requestedRole === 'string' ? requestedRole.trim() : '';
  const role = requested && assigned.includes(requested) ? requested : primaryRole;
  return { role, primaryRole, roles: assigned };
}

// Portal API prefixes each isolated role may reach. Roles that are absent here
// (Administrator, Procurement, Committee, Auditor) use the full API and rely on
// per-route guards instead. The shared profile, messaging and notification
// routers are mounted before this firewall and stay available to every role.
const SHARED_PATHS = ['/auth/me', '/profile', '/messages', '/notifications'];
const PORTAL_PATHS = {
  finance: ['/payments', '/portal/finance'],
  approver: ['/payments', '/portal/hod'],
  petty_cash: ['/payments', '/portal/petty-cash'],
  storekeeper: ['/exports', '/portal/stockkeeper'],
  supervisor: ['/exports', '/portal'],
  requestor: ['/exports', '/portal']
};

function matches(path, prefix) {
  return path === prefix || path.startsWith(`${prefix}/`);
}

// True when at least one assigned role may open the path. A user with several
// roles sees the union of their portals, never only the primary one.
export function portalPathAllowed(roles, path) {
  const assigned = unique(roles);
  if (!assigned.length) return false;
  if (assigned.some((role) => !PORTAL_PATHS[role])) return true;
  const prefixes = new Set(SHARED_PATHS);
  for (const role of assigned) for (const prefix of PORTAL_PATHS[role]) prefixes.add(prefix);
  return [...prefixes].some((prefix) => matches(path, prefix));
}
