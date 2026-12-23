import { ChevronRight, Menu } from 'lucide-react';
import { pageDisplayLabel, roleLabel } from '../../utils/access.js';
import { buildRoute } from '../../utils/routes.js';
import AccountMenu from '../ui/AccountMenu.jsx';
import Breadcrumbs from '../ui/Breadcrumbs.jsx';
import NotificationCenter from '../../notifications/NotificationCenter.jsx';

const portalStyles = {
  admin: { badge: 'bg-white text-black', dot: 'bg-reference', label: 'Administrator Portal' },
  supervisor: { badge: 'bg-white text-black', dot: 'bg-reference', label: 'Supervisor Portal' },
  requester: { badge: 'bg-white text-black', dot: 'bg-reference', label: 'Requester Portal' },
  stockkeeper: { badge: 'bg-white text-black', dot: 'bg-reference', label: 'Stock Keeper Portal' },
  finance: { badge: 'bg-white text-black', dot: 'bg-reference', label: 'Finance Portal' },
  hod: { badge: 'bg-white text-black', dot: 'bg-reference', label: 'Approver Portal' },
  'petty-cash': { badge: 'bg-white text-black', dot: 'bg-reference', label: 'Petty Cash Portal' }
};

export default function SharedHeader({
  page, portal, homePage, headerBreadcrumbs, user, notifications = [], counts = {}, open, refreshing, busy,
  onToggle, onNotification, onMenu, onLogout, onProfile,
  onMarkNotificationRead, onMarkAllNotificationsRead, onDeleteNotification, onViewAllNotifications
}) {
  const style = portalStyles[portal] || portalStyles.supervisor;
  const portalHomeRoute = buildRoute(portal, homePage);
  const pageLabel = pageDisplayLabel(page);

  return <header className="sticky top-0 z-20 flex h-[68px] items-center justify-between border-b border-subtle bg-white px-5 backdrop-blur sm:px-8">
    <div className="flex items-center gap-3">
      <button className="text-black lg:hidden" onClick={onMenu} aria-label="Open navigation"><Menu size={20} /></button>
      {headerBreadcrumbs?.length
        ? <div className="min-w-0 max-w-[60vw] overflow-x-auto">
          <Breadcrumbs items={headerBreadcrumbs} wrap={false} inHeader />
        </div>
        : <><div className="hidden items-center gap-2 text-[11px] text-black sm:flex">
          <a href={portalHomeRoute} aria-label={`Go to ${style.label} dashboard`}
            className={`rounded-md px-2 py-1 font-bold ${style.badge} hover:text-black hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus`}>
            {style.label}
          </a>
          <ChevronRight size={13} />
          <span className="font-bold text-black">{pageLabel}</span>
        </div>
        <div className="flex items-center gap-2 sm:hidden">
          <a href={portalHomeRoute} aria-label={`Go to ${style.label} dashboard`}
            className="text-[10px] font-bold text-black underline decoration-transparent underline-offset-2 hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus">
            {style.label}
          </a>
          <ChevronRight size={12} />
          <span className="font-bold">{pageLabel}</span>
        </div></>}
      {refreshing && <span className="hidden text-[10px] text-black md:inline">Refreshing…</span>}
    </div>

    <div className="flex items-center gap-3">
      <div className={`hidden items-center gap-2 rounded-lg bg-white px-3 py-2 text-[10px] font-semibold text-black xl:flex`}>
        <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
        {user?.roleLabel || roleLabel(user?.role)} · {user?.department || 'No department'}
      </div>
      <NotificationCenter
        open={open}
        onToggle={onToggle}
        notifications={notifications}
        counts={counts}
        busy={Boolean(busy || refreshing)}
        onNotification={onNotification}
        onMarkRead={onMarkNotificationRead}
        onMarkAllRead={onMarkAllNotificationsRead}
        onDelete={onDeleteNotification}
        onViewAll={onViewAllNotifications}
      />
      <div className="hidden h-7 w-px bg-white sm:block" />
      <AccountMenu user={user} onProfile={onProfile} onLogout={onLogout} />
    </div>
  </header>;
}
