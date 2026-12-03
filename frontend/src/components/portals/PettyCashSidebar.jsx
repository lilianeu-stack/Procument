import { Archive, Bell, FileBarChart, FileText, LayoutDashboard, MessageSquare, UserRound, Wallet } from 'lucide-react';
import PortalSidebarFrame from './PortalSidebarFrame.jsx';
import { PETTY_CASH_PAGES } from '../../utils/access.js';

const icons = {
  'Petty Cash Dashboard': LayoutDashboard,
  Instructions: Wallet,
  'Payment Records': FileText,
  Ledger: FileText,
  Reports: FileBarChart,
  'All Documents': Archive,
  Messages: MessageSquare,
  Notifications: Bell,
  Profile: UserRound
};

const groups = [
  { section: 'PETTY CASH WORKSPACE', links: PETTY_CASH_PAGES.map((name) => ({ name, icon: icons[name] })) }
];

const accent = {
  aside: 'bg-white text-black',
  active: 'bg-reference text-black shadow-sm',
  hover: 'hover:bg-hover hover:text-black',
  mutedText: 'text-black',
  sectionText: 'text-black'
};

export default function PettyCashSidebar(props) {
  return <PortalSidebarFrame {...props} accent={accent} groups={groups} />;
}
