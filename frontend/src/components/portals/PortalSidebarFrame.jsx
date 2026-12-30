import { Archive, ChevronLeft, ChevronRight, LayoutDashboard } from 'lucide-react';
import BrandLogo from '../ui/BrandLogo.jsx';
import SidebarBadge from '../ui/SidebarBadge.jsx';
import {
  DOCUMENT_ARCHIVE_PAGE, canAccessPage, PORTALS, rolesForUser, workspacePageGroupsForUser
} from '../../utils/access.js';
import { roleNavigationGroupsForUser } from '../../utils/roleNavigation.js';

export default function PortalSidebarFrame({
  accent, groups, user, portal, page, counts = {}, open, collapsed,
  onNavigate, onClose, onToggleCollapse, includeWorkspacePages = true
}) {
  const userRoles = rolesForUser(user);
  const permittedGroups = groups.map((group) => ({
    ...group,
    links: group.links.filter((link) => canAccessPage(user, link.name))
  })).filter((group) => group.links.length);
  const existingPages = new Set(permittedGroups.flatMap((group) => group.links.map((link) => link.name)));
  const additionalGroups = (!includeWorkspacePages ? [] : workspacePageGroupsForUser(user)).map((group) => ({
    section: group.section,
    links: group.pages
      .filter((name) => !existingPages.has(name))
      .map((name) => ({
        name,
        icon: LayoutDashboard,
        ...(name === 'Users' ? { portal: PORTALS.ADMIN } : {})
      }))
  })).filter((group) => group.links.length);
  const navigationGroups = userRoles.length > 1
    ? roleNavigationGroupsForUser(user)
    : [...permittedGroups, ...additionalGroups];
  const hasArchive = navigationGroups.some((group) => group.links.some((link) => link.name === DOCUMENT_ARCHIVE_PAGE));
  const archiveGroups = !hasArchive && canAccessPage(user, DOCUMENT_ARCHIVE_PAGE)
    ? [{ section: 'DOCUMENT CONTROL', links: [{ name: DOCUMENT_ARCHIVE_PAGE, icon: Archive }] }]
    : [];
  const allNavigationGroups = [...navigationGroups, ...archiveGroups];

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
        {allNavigationGroups.map((group) => {
          const links = group.links;
          if (!links.length) return null;
          return <div key={group.section}>
            <div className={`mb-2 px-3 text-[9px] font-extrabold tracking-[.16em] ${accent.sectionText} ${collapsed ? 'lg:hidden' : ''}`}>{group.section}</div>
            <div className="space-y-1">
              {links.map(({ name, label, icon: Icon, portal: linkPortal }) => {
                const active = page === name && (!linkPortal || linkPortal === portal);
                return <button key={name} onClick={() => { onNavigate(name, undefined, linkPortal || portal); onClose(); }}
                  type="button" aria-label={label || name} aria-current={active ? 'page' : undefined} title={label || name}
                  className={`relative flex min-h-10 w-full items-center gap-2.5 rounded-xl px-2.5 py-2.5 text-left text-[12px] font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${collapsed ? 'lg:justify-center lg:px-0' : ''} ${active ? accent.active : `${accent.mutedText} ${accent.hover}`}`}>
                <Icon size={17} strokeWidth={1.8} className="shrink-0" />
                <span className={`min-w-0 flex-1 truncate ${collapsed ? 'lg:hidden' : ''}`}>{label || name}</span>
                <SidebarBadge count={counts[name]} floating={collapsed} />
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
