import { useCallback, useEffect, useState } from 'react';
import { Mail, MessageSquare, Phone } from 'lucide-react';
import PageCard from '../ui/PageCard.jsx';
import ReportToolbar from '../ui/ReportToolbar.jsx';
import {
  EmptyState, ErrorState, LoadingState, SearchField, TableScroll, secondaryButtonClass
} from './PortalUi.jsx';
import { dateLabel } from '../../utils/format.js';
import { roleLabel } from '../../utils/access.js';

const REPORT = {
  exportKey: 'supervisorRequesters',
  title: 'Department users',
  fields: [{ key: 'created', label: 'Date added' }],
  defaultField: 'created'
};

// Lists the active members of the Supervisor's Department. The Requester role
// was merged into Supervisor, so there is no separate group of requesters to
// list; colleagues here include the Supervisor, Stock Keeper and Approver.
export default function SupervisorRequesters({ portalApi, navigate, user = {} }) {
  const [search, setSearch] = useState('');
  const [dateFilter, setDateFilter] = useState({});
  const [users, setUsers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await portalApi.getRequesters();
      setUsers(response.users || response.requesters || []);
    } catch (exception) {
      setError(exception.message || 'Department users could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [portalApi]);

  useEffect(() => { load(); }, [load]);

  const filtered = users.filter((member) =>
    `${member.name} ${member.email}`.toLowerCase().includes(search.toLowerCase()));
  const reportUser = user?.name
    ? { name: user.name, roleLabel: roleLabel(user.role), department: user.department }
    : null;

  return <>
    <ReportToolbar
      report={REPORT}
      dateFilter={dateFilter}
      onDateFilterChange={setDateFilter}
      params={{ search }}
      user={reportUser}
      department={user.department || ''}
      scope="department users"
    />
    <PageCard title="Department users" description="Active members of your Department and their request activity."
    action={<button type="button" onClick={() => navigate('Department Messages')} className={secondaryButtonClass()}>
      <MessageSquare size={13} />Open messages
    </button>}>
    <div className="border-b border-subtle bg-white px-4 py-4 sm:px-5">
      <SearchField value={search} onChange={setSearch} placeholder="Name or email…" className="w-full sm:w-72" />
    </div>
    <ErrorState message={error} onRetry={load} />
    {loading ? <LoadingState label="Loading department users…" /> : !filtered.length ?
      <EmptyState title="No Department users found" description="Try another search, or ask an Administrator to add members to your Department." /> :
      <TableScroll minWidth={840}>
        <table className="w-full text-left text-xs">
          <thead className="bg-white text-[10px] uppercase text-black">
            <tr>{['Name', 'Email', 'Phone', 'Role', 'Requests', 'Joined', 'Actions'].map((heading) =>
              <th key={heading} className="whitespace-nowrap px-4 py-3 font-bold">{heading}</th>)}</tr>
          </thead>
          <tbody className="divide-y divide-subtle">
            {filtered.map((member) => <tr key={member.id} className="hover:bg-white">
              <td className="whitespace-nowrap px-4 py-3 font-bold">{member.name}</td>
              <td className="whitespace-nowrap px-4 py-3"><span className="inline-flex items-center gap-1.5"><Mail size={12} className="text-black" />{member.email}</span></td>
              <td className="whitespace-nowrap px-4 py-3"><span className="inline-flex items-center gap-1.5"><Phone size={12} className="text-black" />{member.phone || '—'}</span></td>
              <td className="whitespace-nowrap px-4 py-3">{roleLabel(member.role)}</td>
              <td className="whitespace-nowrap px-4 py-3 font-bold">{member.requestCount ?? 0}</td>
              <td className="whitespace-nowrap px-4 py-3">{dateLabel(member.createdAt)}</td>
              <td className="whitespace-nowrap px-4 py-3">
                <button type="button" onClick={() => navigate('Department Messages', { userId: member.id })} className={secondaryButtonClass('px-2.5 py-1.5')}>
                  <MessageSquare size={13} />Message
                </button>
              </td>
            </tr>)}
          </tbody>
        </table>
      </TableScroll>}
    </PageCard>
  </>;
}
