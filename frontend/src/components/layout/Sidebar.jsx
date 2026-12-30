import {
  Activity, Archive, ArrowDownToLine, Bell, Boxes, Building2, ChevronLeft, ChevronRight,
  ClipboardCheck, ClipboardList, FileBarChart, FileText, Inbox, KeyRound,
  LayoutDashboard, Mail, MessageSquare, PackageCheck, PackagePlus, PackageSearch, ShoppingCart,
  Siren, Truck, UserRound, Users, Video, Wallet
} from 'lucide-react';
import BrandLogo from '../ui/BrandLogo.jsx';
import SidebarBadge from '../ui/SidebarBadge.jsx';
import {
  ACCESS_CONTROL_PAGE, DOCUMENT_ARCHIVE_PAGE, canAccessPage, PROFILE_PAGE,
  PURCHASE_ORDERS_PAGE, RECEIVED_REQUESTS_PAGE, INTERNAL_MEETINGS_PAGE, rolesForUser, workspacePageGroupsForUser
} from '../../utils/access.js';
import { roleNavigationGroupsForUser } from '../../utils/roleNavigation.js';

const groups = [
  { section: 'WORKSPACE', links: [
    { name: 'Overview', label: 'Dashboard', icon: LayoutDashboard },
    { name: RECEIVED_REQUESTS_PAGE, icon: Inbox },
    { name: 'RFQs', icon: FileText },
    { name: 'Email Inbox', icon: Mail },
    { name: 'Messages', icon: MessageSquare },
    { name: INTERNAL_MEETINGS_PAGE, icon: Video },
    { name: 'Notifications', icon: Bell },
    { name: PURCHASE_ORDERS_PAGE, icon: ShoppingCart },
    { name: 'Documents for payment', icon: FileText },
    { name: 'Suppliers', icon: Truck }
  ] },
  { section: 'INVENTORY', links: [
    { name: 'Stock overview', label: 'Stock Overview', icon: Boxes },
    { name: 'Stock movements', icon: Activity },
    { name: 'Goods receipts', icon: ArrowDownToLine },
    { name: 'Store requests', icon: ArrowDownToLine }
  ] },
  { section: 'ADMINISTRATION', links: [
    { name: 'Users', icon: Users },
    { name: ACCESS_CONTROL_PAGE, icon: KeyRound },
    { name: 'Audit logs', icon: Activity },
    { name: PROFILE_PAGE, icon: UserRound }
  ] }
];

const pageIcons = {
  'Supervisor Dashboard': LayoutDashboard,
  'Department Overview': Building2,
  'My Department': Building2,
  Requesters: Users,
  'Procurement Requests': ClipboardList,
  Approvals: ClipboardCheck,
  'Stock Overview': Boxes,
  'My Stock Requests': ClipboardList,
  'Requester Dashboard': LayoutDashboard,
  'My Procurement Requests': ClipboardList,
  'Create Purchase Request': ClipboardList,
  Dashboard: LayoutDashboard,
  'Requests from Supervisors': ClipboardCheck,
  'Stock In': PackagePlus,
  'Stock Out': PackageCheck,
  'Display before delivery': PackageCheck,
  'Bin Card': PackageSearch,
  'Inventory Reports': FileBarChart,
  'Finance Dashboard': LayoutDashboard,
  'Payment Requests': Wallet,
  'Documents for payment': FileText,
  'All Documents': Archive,
  'HOD Dashboard': LayoutDashboard,
  'Petty Cash Dashboard': LayoutDashboard,
  Instructions: Wallet,
  'Emergency Requests': Siren,
  'Payment Records': FileText,
  Ledger: FileText
};

