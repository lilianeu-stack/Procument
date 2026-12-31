import {
  Activity, Archive, ArrowDownToLine, Bell, Boxes, Building2, Video,
  ClipboardCheck, ClipboardList, FileBarChart, FileText, History,
  Inbox, KeyRound, LayoutDashboard, Mail, MessageSquare, PackageCheck,
  PackageMinus, PackagePlus, PackageSearch, Siren, ShoppingCart, Truck, UserRound,
  Users, Wallet
} from 'lucide-react';
import {
  ACCESS_CONTROL_PAGE, canAccessPage, hasPaymentApprovalPermission, DOCUMENT_ARCHIVE_PAGE,
  FINANCE_PAGES, HOD_PAGES, NAVIGATION_HIDDEN_PAGES, PETTY_CASH_PAGES, PORTAL_DISTINCTIVE_PAGES,
  permissionDerivedPortalsForUser, portalForRole, PORTALS, PAYMENT_DOCUMENTS_PAGE,
  PROCUREMENT_COMMITTEE_PAGE, PROCUREMENT_PAGES, PROCUREMENT_PROCESSING_PAGE, PROFILE_PAGE,
  RECEIVED_REQUESTS_PAGE, INTERNAL_MEETINGS_PAGE, rolesForUser,
  STOCK_MANAGEMENT_PAGE
} from './access.js';

const links = (...items) => items.map(([name, icon, label]) => ({ name, icon, label }));

const ROLE_NAVIGATION_ORDER = [
  'admin', 'procurement', 'committee', 'auditor',
  'supervisor', 'approver', 'storekeeper', 'finance', 'petty_cash'
];

const procurementIcons = {
  Overview: LayoutDashboard,
  [RECEIVED_REQUESTS_PAGE]: Inbox,
  [PROCUREMENT_PROCESSING_PAGE]: ClipboardCheck,
  [PROCUREMENT_COMMITTEE_PAGE]: Users,
  RFQs: FileText,
  'Email Inbox': Mail,
  Messages: MessageSquare,
  [INTERNAL_MEETINGS_PAGE]: Video,
  Notifications: Bell,
  [PROFILE_PAGE]: UserRound,
  'Purchase orders': ShoppingCart,
  [PAYMENT_DOCUMENTS_PAGE]: FileText,
  'Goods receipts': ArrowDownToLine,
  Suppliers: Truck,
  'Stock overview': Boxes,
  [STOCK_MANAGEMENT_PAGE]: Boxes,
  'Stock movements': Activity,
  'Store requests': ArrowDownToLine
};

