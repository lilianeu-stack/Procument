import AppLayout from '../layout/AppLayout.jsx';

// The Administrator portal preserves the existing system-wide shell.
export default function AdminLayout(props) {
  const portalLabel = props.user?.role === 'auditor' ? 'Auditor Portal' : 'Administrator Portal';
  return <AppLayout {...props} portalLabel={portalLabel} />;
}
