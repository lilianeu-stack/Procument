import { ArrowUpFromLine, PackageMinus } from 'lucide-react';
import { dateTimeLabel } from '../utils/format.js';

function readField(lines, prefix) {
  const line = lines.find((value) => value.startsWith(`${prefix}:`));
  return line ? line.slice(prefix.length + 1).trim() : '';
}

export function parseStockIssuanceBody(body, fallbackReference = '') {
  const lines = String(body || '').split(/\r?\n/);
  const items = [];
  const remainingItems = [];
  let currentItem = null;

  for (const line of lines) {
    if (line.startsWith('Item: ')) {
      if (currentItem) items.push(currentItem);
      currentItem = { name: line.slice(6), description: '', quantity: '', issuedFrom: '', remarks: '' };
    } else if (currentItem && line.startsWith('Item Description: ')) {
      currentItem.description = line.slice('Item Description: '.length);
    } else if (currentItem && line.startsWith('Quantity Issued: ')) {
      currentItem.quantity = line.slice('Quantity Issued: '.length);
    } else if (currentItem && line.startsWith('Issued From: ')) {
      currentItem.issuedFrom = line.slice('Issued From: '.length);
    } else if (currentItem && line.startsWith('Item Remarks: ')) {
      currentItem.remarks = line.slice('Item Remarks: '.length);
    } else if (line.startsWith('Remaining Item: ')) {
      remainingItems.push(line.slice('Remaining Item: '.length));
      if (currentItem) {
        items.push(currentItem);
        currentItem = null;
      }
    }
  }
  if (currentItem) items.push(currentItem);

  return {
    partial: lines[0]?.includes('PARTIAL STOCK ISSUANCE') || false,
    reference: readField(lines, 'Issuance Reference') || fallbackReference,
    requestReference: readField(lines, 'Original Request Reference'),
    destination: readField(lines, 'Destination Department') || 'Not specified',
    requester: readField(lines, 'Requester Name') || 'Not specified',
    issuedBy: readField(lines, 'Issued By') || 'Not specified',
    issuedAt: readField(lines, 'Date and Time'),
    remarks: readField(lines, 'Remarks'),
    items,
    remainingItems
  };
}

function Detail({ label, children, prominent = false }) {
  return <div className={`min-w-0 rounded-lg border px-3 py-2 ${prominent ? 'border-strong bg-hover' : 'border-subtle bg-white'}`}>
    <dt className="text-[9px] font-extrabold uppercase tracking-wide text-black">{label}</dt>
    <dd className={`mt-1 break-words text-[11px] text-black ${prominent ? 'font-extrabold' : 'font-semibold'}`}>{children || '—'}</dd>
  </div>;
}

export default function StockIssuanceNotification({
  notification, compact = false, onView, canOpen = true, actions = null
}) {
  const details = parseStockIssuanceBody(notification.body, notification.relatedRecordId);
  const sourceLocations = [...new Set(details.items.map((item) => item.issuedFrom).filter(Boolean))];

  return <article className={`rounded-xl border border-strong bg-white text-black ${compact ? 'p-3' : 'p-4'}`}>
    <header className="flex items-start gap-3">
      <span className="relative grid h-9 w-9 shrink-0 place-items-center rounded-lg border border-subtle bg-hover text-black" aria-hidden="true">
        <PackageMinus size={19} />
        <ArrowUpFromLine size={10} className="absolute -bottom-0.5 -right-0.5 rounded-sm bg-white" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          {!notification.isRead && <span className="rounded border border-subtle bg-white px-1.5 py-0.5 text-[9px] font-extrabold uppercase">New</span>}
          <span className="rounded border border-strong bg-hover px-1.5 py-0.5 text-[9px] font-extrabold uppercase">STOCK ISSUANCE</span>
          {details.partial && <span className="rounded border border-strong bg-white px-1.5 py-0.5 text-[9px] font-extrabold uppercase">PARTIAL STOCK ISSUANCE</span>}
        </div>
        <h3 className="mt-1 text-xs font-extrabold">{notification.title}</h3>
        <p className="mt-1 text-[10px]">{dateTimeLabel(details.issuedAt || notification.createdAt)}</p>
      </div>
    </header>

    <dl className={`mt-3 grid gap-2 ${compact ? 'grid-cols-1' : 'sm:grid-cols-2'}`}>
      <Detail label="Issuance Reference">{details.reference}</Detail>
      <Detail label="Original Request Reference">{details.requestReference}</Detail>
      <div className={`rounded-lg border border-subtle bg-white px-3 py-2 ${compact ? '' : 'sm:col-span-2'}`}>
        <dt className="text-[9px] font-extrabold uppercase tracking-wide">Items Issued</dt>
        <dd className="mt-1 space-y-1">
          {details.items.length ? details.items.map((item, index) => <div key={`${item.name}-${index}`} className="flex flex-wrap justify-between gap-x-3 text-[11px]">
            <span>
              <span className="font-extrabold">{item.name || 'Item'}</span>
              {item.description && <span className="block text-[10px]">{item.description}</span>}
            </span>
            <span className="font-extrabold">{item.quantity}</span>
          </div>) : <span className="text-[11px]">See issuance details.</span>}
        </dd>
      </div>
      <Detail label="ISSUED FROM">{sourceLocations.join('; ') || 'Not recorded'}</Detail>
      <Detail label="GOING TO" prominent>{details.destination}</Detail>
      <Detail label="Requested By">{details.requester}</Detail>
      <Detail label="Issued By">{details.issuedBy}</Detail>
      {details.remainingItems.length > 0 && <div className="rounded-lg border border-subtle bg-hover px-3 py-2">
        <dt className="text-[9px] font-extrabold uppercase tracking-wide">Remaining Quantity</dt>
        <dd className="mt-1 text-[11px] font-semibold">{details.remainingItems.join('; ')}</dd>
      </div>}
      {(details.remarks || details.items.some((item) => item.remarks)) && <div className="rounded-lg border border-subtle bg-white px-3 py-2">
        <dt className="text-[9px] font-extrabold uppercase tracking-wide">Remarks</dt>
        <dd className="mt-1 text-[11px]">{[details.remarks, ...details.items.map((item) => item.remarks)].filter(Boolean).join('; ')}</dd>
      </div>}
    </dl>

    <footer className="mt-3 flex flex-wrap items-center justify-between gap-2">
      <button type="button" disabled={!canOpen} onClick={() => onView?.(notification)}
        className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-strong bg-white px-3 py-1.5 text-[10px] font-extrabold text-black hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:cursor-not-allowed">
        View Issuance Details
      </button>
      {actions}
    </footer>
  </article>;
}