const ROLE_NAVIGATION = {
  supervisor: [
    { section: 'SUPERVISOR WORKSPACE', links: links(
      ['Supervisor Dashboard', LayoutDashboard],
      ['My Procurement Requests', ClipboardList, 'My Requests'],
      ['Stock Overview', Boxes, 'Available Department Stock'],
      ['My Stock Requests', ClipboardList],
      [STOCK_MANAGEMENT_PAGE, Boxes],
      ['Good Received Notes', ClipboardCheck],
      [INTERNAL_MEETINGS_PAGE, Video],
      ['Notifications', Bell],
      [DOCUMENT_ARCHIVE_PAGE, Archive],
      [PROFILE_PAGE, UserRound]
    ) }
  ],
  approver: [
    { section: 'DEPARTMENT WORKSPACE', links: links(
      [HOD_PAGES[0], LayoutDashboard],
      ['Stock Overview', Boxes, 'Available Department Stock'],
      ['My Stock Requests', ClipboardList],
      [STOCK_MANAGEMENT_PAGE, Boxes],
      ['Requests from Supervisors', ClipboardList],
      ['Payment Requests', Wallet],
      ['PO Approvals', ClipboardCheck],
      ['Messages', MessageSquare],
      [INTERNAL_MEETINGS_PAGE, Video],
      ['Notifications', Bell],
      [DOCUMENT_ARCHIVE_PAGE, Archive],
      [PROFILE_PAGE, UserRound]

    ) }
  ],
  storekeeper: [
    { section: 'STOCK WORKSPACE', links: links(
      ['Dashboard', LayoutDashboard],
      ['Requests from Supervisors', ClipboardCheck],
      ['Stock Overview', Boxes],
      [STOCK_MANAGEMENT_PAGE, Boxes],
      ['Stock In', PackagePlus],
      ['Pending GRNs', ClipboardCheck],
      ['Stock Out', PackageMinus],
      ['Display before delivery', PackageCheck, 'Display Before Delivery'],
      ['Bin Card', PackageSearch],
      ['Inventory Reports', FileBarChart]
    ) }
  ],
  finance: [
    { section: 'FINANCE WORKSPACE', links: links(
      [FINANCE_PAGES[0], LayoutDashboard],
      [STOCK_MANAGEMENT_PAGE, Boxes],
      ['Payment Requests', Wallet],
      [PAYMENT_DOCUMENTS_PAGE, FileText],
      [PROCUREMENT_COMMITTEE_PAGE, Users],
      ['Messages', MessageSquare],
      [INTERNAL_MEETINGS_PAGE, Video],
      ['Notifications', Bell],
      [DOCUMENT_ARCHIVE_PAGE, Archive],
      [PROFILE_PAGE, UserRound],
      ['Reports', FileText]
    ) }
  ],
  petty_cash: [
    { section: 'PETTY CASH WORKSPACE', links: links(
      [PETTY_CASH_PAGES[0], LayoutDashboard],
      [PETTY_CASH_PAGES[2], Wallet, 'Request form from Finance'],
      [PETTY_CASH_PAGES[3], Siren, 'Emergency Requests'],
      [INTERNAL_MEETINGS_PAGE, Video],
      ['Notifications', Bell],
      [PROFILE_PAGE, UserRound]
    ) }
  ],
  admin: [
    { section: 'WORKSPACE', links: links(
      ['Overview', LayoutDashboard, 'Dashboard'],
      [RECEIVED_REQUESTS_PAGE, Inbox],
      ['RFQs', FileText],
      ['Email Inbox', Mail],
      ['Messages', MessageSquare],
      [INTERNAL_MEETINGS_PAGE, Video],
      ['Notifications', Bell],
      ['Purchase orders', ShoppingCart],
      ['Documents for payment', FileText],
      ['Suppliers', Truck],
      [PROCUREMENT_PROCESSING_PAGE, ClipboardCheck]
    ) },

    { section: 'INVENTORY', links: links(
      [STOCK_MANAGEMENT_PAGE, Boxes],
      ['Stock overview', Boxes, 'Stock Overview'],
      ['Stock movements', Activity],
      ['Goods receipts', ArrowDownToLine],
      ['Store requests', ArrowDownToLine]
    ) },
    { section: 'ADMINISTRATION', links: links(
      ['Users', Users],
      [ACCESS_CONTROL_PAGE, KeyRound],
      ['Audit logs', Activity],
      [PROCUREMENT_COMMITTEE_PAGE, Users],
      [PROFILE_PAGE, UserRound]
    ) }
  ],
  procurement: [
    { section: 'PROCUREMENT WORKSPACE', links: [
      ...PROCUREMENT_PAGES.filter((name) => name !== 'Goods receipts' && name !== 'Stock overview').map((name) => ({
        name,
        label: name === 'Overview' ? 'Dashboard' : name === 'Stock overview' ? 'Stock Overview' : undefined,
        icon: procurementIcons[name] || ClipboardCheck
      })),
      { name: PROFILE_PAGE, icon: UserRound }
    ] },
    { section: 'INVENTORY', links: links(
      ['Stock overview', Boxes, 'Stock Overview'],
      ['Stock movements', Activity],
      ['Goods receipts', ArrowDownToLine],
      ['Store requests', ArrowDownToLine]
    ) },
    { section: 'ADMINISTRATION', links: links(['Users', Users]) }
  ],
  committee: [
    { section: 'COMMITTEE WORKSPACE', links: links(
      [PROCUREMENT_COMMITTEE_PAGE, Users],
      ['RFQs', FileText],
      ['Messages', MessageSquare],
      [INTERNAL_MEETINGS_PAGE, Video],
      [STOCK_MANAGEMENT_PAGE, Boxes],
      ['Notifications', Bell],
      [PROFILE_PAGE, UserRound]
    ) }
  ],
  auditor: [
    { section: 'AUDIT WORKSPACE', links: links(
      ['Audit logs', Activity],
      [PROFILE_PAGE, UserRound]
    ) }
  ]
};

const NAVIGATION_PAGE_ICONS = Object.fromEntries(
  Object.values(ROLE_NAVIGATION).flat().flatMap((group) =>
    group.links.map((link) => [link.name, link.icon])
  )
);
Object.assign(NAVIGATION_PAGE_ICONS, {
  'Stock movements': Activity,
  'Store requests': ArrowDownToLine,
  'Department Overview': Building2,
  'My Department': Building2,
  'Department Users': Users,
  'Procurement Requests': ClipboardList,
  Approvals: ClipboardCheck,
  'Create Purchase Request': ClipboardList,
  'Department Messages': MessageSquare,
  'Stock Overview': Boxes,
  'My Stock Requests': ClipboardList,
  'Pending GRNs': ClipboardCheck,
  [STOCK_MANAGEMENT_PAGE]: Boxes,
  'Good Received Notes': ClipboardCheck,
  'All Documents': Archive,
  Reports: FileBarChart,
  'Payment Records': FileText,
  Ledger: FileText,
  'Audit logs': Activity,
  'Email Inbox': Mail,
  Suppliers: Truck,
  'Goods receipts': ArrowDownToLine
});

