import PortalLayout from './PortalLayout.jsx';
import FinanceSidebar from './FinanceSidebar.jsx';

export default function FinanceLayout(props) {
  return <PortalLayout {...props} portal="finance" sidebar={FinanceSidebar} />;
}
