import PortalLayout from './PortalLayout.jsx';
import HODSidebar from './HODSidebar.jsx';

export default function HODLayout(props) {
  return <PortalLayout {...props} portal="hod" sidebar={HODSidebar} />;
}
