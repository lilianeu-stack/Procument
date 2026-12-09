import {
  Activity, Archive, ArrowDownToLine, Bell, BookOpen, Boxes, Building2,
  ClipboardCheck, ClipboardList, FileBarChart, FilePlus2, FileText, History,
  Inbox, KeyRound, LayoutDashboard, Mail, MessageSquare, PackageCheck,
  PackageMinus, PackagePlus, PackageSearch, ShoppingCart, Truck, UserRound,
  Users, UsersRound, Wallet
} from 'lucide-react';
import {
  ACCESS_CONTROL_PAGE, canAccessPage, FINANCE_PAGES, HOD_PAGES,
  PETTY_CASH_PAGES, portalForRole, PROCUREMENT_COMMITTEE_PAGE,
  PROCUREMENT_PAGES, PROCUREMENT_PROCESSING_PAGE, PROFILE_PAGE,
  RECEIVED_REQUESTS_PAGE, REQUESTER_PAGES, rolesForUser, STOCKKEEPER_PAGES,
  SUPERVISOR_PAGES
} from './access.js';

const links = (...items) => items.map(([name, icon, label]) => ({ name, icon, label }));

const ROLE_NAVIGATION_ORDER = [
  'admin', 'procurement', 'committee', 'auditor',
  'requestor', 'supervisor', 'approver', 'storekeeper', 'finance', 'petty_cash'
];

const procurementIcons = {
  Overview: LayoutDashboard,
  [RECEIVED_REQUESTS_PAGE]: Inbox,
  [PROCUREMENT_PROCESSING_PAGE]: ClipboardCheck,
  [PROCUREMENT_COMMITTEE_PAGE]: Users,
  RFQs: FileText,
  'Email Inbox': Mail,
  Messages: MessageSquare,
  Notifications: Bell,
  [PROFILE_PAGE]: UserRound,
  'Purchase orders': ShoppingCart,
  'Goods receipts': ArrowDownToLine,
  Invoices: FileText,
  Suppliers: Truck,
  'Stock overview': Boxes,
  'Stock movements': Activity,
  'Store requests': ArrowDownToLine
};

const ROLE_NAVIGATION = {
  requestor: [
    { section: 'REQUESTER', links: links(
      [REQUESTER_PAGES[0], LayoutDashboard],
      [REQUESTER_PAGES[1], ClipboardList],
      [REQUESTER_PAGES[2], FilePlus2],
      [REQUESTER_PAGES[3], History]
    ) }
  ],
  supervisor: [
    { section: 'SUPERVISOR WORKSPACE', links: links(
      [SUPERVISOR_PAGES[0], LayoutDashboard],
      [SUPERVISOR_PAGES[1], Building2],
      [SUPERVISOR_PAGES[2], Building2, 'My Departments'],
      [SUPERVISOR_PAGES[3], UsersRound],
      [SUPERVISOR_PAGES[4], ClipboardList],
      [SUPERVISOR_PAGES[5], ClipboardCheck],
      [SUPERVISOR_PAGES[6], Boxes],
      [SUPERVISOR_PAGES[7], MessageSquare]
    ) }
  ],
  approver: [
    { section: 'DEPARTMENT WORKSPACE', links: links(
      [HOD_PAGES[0], LayoutDashboard],
      [HOD_PAGES[1], ClipboardList],
      [HOD_PAGES[2], Wallet],
      [HOD_PAGES[3], MessageSquare],
      [HOD_PAGES[4], Bell],
      [HOD_PAGES[5], UserRound]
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
      [FINANCE_PAGES[2], Archive],
      [FINANCE_PAGES[3], FileText]
    ) }
  ],
  petty_cash: [
    { section: 'PETTY CASH WORKSPACE', links: links(
      [PETTY_CASH_PAGES[0], LayoutDashboard],
      [PETTY_CASH_PAGES[1], Wallet],
      [PETTY_CASH_PAGES[2], FileText],
      [PETTY_CASH_PAGES[3], BookOpen]
    ) }
  ],
  admin: [
    { section: 'WORKSPACE', links: links(
      ['Overview', LayoutDashboard],
      [RECEIVED_REQUESTS_PAGE, Inbox],
      ['RFQs', FileText],
      ['Email Inbox', Mail],
      ['Messages', MessageSquare],
      ['Notifications', Bell],
      ['Purchase orders', ShoppingCart],
      ['Goods receipts', ArrowDownToLine],
      ['Suppliers', Truck],
      [PROCUREMENT_PROCESSING_PAGE, ClipboardCheck],
      ['Invoices', FileText]
    ) },
    { section: 'INVENTORY', links: links(
      ['Stock overview', Boxes],
      ['Stock movements', Activity],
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
      ...PROCUREMENT_PAGES.map((name) => ({ name, icon: procurementIcons[name] || ClipboardCheck })),
      { name: PROFILE_PAGE, icon: UserRound }
    ] }
  ],
  committee: [
    { section: 'COMMITTEE WORKSPACE', links: links(
      ['RFQs', FileText],
      ['Messages', MessageSquare],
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
  const assignedRoles = new Set(rolesForUser(user));
  const groups = [];

  for (const role of ROLE_NAVIGATION_ORDER) {
    if (!assignedRoles.has(role)) continue;
    const portal = portalForRole(role);
    for (const group of ROLE_NAVIGATION[role] || []) {
      const visibleLinks = group.links
        .filter((link) => canAccessPage(user, link.name))
        .map((link) => ({ ...link, portal }));
      if (visibleLinks.length) groups.push({ ...group, role, portal, links: visibleLinks });
    }
  }

  return groups;
}

export { ROLE_NAVIGATION };
