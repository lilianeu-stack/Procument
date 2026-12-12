import { dateLabel } from '../../utils/format.js';
import { requestTypeLabel } from '../../utils/requestType.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';
import {
  DocumentField, DocumentFooter, DocumentHeader, DocumentInfo,
  DocumentNotes, DocumentSheet, DocumentTitle, SignatureGrid, hasValue
} from './DocumentTemplate.jsx';

// Column definitions drive both the visible-column filtering (only columns that
// carry data are printed) and the row rendering. This keeps the official form
// aligned with the data actually present on each request.
function columnsFor() {
  return [
    {
      key: 'number',
      label: 'Item #',
      weight: 0.6,
      align: 'center',
      hasValue: () => true,
      render: (_item, index) => index + 1
    },
    {
      key: 'itemName',
      label: 'Item Description',
      weight: 2.6,
      hasValue: (item) => hasValue(item.itemName) || hasValue(item.description),
      render: (item) => <>
        <span className="official-strong">{item.itemName || '—'}</span>
        {hasValue(item.description) && <span className="official-subtext">{item.description}</span>}
      </>
    },
    {
      key: 'quantity',
      label: 'Quantity',
      weight: 0.7,
      align: 'center',
      hasValue: (item) => hasValue(item.quantity),
      render: (item) => item.quantity ?? '—'
    },
    {
      key: 'unit',
      label: 'Unit of Measure',
      weight: 0.9,
      hasValue: (item) => hasValue(item.unit),
      render: (item) => item.unit || 'unit'
    },
    {
      key: 'remarks',
      label: 'Remarks',
      weight: 1.2,
      hasValue: (item) => hasValue(item.remarks),
      render: (item) => item.remarks || '—'
    }
  ];
}

export default function MaterialRequestDocument({ requisition = {} }) {
  const items = Array.isArray(requisition.items) ? requisition.items : [];
  const requester = requisition.requester || requisition.requesterName || requisition.requestedBy || '';
  const requestedAt = requisition.submittedAt || requisition.createdAt;
  const displayReference = requisitionDisplayReference(requisition);
  const supervisor = requisition.supervisorName || requisition.approvedBy || '';
  const destination = requisition.requestedDestination
    || requisition.routingDestination
    || requisition.hodDestination
    || '';
  const columns = columnsFor();
  const visibleColumns = columns.filter((column) => items.some((item, index) => column.hasValue(item, index)));
  const totalColumnWeight = visibleColumns.reduce((sum, column) => sum + column.weight, 0);

  const signatures = [
    {
      label: 'Prepared by (Requested by)',
      name: requester,
      date: requestedAt ? dateLabel(requestedAt) : '',
      signature: requisition.requesterSignature
    },
    {
      label: 'Reviewed by (Supervisor)',
      name: supervisor,
      date: requisition.supervisorDecisionAt ? dateLabel(requisition.supervisorDecisionAt) : '',
      signature: requisition.supervisorSignature
    },
    {
      label: 'Approved by (Head of Department)',
      name: requisition.hodName || '',
      date: requisition.hodDecisionAt ? dateLabel(requisition.hodDecisionAt) : '',
      signature: requisition.hodSignature
    }
  ].filter((entry) => entry.label.startsWith('Prepared')
    || hasValue(entry.name) || hasValue(entry.date) || hasValue(entry.signature));

  return <DocumentSheet label="Official material request form">
    <DocumentHeader meta={[displayReference, requisition.status || 'Draft', dateLabel(requestedAt)]} />

    <DocumentTitle subtitle={requisition.title || ''}>MATERIAL REQUEST FORM</DocumentTitle>

    <DocumentInfo>
      <DocumentField label="Requesting Department:" value={requisition.department || '—'} />
      <DocumentField label="Request Type:" value={requestTypeLabel(requisition.requestType)} />
      <DocumentField label="Location where the items are needed:" value={requisition.location || '—'} />
      <DocumentField label="Send to:" value={destination} />
      <DocumentField label="Requested At:" value={requestedAt ? dateLabel(requestedAt) : '—'} />
      {hasValue(requisition.budgetCode) && <DocumentField label="Budget code:" value={requisition.budgetCode} />}
      {hasValue(requisition.requiredBy) && <DocumentField label="Required by:" value={dateLabel(requisition.requiredBy)} />}
    </DocumentInfo>

    {items.length > 0 && <table className="official-table">
      <colgroup>
        {visibleColumns.map((column) => <col key={column.key} style={{ width: `${column.weight / totalColumnWeight * 100}%` }} />)}
      </colgroup>
      <thead>
        <tr>{visibleColumns.map((column) => <th key={column.key} className={column.align === 'center' ? 'official-center' : ''}>{column.label}</th>)}</tr>
      </thead>
      <tbody>
        {items.map((item, index) => <tr key={item.id ?? `line-${index}`}>
          {visibleColumns.map((column) => <td key={column.key} className={column.align === 'center' ? 'official-center' : ''}>
            {column.render(item, index)}
          </td>)}
        </tr>)}
      </tbody>
    </table>}

    <DocumentNotes label="Purposes the goods are requested for:">
      {requisition.justification}
    </DocumentNotes>

    {hasValue(requisition.informationResponse) && <DocumentNotes label="Response to information request:">
      {requisition.informationResponse}
    </DocumentNotes>}

    <SignatureGrid signatures={signatures} />
    <DocumentFooter reference={displayReference} note={`Status: ${requisition.status || 'Draft'}`} />
  </DocumentSheet>;
}
