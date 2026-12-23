import NotificationsPage from '../../notifications/NotificationsPage.jsx';

// Supervisor, Requester and Administrator portals share the same notification
// center; only the dashboard breadcrumb destination differs.
export default function PortalNotifications(props) {
  return <NotificationsPage {...props} />;
}
