import AppLayout from '../layout/AppLayout.jsx';

// The Administrator portal preserves the existing system-wide shell.
export default function AdminLayout(props) {
  const roles = Array.isArray(props.user?.roles) && props.user.roles.length ? props.user.roles : [props.user?.role];
  const portalLabel = roles.length === 1 && roles[0] === 'auditor' ? 'Auditor Portal' : 'Administrator Portal';
  return <AppLayout {...props} portalLabel={portalLabel} />;
}