const PERMISSION_PORTAL_SECTIONS = {
  [PORTALS.ADMIN]: 'ADMINISTRATION',
  [PORTALS.SUPERVISOR]: 'SUPERVISOR WORKSPACE',
  [PORTALS.STOCKKEEPER]: 'STOCK WORKSPACE',
  [PORTALS.FINANCE]: 'FINANCE WORKSPACE',
  [PORTALS.HOD]: 'DEPARTMENT WORKSPACE',
  [PORTALS.PETTY_CASH]: 'PETTY CASH WORKSPACE'
};

export function roleNavigationGroupsForUser(user) {
  const assignedRoles = new Set(rolesForUser(user).map((role) =>
    role === 'requestor' ? 'supervisor' : role
  ));
  const groups = [];

  for (const role of ROLE_NAVIGATION_ORDER) {
    if (!assignedRoles.has(role)) continue;
    if (role === 'supervisor') continue;
    const portal = portalForRole(role);
    const roleGroups = role === 'auditor' ? ROLE_NAVIGATION.admin : ROLE_NAVIGATION[role] || [];
    for (const group of roleGroups) {
      if (role === 'procurement' && group.section === 'ADMINISTRATION'
        && (assignedRoles.has('admin') || assignedRoles.has('auditor'))) continue;
      const visibleLinks = group.links
        .filter((link) => canAccessPage(user, link.name))
        .map((link) => ({ ...link, portal }));
      const linksForGroup = role === 'petty_cash' && assignedRoles.size > 1
        && canAccessPage(user, 'Reports') && !visibleLinks.some((link) => link.name === 'Reports')
        ? [...visibleLinks, { name: 'Reports', icon: FileBarChart, portal }]
        : visibleLinks;
      if (linksForGroup.length) groups.push({ ...group, role, portal, links: linksForGroup });
    }
  }

  if (assignedRoles.has('committee') && !assignedRoles.has('finance')
      && hasPaymentApprovalPermission(user)) {
    const financeLinks = links(
      [FINANCE_PAGES[0], LayoutDashboard],
      [FINANCE_PAGES[1], Wallet]
    ).filter((link) => canAccessPage(user, link.name))
      .map((link) => ({ ...link, portal: PORTALS.FINANCE }));
    if (financeLinks.length) groups.push({
      section: 'FINANCE WORKSPACE', role: 'finance', portal: PORTALS.FINANCE, links: financeLinks
    });
  }

  if (canAccessPage(user, 'Users')
      && !groups.some((group) => group.links.some((link) => link.name === 'Users'))) {
    groups.push({
      section: 'ADMINISTRATION',
      role: 'user-management',
      portal: PORTALS.ADMIN,
      links: [{ name: 'Users', icon: Users, portal: PORTALS.ADMIN }]
    });
  }

  // Permissions added to a role (or granted directly, including through custom
  // roles) unlock portal pages even when the built-in role's own navigation
  // does not list them. Show those permission-backed links without duplicating
  // anything already in the built-in role navigation.
  const shownPages = new Set(groups.flatMap((group) => group.links.map((link) => link.name)));
  for (const portal of permissionDerivedPortalsForUser(user)) {
    if (assignedRoles.has('petty_cash') && portal === PORTALS.SUPERVISOR) continue;
    const section = PERMISSION_PORTAL_SECTIONS[portal] || 'WORKSPACE';
    const visibleLinks = (PORTAL_DISTINCTIVE_PAGES[portal] || [])
      .filter((name) => !NAVIGATION_HIDDEN_PAGES.has(name)
        && name !== PROFILE_PAGE && !shownPages.has(name)
        && canAccessPage(user, name))
      .map((name) => ({
        name,
        icon: NAVIGATION_PAGE_ICONS[name] || LayoutDashboard,
        portal
      }));
    if (!visibleLinks.length) continue;
    const existingGroup = groups.find((group) =>
      group.portal === portal && group.section === section
    );
    if (existingGroup) {
      existingGroup.links.push(...visibleLinks);
    } else {
      groups.push({ section, role: 'permission-derived', portal, links: visibleLinks });
    }
    visibleLinks.forEach((link) => shownPages.add(link.name));
  }

  return groups;
}

export { ROLE_NAVIGATION };
