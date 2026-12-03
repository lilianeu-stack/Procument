import { Archive, Bell, FileText, LayoutDashboard, MessageSquare, UserRound, Wallet } from 'lucide-react';
import PortalSidebarFrame from './PortalSidebarFrame.jsx';
import { FINANCE_PAGES } from '../../utils/access.js';

const icons = {
  'Finance Dashboard': LayoutDashboard,
  'Payment Requests': Wallet,
  'All Documents': Archive,
  Reports: FileText,
  Messages: MessageSquare,
  Notifications: Bell,
  Profile: UserRound
};

const groups = [
  { section: 'FINANCE WORKSPACE', links: FINANCE_PAGES.map((name) => ({ name, icon: icons[name] })) }
];

const accent = {
  aside: 'bg-white text-black',
  active: 'bg-reference text-black shadow-sm',
  hover: 'hover:bg-hover hover:text-black',
  mutedText: 'text-black',
  sectionText: 'text-black'
};

export default function FinanceSidebar(props) {
  return <PortalSidebarFrame {...props} accent={accent} groups={groups} />;
}
