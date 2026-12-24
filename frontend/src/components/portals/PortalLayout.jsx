import { useState } from 'react';
import SharedHeader from './SharedHeader.jsx';
import useHeaderBreadcrumbs, { HeaderBreadcrumbContext } from '../layout/useHeaderBreadcrumbs.js';
import {
  canAccessPage, defaultPageForPortal, pageDisplayLabel, PROFILE_PAGE, rolesForUser
} from '../../utils/access.js';
import { formatDate } from '../../utils/format.js';

export default function PortalLayout({
  sidebar: Sidebar, portal, user, page, counts = {}, notifications,
  mobileNav, notificationsOpen, refreshing, hidePageHeading = false,
  onNavigate, onNotification, onToggleNotifications,
  onMarkNotificationRead, onMarkAllNotificationsRead, onDeleteNotification, onViewAllNotifications,
  notificationBusy, onOpenMenu, onCloseMenu, onLogout, children
}) {
  const [collapsed, setCollapsed] = useState(false);
  // A multi-role account can switch portals without signing in again. Its
  // breadcrumb must not point at a dashboard that belongs to another portal.
  const portalHomePage = rolesForUser(user).length > 1
    ? canAccessPage(user, 'Dashboard') ? 'Dashboard' : PROFILE_PAGE
    : defaultPageForPortal(portal);
  const { breadcrumbRegistry, headerBreadcrumbs } = useHeaderBreadcrumbs({
    portal, page, homePage: portalHomePage, onNavigate
  });

  return <HeaderBreadcrumbContext.Provider value={breadcrumbRegistry}>
    <div className="min-h-screen bg-canvas">
    <Sidebar
      user={user}
      portal={portal}
      page={page}
      counts={counts}
      open={mobileNav}
      collapsed={collapsed}
      onNavigate={onNavigate}
      onClose={onCloseMenu}
      onToggleCollapse={() => setCollapsed((value) => !value)}
    />
    <main className={`min-h-screen ${collapsed ? 'lg:pl-20' : 'lg:pl-[248px]'}`}>
      <SharedHeader
        page={page}
        portal={portal}
        homePage={portalHomePage}
        headerBreadcrumbs={headerBreadcrumbs}
        user={user}
        notifications={notifications}
        counts={counts}
        open={notificationsOpen}
        refreshing={refreshing}
        busy={notificationBusy}
        onToggle={onToggleNotifications}
        onNotification={onNotification}
        onMarkNotificationRead={onMarkNotificationRead}
        onMarkAllNotificationsRead={onMarkAllNotificationsRead}
        onDeleteNotification={onDeleteNotification}
        onViewAllNotifications={onViewAllNotifications}
        onMenu={onOpenMenu}
        onLogout={onLogout}
        onProfile={canAccessPage(user, PROFILE_PAGE) ? () => onNavigate(PROFILE_PAGE) : undefined}
      />
      <div className="w-full max-w-none px-5 pb-10 pt-7 sm:px-8">
        {!hidePageHeading && <div className="mb-6">
          <div className="mb-1 text-[11px] font-semibold text-black">
            {formatDate(new Date())}
          </div>
          <h1 className="display-font text-[25px] font-extrabold tracking-tight">{pageDisplayLabel(page)}</h1>
        </div>}
        {children}
      </div>
    </main>
    </div>
  </HeaderBreadcrumbContext.Provider>;
}
