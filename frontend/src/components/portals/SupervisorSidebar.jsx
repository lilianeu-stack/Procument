import {
  Bell, Boxes, ClipboardList, History, LayoutDashboard, UserRound
} from 'lucide-react';
import PortalSidebarFrame from './PortalSidebarFrame.jsx';
import { PROFILE_PAGE } from '../../utils/access.js';

// Explicit page names keep the sidebar stable when the Supervisor page set
// changes (for example when the Requester pages were merged in).
//
// The Reviewer navigation is intentionally trimmed: Department management,
// the request review queues and department messaging stay reachable from the
// dashboard and notification links, but are no longer sidebar entries.
const groups = [
  { section: 'SUPERVISOR WORKSPACE', links: [
    { name: 'Supervisor Dashboard', icon: LayoutDashboard },
    { name: 'My Procurement Requests', label: 'My Requests', icon: ClipboardList },
    { name: 'My Request History', icon: History },
    { name: 'Stock Overview', icon: Boxes }
  ] },
  { section: 'COMMUNICATION', links: [
    { name: 'Notifications', icon: Bell }
  ] },
  { section: 'ACCOUNT', links: [
    { name: PROFILE_PAGE, icon: UserRound }
  ] }
];

const accent = {
  aside: 'bg-white text-black',
  active: 'bg-reference text-black shadow-sm',
  hover: 'hover:bg-hover hover:text-black',
  mutedText: 'text-black',
  sectionText: 'text-black'
};

export default function SupervisorSidebar(props) {
  return <PortalSidebarFrame {...props} accent={accent} groups={groups} />;
}
