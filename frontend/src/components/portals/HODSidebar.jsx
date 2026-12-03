import { Bell, ClipboardList, LayoutDashboard, MessageSquare, UserRound, Wallet } from 'lucide-react';
import PortalSidebarFrame from './PortalSidebarFrame.jsx';
import { HOD_PAGES } from '../../utils/access.js';

const icons = {
  'HOD Dashboard': LayoutDashboard,
  'Requests from Supervisors': ClipboardList,
  'Payment Requests': Wallet,
  Messages: MessageSquare,
  Notifications: Bell,
  Profile: UserRound
};

const groups = [
  { section: 'DEPARTMENT WORKSPACE', links: HOD_PAGES.map((name) => ({ name, icon: icons[name] })) }
];

const accent = {
  aside: 'bg-white text-black',
  active: 'bg-reference text-black shadow-sm',
  hover: 'hover:bg-hover hover:text-black',
  mutedText: 'text-black',
  sectionText: 'text-black'
};

export default function HODSidebar(props) {
  return <PortalSidebarFrame {...props} accent={accent} groups={groups} />;
}
