import { createPortal } from 'react-dom';
import { dateLabel } from '../../utils/format.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';

// The sheet is rendered normally inside the modal for on-screen viewing and a
// second print-only copy is portalled to <body>. Print CSS hides everything
// except .official-print-root, so A4 output contains only the official form.
function OfficialSheet({ children, label }) {
  const sheet = () => <article className="official-document material-request-document" aria-label={label}>
    {children}
  </article>;
  return <>
    {sheet()}
    {typeof document !== 'undefined'
      ? createPortal(<div className="official-print-root">{sheet()}</div>, document.body)
      : null}
  </>;
}

function hasValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

export default function MaterialRequestDocument({ requisition = {} }) {
  const items = Array.isArray(requisition.items) ? requisition.items : [];
  const approved = requisition.supervisorDecision === 'Approved' && Boolean(requisition.supervisorDecisionAt);
  const requester = requisition.requester || requisition.requesterName || requisition.requestedBy || '';
  const requestedAt = requisition.submittedAt || requisition.createdAt;
  const displayReference = requisitionDisplayReference(requisition);
  const supervisor = requisition.supervisorName || requisition.approvedBy || '';
  const columns = [
    { key: 'number', label: 'Item #', weight: 0.6, hasValue: () => true, render: (_, index) => index + 1 },
    {
      key: 'description', label: 'Item Description', weight: 2.4,
      hasValue: (item) => hasValue(item.itemName) || hasValue(item.description),
      render: (item) => <>
        <span className="official-strong">{item.itemName || '—'}</span>
        {item.description && <span className="official-subtext">{item.description}</span>}
      </>
    },
    {
      key: 'quantity', label: 'Quantity', weight: 0.8, hasValue: (item) => hasValue(item.quantity),
      render: (item) => item.quantity ?? '—'
    },
    { key: 'unit', label: 'Unity of Measures', weight: 1.1, hasValue: (item) => hasValue(item.unit), render: (item) => item.unit || 'unit' },
    { key: 'remarks', label: 'Remarks', weight: 1.4, hasValue: (item) => hasValue(item.remarks), render: (item) => item.remarks }
  ];
  const visibleColumns = columns.filter((column) =>
    column.key === 'number' || items.some((item, index) => column.hasValue(item, index))
  );
  const totalColumnWeight = visibleColumns.reduce((total, column) => total + column.weight, 0);

  return <OfficialSheet label="Official material request form">
    <header className="official-header">
      <img src="/procurement-logo.png" alt="Hope Haven logo" className="official-logo" />
      <div className="official-header-text">
        <strong>HOPE HAVEN</strong>
        <span>PROCUREMENT &amp; STORES</span>
      </div>
      <div className="official-header-meta">
        <span>{displayReference}</span>
        <span>{requisition.status || 'Draft'}</span>
        <span>{dateLabel(requestedAt)}</span>
      </div>
    </header>

    <h1 className="official-title">MATERIAL REQUEST FORM</h1>

    <div className="official-details">
      <div className="official-field">
        <span className="official-label">Requesting Department:</span>
        <span className="official-value">{requisition.department || '—'}</span>
      </div>
      <div className="official-field">
        <span className="official-label">Location where the items are needed:</span>
        <span className="official-value">{requisition.location || '—'}</span>
      </div>
    </div>

    {items.length > 0 && <table className="official-table">
      <colgroup>
        {visibleColumns.map((column) => <col key={column.key} style={{ width: `${column.weight / totalColumnWeight * 100}%` }} />)}
      </colgroup>
      <thead>
        <tr>{visibleColumns.map((column) => <th key={column.key}>{column.label}</th>)}</tr>
      </thead>
      <tbody>
        {items.map((item, index) => <tr key={item.id ?? `line-${index}`}>
          {visibleColumns.map((column) => <td key={column.key} className={column.key === 'number' || column.key === 'quantity' ? 'official-center' : ''}>
            {column.render(item, index)}
          </td>)}
        </tr>)}
      </tbody>
    </table>}

    <div className="official-purpose">
      <span className="official-label">Purposes the goods are requested for:</span>
      <p>{requisition.justification || ''}</p>
    </div>

    <div className="official-approval-grid">
      <div>
        <span className="official-label">Name(Requested by):</span>
        <span className="official-value">{requester || '—'}</span>
      </div>
      <div>
        <span className="official-label">Signature:</span>
        <span className="official-value official-signature-line">{requester ? 'Digitally submitted' : ''}</span>
      </div>
      <div>
        <span className="official-label">Requested At:</span>
        <span className="official-value">{requestedAt ? dateLabel(requestedAt) : ''}</span>
      </div>
      <div>
        <span className="official-label">Name(Approved by):</span>
        <span className="official-value">{approved ? (supervisor || '—') : ''}</span>
      </div>
      <div>
        <span className="official-label">Signature:</span>
        <span className="official-value official-signature-line">
          {approved && requisition.supervisorSignature
            ? <img src={requisition.supervisorSignature} alt="Approved by signature" className="official-signature-image" />
            : approved ? 'Digitally approved' : ''}
        </span>
      </div>
      <div>
        <span className="official-label">Date:</span>
        <span className="official-value">{approved ? dateLabel(requisition.supervisorDecisionAt) : ''}</span>
      </div>
    </div>
  </OfficialSheet>;
}
