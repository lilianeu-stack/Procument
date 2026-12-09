import { ChevronLeft, ChevronRight, LayoutDashboard } from 'lucide-react';
import BrandLogo from '../ui/BrandLogo.jsx';
import SidebarBadge from '../ui/SidebarBadge.jsx';
import { canAccessPage, rolesForUser, workspacePageGroupsForUser } from '../../utils/access.js';

export default function PortalSidebarFrame({
  accent, groups, user, page, counts = {}, open, collapsed,
  onNavigate, onClose, onToggleCollapse
}) {
  // A single-role portal shows exactly the links its sidebar lists, filtered by
  // the user's effective permissions. Pages the sidebar leaves out on purpose
  // (review queues, department administration) stay reachable from dashboard
  // cards and notification links, but are never appended to the menu.
  const permittedGroups = groups.map((group) => ({
    ...group,
    links: group.links.filter((link) => canAccessPage(user, link.name))
  })).filter((group) => group.links.length);
  const isMultiRole = rolesForUser(user).length > 1;
  // A user with several roles gets one combined, permission-filtered menu. The
  // page list is already unique, ordered and contains a single Dashboard, so we
  // do not merge the individual portal menus on top of it (that caused the
  // Dashboard to appear twice and the order to change between portals).
  const knownLinks = new Map();
  for (const group of groups) {
    for (const link of group.links) {
      if (!knownLinks.has(link.name)) knownLinks.set(link.name, link);
    }
  }
  const navigationGroups = isMultiRole
    ? workspacePageGroupsForUser(user).map((group) => ({
        section: group.section,
        links: group.pages
          .filter((name) => canAccessPage(user, name))
          .map((name) => {
            const known = knownLinks.get(name);
            return { name, icon: known?.icon || LayoutDashboard, label: known?.label };
          })
      }))
    : permittedGroups;

  return <>
    <aside className={`fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col border-r border-brand pb-4 pt-5 shadow-dashboard transition-transform ${accent.aside} ${collapsed ? 'px-4 lg:w-20 lg:px-2' : 'px-4'} lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
      <div className={`mb-5 flex items-center border-b border-subtle pb-5 ${collapsed ? 'flex-col gap-3' : 'justify-between px-2'}`}>
        <BrandLogo light compact={collapsed} />
        <button type="button" onClick={onToggleCollapse} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className={`hidden h-9 w-9 place-items-center rounded-lg transition-colors hover:bg-accent-tint hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus lg:grid ${accent.mutedText}`}>
          {collapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}
        </button>
        <button type="button" className={`grid h-9 w-9 place-items-center rounded-lg transition-colors hover:bg-accent-tint hover:text-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus lg:hidden ${accent.mutedText}`} onClick={onClose} aria-label="Close navigation">×</button>
      </div>

      <nav aria-label="Main navigation" className="scrollbar-hide flex-1 space-y-6 overflow-y-auto px-1 pb-2">
        {navigationGroups.map((group) => {
          const links = group.links;
          if (!links.length) return null;
          return <div key={group.section}>
            <div className={`mb-2 px-3 text-[9px] font-extrabold tracking-[.16em] ${accent.sectionText} ${collapsed ? 'lg:hidden' : ''}`}>{group.section}</div>
            <div className="space-y-1">
              {links.map(({ name, label, icon: Icon }) => <button key={name} onClick={() => { onNavigate(name); onClose(); }}
                type="button" aria-label={label || name} aria-current={page === name ? 'page' : undefined} title={collapsed ? (label || name) : undefined}
                className={`relative flex min-h-10 w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${collapsed ? 'lg:justify-center lg:px-0' : ''} ${page === name ? accent.active : `${accent.mutedText} ${accent.hover}`}`}>
                <Icon size={17} strokeWidth={1.8} />
                <span className={`flex-1 ${collapsed ? 'lg:hidden' : ''}`}>{label || name}</span>
                <SidebarBadge count={counts[name]} floating={collapsed} />
                {page === name && !Number(counts[name]) && <span className={`h-1.5 w-1.5 rounded-full bg-success ${collapsed ? 'lg:hidden' : ''}`} aria-hidden="true" />}
              </button>)}
            </div>
          </div>;
        })}
      </nav>
    </aside>
    {open && <button aria-label="Close navigation" onClick={onClose} className="fixed inset-0 z-30 bg-black/20 lg:hidden" />}
  </>;
}
