import {
  AlertTriangle, ArrowDownToLine, ArrowUpFromLine, Boxes, Clock3, PackageCheck
} from 'lucide-react';
import { StatCard } from './PortalUi.jsx';

export default function StockKeeperDashboard({ summary, onNavigate }) {
  const stats = summary?.stats || {};
  const cards = [
    { label: 'Total Stock Items', value: stats.totalStockItems ?? '—', note: 'Items in the inventory catalogue', icon: Boxes, tone: 'blue', page: 'Bin Card' },
    { label: 'Total Stock In', value: stats.totalStockIn ?? '—', note: 'Units recorded as received', icon: ArrowDownToLine, tone: 'emerald', page: 'Bin Card' },
    { label: 'Total Stock Out', value: stats.totalStockOut ?? '—', note: 'Units issued or adjusted out', icon: ArrowUpFromLine, tone: 'amber', page: 'Bin Card' },
    { label: 'Available Stock Balance', value: stats.availableStockBalance ?? '—', note: 'Units currently on hand', icon: PackageCheck, tone: 'indigo', page: 'Bin Card' },
    { label: 'Low Stock Items', value: stats.lowStockItems ?? '—', note: `${stats.zeroStockItems ?? 0} items at zero balance`, icon: AlertTriangle, tone: 'red', page: 'Bin Card' },
    { label: 'Recent Stock Activities', value: summary?.recentActivities?.length ?? '—', note: 'Latest recorded transactions', icon: Clock3, tone: 'slate', page: 'Bin Card' }
  ];

  return <div className="space-y-5">
    <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {cards.map((card) => <StatCard key={card.label} {...card} onClick={() => onNavigate(card.page)} />)}
    </section>
  </div>;
}
