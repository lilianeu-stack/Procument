import PortalSidebarFrame from './PortalSidebarFrame.jsx';
import { roleNavigationGroupsForUser } from '../../utils/roleNavigation.js';

const accent = {
  aside: 'bg-white text-black',
  active: 'bg-reference text-black shadow-sm',
  hover: 'hover:bg-hover hover:text-black',
  mutedText: 'text-black',
  sectionText: 'text-black'
};

export default function StockKeeperSidebar(props) {
  return <PortalSidebarFrame {...props} accent={accent} groups={roleNavigationGroupsForUser(props.user)} includeWorkspacePages={false} />;
}
