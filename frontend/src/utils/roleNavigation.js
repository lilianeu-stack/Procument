import {
  Activity, Archive, ArrowDownToLine, Bell, Boxes, Building2, Video,
  ClipboardCheck, ClipboardList, FileBarChart, FileText, History,
  Inbox, KeyRound, LayoutDashboard, Mail, MessageSquare, PackageCheck,
  PackageMinus, PackagePlus, PackageSearch, Siren, ShoppingCart, Truck, UserRound,
  Users, Wallet
} from 'lucide-react';
import {
  ACCESS_CONTROL_PAGE, canAccessPage, hasPaymentApprovalPermission, DOCUMENT_ARCHIVE_PAGE,
  FINANCE_PAGES, HOD_PAGES, PETTY_CASH_PAGES, portalForRole, PORTALS, PAYMENT_DOCUMENTS_PAGE,
  PROCUREMENT_COMMITTEE_PAGE, PROCUREMENT_PAGES, PROCUREMENT_PROCESSING_PAGE, PROFILE_PAGE,
  RECEIVED_REQUESTS_PAGE, INTERNAL_MEETINGS_PAGE, rolesForUser, STOCKKEEPER_PAGES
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
  'Stock movements': Activity,
  'Store requests': ArrowDownToLine
};

const ROLE_NAVIGATION = {
  supervisor: [
    { section: 'SUPERVISOR WORKSPACE', links: links(
      ['Supervisor Dashboard', LayoutDashboard],
      ['My Procurement Requests', ClipboardList, 'My Requests'],
      ['Stock Overview', Boxes],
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
      [HOD_PAGES[1], ClipboardList],
      [HOD_PAGES[2], Wallet],
      [HOD_PAGES[3], ClipboardCheck],
      [HOD_PAGES[4], MessageSquare],
      [INTERNAL_MEETINGS_PAGE, Video],
      [HOD_PAGES[6], Bell],
      [HOD_PAGES[7], Archive],
      [HOD_PAGES[8], UserRound]

    ) }
  ],
  storekeeper: [
    { section: 'STOCK WORKSPACE', links: links(
      [STOCKKEEPER_PAGES[0], LayoutDashboard],
      [STOCKKEEPER_PAGES[1], ClipboardCheck],
      [STOCKKEEPER_PAGES[3], PackagePlus],
      [STOCKKEEPER_PAGES[4], PackageMinus],
      [STOCKKEEPER_PAGES[5], PackageCheck, 'Display Before Delivery'],
      [STOCKKEEPER_PAGES[6], PackageSearch],
      [STOCKKEEPER_PAGES[7], FileBarChart]
    ) }
  ],
  finance: [
    { section: 'FINANCE WORKSPACE', links: links(
      [FINANCE_PAGES[0], LayoutDashboard],
      [FINANCE_PAGES[1], Wallet],
      [PAYMENT_DOCUMENTS_PAGE, FileText],
      [PROCUREMENT_COMMITTEE_PAGE, Users],
      [FINANCE_PAGES[4], MessageSquare],
      [INTERNAL_MEETINGS_PAGE, Video],
      [FINANCE_PAGES[6], Bell],
      [FINANCE_PAGES[7], Archive],
      [FINANCE_PAGES[8], UserRound],
      [FINANCE_PAGES[3], FileText]
    ) }
  ],
  petty_cash: [
    { section: 'PETTY CASH WORKSPACE', links: links(
      [PETTY_CASH_PAGES[0], LayoutDashboard],
      [PETTY_CASH_PAGES[1], Wallet, 'Requests from Finance'],
      [PETTY_CASH_PAGES[2], Siren],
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
      ['Stock overview', Boxes],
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
      ...PROCUREMENT_PAGES.filter((name) => name !== 'Goods receipts').map((name) => ({
        name,
        label: name === 'Overview' ? 'Dashboard' : undefined,
        icon: procurementIcons[name] || ClipboardCheck
      })),
      { name: PROFILE_PAGE, icon: UserRound }
    ] },
    { section: 'INVENTORY', links: links(
      ['Stock overview', Boxes],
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

export function roleNavigationGroupsForUser(user) {
  const assignedRoles = new Set(rolesForUser(user).map((role) =>
    role === 'requestor' ? 'supervisor' : role
  ));
  const groups = [];

  for (const role of ROLE_NAVIGATION_ORDER) {
    if (!assignedRoles.has(role)) continue;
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

  return groups;
}

export { ROLE_NAVIGATION };
