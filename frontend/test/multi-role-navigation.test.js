import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  canAccessPage, defaultPageForUser, INTERNAL_CONFERENCING_PERMISSION_SUBJECT,
  INTERNAL_MEETINGS_PAGE, portalForPage, recoveryTargetForUser, rolesForUser
} from '../src/utils/access.js';
import { roleNavigationGroupsForUser } from '../src/utils/roleNavigation.js';

test('Overview navigation entries display as Dashboard', () => {
  const sidebar = readFileSync(new URL('../src/components/layout/Sidebar.jsx', import.meta.url), 'utf8');
  const roleNavigation = readFileSync(new URL('../src/utils/roleNavigation.js', import.meta.url), 'utf8');
  assert.match(sidebar, /\{\s*name:\s*'Overview',\s*label:\s*'Dashboard'/);
  assert.match(roleNavigation, /\['Overview', LayoutDashboard, 'Dashboard'\]/);
  assert.match(roleNavigation, /name\s*===\s*'Overview'\s*\?\s*'Dashboard'\s*:/);
});

test('Stock Keeper navigation exposes the signed GRN receipt queue and existing stock operations', () => {
  const user = {
    role: 'storekeeper',
    roles: ['storekeeper'],
    permissions: [{ action: 'read', subject: 'Inventory', ownUserOnly: false }]
  };
  const names = roleNavigationGroupsForUser(user).flatMap((group) => group.links.map((link) => link.name));
  assert.ok(names.includes('Pending GRNs'));
  assert.ok(names.includes('Stock In'));
  assert.ok(names.includes('Stock Out'));
  assert.ok(names.includes('Inventory Reports'));
});

// These grants mirror the role permissions in backend/src/seeds/permissions.js
// so the navigation test exercises the same permission filtering real users get.
const rolePermissions = {
  supervisor: [
    { action: 'read', subject: 'DepartmentUser', ownUserOnly: false },
    { action: 'read', subject: 'Inventory', ownUserOnly: false },
    { action: 'read', subject: 'DocumentArchive', ownUserOnly: false },
    { action: 'read', subject: 'Message', ownUserOnly: false },
    { action: 'read', subject: 'Notification', ownUserOnly: true },
    { action: 'review', subject: 'Requisition', ownUserOnly: false }
  ],
  requestor: [
    { action: 'read', subject: 'Requisition', ownUserOnly: true },
    { action: 'create', subject: 'Requisition', ownUserOnly: true },
    { action: 'read', subject: 'Message', ownUserOnly: false },
    { action: 'read', subject: 'Notification', ownUserOnly: true }
  ],
  approver: [
    { action: 'read', subject: 'Payment', ownUserOnly: false },
    { action: 'read', subject: 'DocumentArchive', ownUserOnly: false },
    { action: 'review', subject: 'Requisition', ownUserOnly: false },
    { action: 'read', subject: 'Message', ownUserOnly: false },
    { action: 'read', subject: 'Notification', ownUserOnly: true }
  ],
  finance: [
    { action: 'read', subject: 'Payment', ownUserOnly: false },
    { action: 'read', subject: 'Message', ownUserOnly: false },
    { action: 'read', subject: 'Notification', ownUserOnly: true }
  ],
  petty_cash: [
    { action: 'read', subject: 'Payment', ownUserOnly: false },
    { action: 'read', subject: 'EmergencyPayment', ownUserOnly: false },
    { action: 'manage', subject: 'EmergencyPayment', ownUserOnly: false },
    { action: 'read', subject: 'Message', ownUserOnly: false },
    { action: 'read', subject: 'Notification', ownUserOnly: true }
  ]
};

function permissionsFor(...roles) {
  const unique = new Map();
  for (const role of roles) {
    for (const permission of rolePermissions[role] || []) {
      unique.set(`${permission.action}:${permission.subject}:${permission.ownUserOnly}`, permission);
    }
  }
  return [...unique.values()];
}

function userFor(...roles) {
  return { role: roles[0], roles, permissions: permissionsFor(...roles) };
}

const approved = {
  supervisor: {
    section: 'SUPERVISOR WORKSPACE',
    portal: 'supervisor',
    links: [
      'Supervisor Dashboard', 'My Procurement Requests',
      'Stock Overview', 'Notifications', 'Document Archive', 'Profile'
    ]
  },
  approver: {
    section: 'DEPARTMENT WORKSPACE',
    portal: 'hod',
    links: ['HOD Dashboard', 'Requests from Supervisors', 'Payment Requests', 'PO Approvals', 'Messages', 'Notifications', 'Document Archive', 'Profile']

  },
  finance: {
    section: 'FINANCE WORKSPACE',
    portal: 'finance',
    links: ['Finance Dashboard', 'Payment Requests', 'Documents for payment', 'Messages', 'Notifications', 'Profile', 'Reports']
  },
  petty_cash: {
    section: 'PETTY CASH WORKSPACE',
    portal: 'petty-cash',
    links: ['Petty Cash Dashboard', 'Instructions', 'Emergency Requests', 'Notifications', 'Profile', 'Reports']
  }
};

const scenarios = [
  { name: 'SUPERVISOR only', roles: ['supervisor'], defaultPage: 'Supervisor Dashboard' },
  { name: 'APPROVER only', roles: ['approver'], defaultPage: 'HOD Dashboard' },
  {
    name: 'SUPERVISOR + APPROVER',
    roles: ['supervisor', 'approver'],
    defaultPage: 'Supervisor Dashboard'
  },
  {
    name: 'REQUESTER + SUPERVISOR',
    roles: ['requestor', 'supervisor'],
    defaultPage: 'Supervisor Dashboard'
  },
  {
    name: 'REQUESTER + SUPERVISOR + APPROVER',
    roles: ['requestor', 'supervisor', 'approver'],
    defaultPage: 'Supervisor Dashboard'
  },
  {
    name: 'FINANCE + PETTY CASH',
    roles: ['finance', 'petty_cash'],
    defaultPage: 'Finance Dashboard'
  }
];

for (const scenario of scenarios) {
  test(`${scenario.name} shows exactly the approved links for its assigned roles`, () => {
    const user = userFor(...scenario.roles);
    assert.deepEqual(rolesForUser(user), scenario.roles);

    const navigationRoles = [...new Set(scenario.roles.map((role) =>
      role === 'requestor' ? 'supervisor' : role
    ))];
    const expectedGroups = navigationRoles.map((role) => approved[role]);
    const groups = roleNavigationGroupsForUser(user);

    assert.deepEqual(groups.map((group) => group.role), navigationRoles);
    assert.deepEqual(groups.map((group) => group.section), expectedGroups.map((group) => group.section));
    assert.deepEqual(groups.map((group) => group.portal), expectedGroups.map((group) => group.portal));
    const expectedLinks = expectedGroups.map((group) => [...group.links]);
    const reviewerIndex = navigationRoles.indexOf('approver');
    const reviewerHasInventory = permissionsFor(...scenario.roles)
      .some((permission) => permission.action === 'read' && permission.subject === 'Inventory');
    if (reviewerIndex >= 0 && reviewerHasInventory) expectedLinks[reviewerIndex].splice(1, 0, 'Stock Overview');
    assert.deepEqual(groups.map((group) => group.links.map((link) => link.name)), expectedLinks);

    for (const group of groups) {
      assert.ok(navigationRoles.includes(group.role), `${group.section} belongs to an assigned role`);
      assert.equal(group.links.length > 0, true, `${group.section} must not be empty`);
      assert.equal(new Set(group.links.map((link) => link.name)).size, group.links.length,
        `${group.section} must not repeat a link`);
      for (const link of group.links) {
        assert.equal(link.portal, group.portal, `${link.name} keeps its portal`);
        assert.equal(canAccessPage(user, link.name), true, `${link.name} must be accessible`);
        assert.equal(portalForPage(user, link.name, link.portal), link.portal,
          `${link.name} must resolve back to the ${link.portal} portal`);
      }
    }

    assert.equal(defaultPageForUser(user), scenario.defaultPage);
    assert.equal(portalForPage(user, scenario.defaultPage), expectedGroups[0].portal);
  });
}

test('a removed portal recovers to a portal the account still owns', () => {
  const supervisor = userFor('supervisor');
  assert.deepEqual(recoveryTargetForUser(supervisor, 'finance'), {
    portal: 'supervisor', page: 'Supervisor Dashboard'
  });
  assert.deepEqual(recoveryTargetForUser(supervisor, 'supervisor'), {
    portal: 'supervisor', page: 'Supervisor Dashboard'
  });

  const supervisorAndApprover = userFor('supervisor', 'approver');
  assert.deepEqual(recoveryTargetForUser(supervisorAndApprover, 'hod'), {
    portal: 'hod', page: 'HOD Dashboard'
  });
  assert.deepEqual(recoveryTargetForUser(supervisorAndApprover, 'finance'), {
    portal: 'supervisor', page: 'Supervisor Dashboard'
  });
  assert.deepEqual(recoveryTargetForUser({ ...supervisorAndApprover, role: 'approver' }, 'finance'), {
    portal: 'hod', page: 'HOD Dashboard'
  });

  const requesterSupervisorApprover = userFor('requestor', 'supervisor', 'approver');
  assert.deepEqual(recoveryTargetForUser(requesterSupervisorApprover, 'petty-cash'), {
    portal: 'supervisor', page: 'Supervisor Dashboard'
  });

  const financeAndPettyCash = userFor('finance', 'petty_cash');
  assert.deepEqual(recoveryTargetForUser(financeAndPettyCash, 'finance'), {
    portal: 'finance', page: 'Finance Dashboard'
  });
  assert.deepEqual(recoveryTargetForUser(financeAndPettyCash, 'petty-cash'), {
    portal: 'petty-cash', page: 'Petty Cash Dashboard'
  });
  assert.deepEqual(recoveryTargetForUser(financeAndPettyCash, 'admin'), {
    portal: 'finance', page: 'Finance Dashboard'
  });

  assert.deepEqual(recoveryTargetForUser({ role: null, roles: [], permissions: [] }, 'finance'), {
    portal: null, page: null
  });
});

test('only an explicitly granted Stock Manager sees the central workspace link', () => {
  const user = userFor('admin');
  assert.equal(roleNavigationGroupsForUser(user)
    .some((group) => group.links.some((link) => link.name === 'Stock Management')), false);

  const manager = {
    ...user,
    permissions: [
      ...user.permissions,
      { action: 'manage', subject: 'Stock Management', ownUserOnly: false }
    ]
  };
  assert.equal(roleNavigationGroupsForUser(manager)
    .some((group) => group.links.some((link) => link.name === 'Stock Management')), true);
});

test('multi-role conferencing links appear only in assigned portals with the dedicated permission', () => {
  const user = userFor('supervisor', 'finance');
  const meetingPermissions = [
    { action: 'read', subject: 'Meeting', ownUserOnly: false },
    { action: 'read', subject: INTERNAL_CONFERENCING_PERMISSION_SUBJECT, ownUserOnly: false }
  ];
  const withoutGrant = roleNavigationGroupsForUser(user)
    .flatMap((group) => group.links)
    .filter((link) => link.name === INTERNAL_MEETINGS_PAGE);
  assert.deepEqual(withoutGrant, []);

  const permittedUser = {
    ...user,
    permissions: [...user.permissions, ...meetingPermissions]
  };
  const conferencingLinks = roleNavigationGroupsForUser(permittedUser)
    .flatMap((group) => group.links)
    .filter((link) => link.name === INTERNAL_MEETINGS_PAGE);
  assert.deepEqual(conferencingLinks.map((link) => link.portal), ['supervisor', 'finance']);
  assert.ok(conferencingLinks.every((link) => canAccessPage(permittedUser, link.name)));
});
