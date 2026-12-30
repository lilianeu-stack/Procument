import {
  AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Boxes, Clock3, PackageCheck, ClipboardCheck
} from 'lucide-react';
import PageCard from '../ui/PageCard.jsx';
import { EmptyState, PortalBadge, StatCard, TableScroll } from './PortalUi.jsx';
import { dateTimeLabel } from '../../utils/format.js';
import { statusTone } from '../../utils/status.js';

export default function StockKeeperDashboard({ summary, onNavigate }) {
  const stats = summary?.stats || {};
  const subStocks = summary?.subStocks || [];
  const activities = summary?.recentActivities || [];
  const cards = [
    { label: 'Total Stock Items', value: stats.totalStockItems ?? '—', note: 'Items in the inventory catalogue', icon: Boxes, tone: 'blue', page: 'Bin Card' },
    { label: 'Total Stock In', value: stats.totalStockIn ?? '—', note: 'Units recorded as received', icon: ArrowDownToLine, tone: 'emerald', page: 'Bin Card' },
    { label: 'Total Stock Out', value: stats.totalStockOut ?? '—', note: 'Units issued or adjusted out', icon: ArrowUpFromLine, tone: 'amber', page: 'Bin Card' },
    { label: 'Available Stock Balance', value: stats.availableStockBalance ?? '—', note: 'Units currently on hand', icon: PackageCheck, tone: 'indigo', page: 'Bin Card' },
    { label: 'Low Stock Items', value: stats.lowStockItems ?? '—', note: `${stats.zeroStockItems ?? 0} items at zero balance`, icon: AlertTriangle, tone: 'red', page: 'Bin Card' },
    { label: 'Assigned Sub-Stocks', value: stats.assignedSubStocks ?? '—', note: 'Sub-Stocks you are assigned to manage', icon: Boxes, tone: 'blue', page: 'Stock Overview' },
    { label: 'Pending GRNs', value: stats.pendingGrns ?? '—', note: 'Signed supplier receipts awaiting physical review', icon: ClipboardCheck, tone: 'amber', page: 'Pending GRNs' },
    { label: 'Recent Stock Activities', value: activities.length, note: 'Latest recorded transactions', icon: Clock3, tone: 'slate', page: 'Bin Card' }
  ];

  return <div className="space-y-5">
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {cards.map((card) => <StatCard key={card.label} {...card} onClick={() => onNavigate(card.page)} />)}
    </section>
    <section className="grid gap-4 xl:grid-cols-2">
      <PageCard title="Assigned Sub-Stock summary" description="Independent inventory totals and alerts for each Sub-Stock assigned to you.">
        {!subStocks.length ? <EmptyState title="No Sub-Stocks assigned"
          description="Ask an administrator to assign an active Sub-Stock before managing inventory." />
          : <TableScroll minWidth={720}>
            <table className="w-full text-left text-xs">
              <thead className="bg-white text-[10px] uppercase text-black">
                <tr>{['Sub-Stock', 'Department', 'Items', 'Available', 'Low / out', 'Status'].map((label) =>
                  <th key={label} className="whitespace-nowrap px-3 py-3">{label}</th>)}</tr>
              </thead>
              <tbody className="divide-y divide-subtle">
                {subStocks.map((stock) => <tr key={stock.id}>
                  <td className="px-3 py-3">
                    <p className="font-bold">{stock.name}</p>
                    <p className="mt-1 text-[10px]">{stock.code}</p>
                  </td>
                  <td className="px-3 py-3">{[stock.departmentName, stock.subDepartmentName].filter(Boolean).join(' · ') || '—'}</td>
                  <td className="px-3 py-3 tabular-nums">{stock.totalItems}</td>
                  <td className="px-3 py-3 tabular-nums">{stock.availableQuantity}</td>
                  <td className="px-3 py-3 tabular-nums">{stock.lowStockItems} / {stock.outOfStockItems}</td>
                  <td className="px-3 py-3"><PortalBadge tone={statusTone(stock.status)}>{stock.status}</PortalBadge></td>
                </tr>)}
              </tbody>
            </table>
          </TableScroll>}
      </PageCard>
      <PageCard title="Recent stock transactions" description="Stock In and Stock Out activity across only your assigned Sub-Stocks."
        action={<button type="button" onClick={() => onNavigate('Inventory Reports')}
          className="text-xs font-bold text-black underline hover:text-black">View reports</button>}>
        {!activities.length ? <EmptyState title="No stock transactions yet"
          description="Accepted receipts and confirmed issues will appear here." />
          : <div className="divide-y divide-subtle">
            {activities.map((activity) => <div key={activity.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className="truncate text-xs font-bold">{activity.itemName} · {activity.type}</p>
                <p className="mt-1 truncate text-[10px]">
                  {[activity.subStockName, activity.referenceNo, activity.updatedBy].filter(Boolean).join(' · ')}
                </p>
                <p className="mt-1 text-[10px]">{dateTimeLabel(activity.movementAt)}</p>
              </div>
              <div className="text-right">
                <PortalBadge tone={activity.direction === 'In' ? 'emerald' : 'amber'}>
                  {activity.direction} {activity.quantity} {activity.unit || 'unit'}
                </PortalBadge>
                <p className="mt-1 text-[10px]">Balance: {activity.balance}</p>
              </div>
            </div>)}
          </div>}
      </PageCard>
    </section>
  </div>;
}
