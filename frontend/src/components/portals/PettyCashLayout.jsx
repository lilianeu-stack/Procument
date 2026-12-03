import PortalLayout from './PortalLayout.jsx';
import PettyCashSidebar from './PettyCashSidebar.jsx';

export default function PettyCashLayout(props) {
  return <PortalLayout {...props} portal="petty-cash" sidebar={PettyCashSidebar} />;
}