export default function Sidebar({ user, portal, page, counts = {}, open, collapsed, onNavigate, onClose, onToggleCollapse }) {
  const existingPages = new Set(groups.flatMap((group) => group.links.map((link) => link.name)));
  const additionalGroups = workspacePageGroupsForUser(user).map((group) => ({
    section: group.section,
    links: group.pages.filter((name) => !existingPages.has(name))
      .map((name) => ({ name, icon: pageIcons[name] || LayoutDashboard }))
  })).filter((group) => group.links.length);
  const isMultiRole = rolesForUser(user).length > 1;
  const useRoleNavigation = isMultiRole || rolesForUser(user).includes('auditor');
  // Multi-role users and permission-driven Auditors get the same permission-
  // filtered role navigation in every portal shell.
  const knownIcons = new Map(groups.flatMap((group) => group.links.map((link) => [link.name, link.icon])));
  const navigationGroups = useRoleNavigation
    ? roleNavigationGroupsForUser(user)
    : [...groups, ...additionalGroups];
  const hasArchive = navigationGroups.some((group) => group.links.some((link) => link.name === DOCUMENT_ARCHIVE_PAGE));
  const allNavigationGroups = !hasArchive && canAccessPage(user, DOCUMENT_ARCHIVE_PAGE)
    ? [...navigationGroups, { section: 'DOCUMENT CONTROL', links: [{ name: DOCUMENT_ARCHIVE_PAGE, icon: Archive }] }]
    : navigationGroups;

  return <>
    <aside className={`fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col border-r border-brand bg-white pb-4 pt-5 shadow-dashboard transition-transform ${collapsed ? 'px-4 lg:w-20 lg:px-2' : 'px-4'} lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
      <div className={`mb-5 flex items-center border-b border-subtle pb-5 ${collapsed ? 'flex-col gap-3' : 'justify-between px-2'}`}>
        <BrandLogo light compact={collapsed} />
        <button type="button" onClick={onToggleCollapse} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="hidden h-9 w-9 place-items-center rounded-lg text-black transition-colors hover:bg-accent-tint hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus lg:grid">
          {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
        <button type="button" className="grid h-9 w-9 place-items-center rounded-lg text-black transition-colors hover:bg-accent-tint hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus lg:hidden" onClick={onClose} aria-label="Close navigation">×</button>
      </div>
      <nav aria-label="Main navigation" className="scrollbar-hide flex-1 space-y-6 overflow-y-auto px-1">
        {allNavigationGroups.map((group) => {
          const links = group.links.filter(({ name }) =>
            canAccessPage(user, name)
          );
          if (!links.length) return null;
          return <div key={group.section}>
            <div className={`mb-2 px-3 text-[9px] font-extrabold tracking-[.16em] text-black ${collapsed ? 'lg:hidden' : ''}`}>{group.section}</div>
            <div className="space-y-1">
              {links.map(({ name, label, icon: Icon, portal: linkPortal }) => {
                const active = page === name && (!linkPortal || linkPortal === portal);
                return <button key={name} type="button" onClick={() => { onNavigate(name, undefined, linkPortal || portal); onClose(); }}
                  aria-label={label || name} aria-current={active ? 'page' : undefined} title={label || name}
                  className={`relative flex min-h-10 w-full items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${collapsed ? 'lg:justify-center lg:px-0' : ''} ${active ? 'bg-reference text-black shadow-sm' : 'text-black hover:bg-hover hover:text-black'}`}>
                <Icon size={17} strokeWidth={1.8} className="shrink-0" /><span className={`min-w-0 flex-1 truncate ${collapsed ? 'lg:hidden' : ''}`}>{label || name}</span>
                <SidebarBadge count={counts[name]} showText={name === 'Email Inbox'} floating={collapsed} />
                {active && !Number(counts[name]) && <span className={`absolute right-2 top-1/2 h-1.5 w-1.5 -translate-y-1/2 rounded-full bg-success ${collapsed ? 'lg:hidden' : ''}`} aria-hidden="true" />}
              </button>;
              })}
            </div>
          </div>;
        })}
      </nav>
    </aside>
    {open && <button aria-label="Close navigation" onClick={onClose} className="fixed inset-0 z-30 bg-black/20 lg:hidden" />}
  </>;
}
