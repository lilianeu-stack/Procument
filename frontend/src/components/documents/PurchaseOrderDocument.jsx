import { dateLabel } from '../../utils/format.js';
import { DocumentFooter, DocumentNotes, DocumentSheet, hasValue } from './DocumentTemplate.jsx';

function Field({ label, value, wide = false }) {
  return <div className={`official-po-field${wide ? ' official-po-field-wide' : ''}`}>
    <span className="official-label">{label}</span>
    <span className="official-value">{value || ''}</span>
  </div>;
}

function SignatureLine({ label, name, date, signature }) {
  return <div className="official-po-signature-line">
    <span className="official-label">{label}</span>
    <span className="official-po-signature-image">
      {signature ? <img src={signature} alt={`${label} signature`} /> : null}
    </span>
    <span className="official-signature-line" />
    <span className="official-value">{name || ''}</span>
    <span className="official-value official-po-signature-date">{date || ''}</span>
  </div>;
}

export default function PurchaseOrderDocument({ order = {} }) {
  const items = Array.isArray(order.items) ? order.items : [];
  const approved = Boolean(order.approvedAt)
    || ['Approved', 'Partially received', 'Received', 'Completed'].includes(order.status);
  const reference = order.reference || order.displayReference || '';
  const currencySymbol = order.currencySymbol || '';
  const amount = (value) => hasValue(value) && Number.isFinite(Number(value))
    ? `${currencySymbol}${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    : '';
  // Stored orders carry lineTotal; older snapshots carry total or only a price.
  const lineAmount = (item) => item.total ?? item.lineTotal
    ?? (hasValue(item.unitPrice) ? Number(item.quantity) * Number(item.unitPrice) : null);

  return <DocumentSheet label="Official purchase order" className="purchase-order-document">
    <header className="official-header">
      <img src="/procurement-logo.png" alt="Hope Haven logo" className="official-logo" />
      <div className="official-header-text">
        <strong>HOPE HAVEN</strong>
        <span>PROCUREMENT &amp; STORES</span>
      </div>
      <div className="official-header-meta">
        <span>{reference}</span>
        <span>{order.status || 'Pending approval'}</span>
        <span>{dateLabel(order.createdAt || order.date)}</span>
      </div>
    </header>

    <div className="official-title-block">
      <h1 className="official-title">PURCHASE ORDER</h1>
      {hasValue(order.title) && <p className="official-subtitle">{order.title}</p>}
    </div>

    <div className="official-po-grid">
      <Field label="Supplier:" value={order.supplier || '—'} />
      <Field label="P.O No:" value={reference || '—'} />
      <Field label="Supplier Contact:" value={order.supplierContact || '—'} />
      <Field label="Type:" value={order.type || 'Standard'} />
      <Field label="Address:" value={order.supplierAddress || '—'} />
      <Field label="Date:" value={dateLabel(order.createdAt || order.date) || '—'} />
      <Field label="Date of Delivery:" value={dateLabel(order.deliveryDate) || '—'} />
      {hasValue(order.requestReference) && <Field label="Request reference:" value={order.requestReference} />}
    </div>

    <section className="official-po-notice">
      <strong>Gentlemen:</strong>
      <p>Please furnish this office the following articles subject to the terms and conditions contained herein:</p>
    </section>

    <table className="official-table official-po-table">
      <colgroup>
        <col style={{ width: '9%' }} />
        <col style={{ width: '12%' }} />
        <col style={{ width: '10%' }} />
        <col style={{ width: '49%' }} />
        <col style={{ width: '20%' }} />
      </colgroup>
      <thead>
        <tr>
          <th className="official-center">Item No.</th>
          <th className="official-center">Quantity</th>
          <th>Unit</th>
          <th>Description</th>
          <th className="official-right">Amount</th>
        </tr>
      </thead>
      <tbody>
        {(items.length ? items : [null]).map((item, index) => <tr key={item?.id ?? `line-${index}`}>
          <td className="official-center">{index + 1}</td>
          <td className="official-center">{item ? (item.quantity ?? '—') : ''}</td>
          <td>{item ? (item.unit || 'unit') : ''}</td>
          <td>
            {item ? <>
              <span className="official-strong">{item.itemName || '—'}</span>
              {item.description && <span className="official-subtext">{item.description}</span>}
            </> : null}
          </td>
          <td className="official-right">{item ? amount(lineAmount(item)) : ''}</td>
        </tr>)}
      </tbody>
    </table>

    {(hasValue(order.subtotal) || hasValue(order.total)) && <div className="official-po-totals">
      {hasValue(order.subtotal) && <div><span>Subtotal</span><span className="official-value">{amount(order.subtotal)}</span></div>}
      {hasValue(order.tax) && <div><span>Tax</span><span className="official-value">{amount(order.tax)}</span></div>}
      <div><span className="official-strong">Total</span><span className="official-value">{amount(order.total)}</span></div>
    </div>}

    <p className="official-po-terms">
      In case of failure to make the full delivery within the time specified and specification above.
    </p>

    {hasValue(order.notes) && <DocumentNotes label="Terms and conditions:">{order.notes}</DocumentNotes>}

    <section className="official-po-approval">
      <p className="official-po-signoff">Sincerely Yours,</p>
      <div className="official-po-signature-grid">
        {approved
          ? order.approvedSignature
            ? <SignatureLine label="Approved By:" name={order.approvedBy} date={dateLabel(order.approvedAt)} signature={order.approvedSignature} />
            : null
          : <SignatureLine label="Prepared By:" name={order.preparedBy} signature={order.preparedSignature} />}
      </div>
    </section>

    <DocumentFooter reference={reference} note={`Status: ${order.status || 'Pending approval'}`} />
  </DocumentSheet>;
}
