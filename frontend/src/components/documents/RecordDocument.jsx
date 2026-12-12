import { dateLabel } from '../../utils/format.js';
import {
  DocumentField, DocumentFooter, DocumentHeader, DocumentInfo, DocumentNotes,
  DocumentSection, DocumentSheet, DocumentTable, DocumentTitle, SignatureGrid, hasValue
} from './DocumentTemplate.jsx';

// Titles for every business document type the system can generate. Modules use
// the same title map so a record always presents the same official heading.
export const DOCUMENT_TITLES = {
  requisition: 'MATERIAL REQUEST FORM',
  purchaseRequisition: 'PURCHASE REQUISITION',
  purchaseOrder: 'PURCHASE ORDER',
  goodsReceipt: 'GOODS RECEIVED NOTE',
  delivery: 'DELIVERY NOTE',
  rfq: 'REQUEST FOR QUOTATION',
  rfqQuotation: 'SUPPLIER QUOTATION',
  supplierPricingResponse: 'SUPPLIER QUOTATION',
  supplierQuoteComparison: 'QUOTATION COMPARISON',
  storeRequest: 'STORE REQUEST',
  stockIn: 'STOCK IN DOCUMENT',
  stockOut: 'STOCK OUT DOCUMENT',
  binCard: 'BIN CARD',
  inventoryRecord: 'INVENTORY RECORD',
  pettyCash: 'PETTY CASH VOUCHER',
  payment: 'PAYMENT DOCUMENT',
  approval: 'APPROVAL RECORD',
  rejection: 'REJECTION RECORD',
  evaluation: 'EVALUATION REPORT',
  report: 'BUSINESS REPORT'
};

export function documentTitleFor(type) {
  return DOCUMENT_TITLES[type] || 'BUSINESS DOCUMENT';
}

function firstValue(...values) {
  return values.find((value) => hasValue(value)) ?? '';
}

// Normalises the many record shapes used across the portals into one document
// model: identity, information fields, item columns/rows, notes, totals,
// signatures and footer. Unknown fields are ignored rather than printed empty.
export function buildRecordDocument({ type = '', title = '', record = {}, extra = {} }) {
  const items = Array.isArray(record.items) ? record.items : [];
  const reference = firstValue(
    record.displayReference, record.reference, record.poReference,
    record.requestReference, record.documentReference, ''
  );
  const documentTitle = title || documentTitleFor(type);
  const date = firstValue(record.date, record.createdAt, record.submittedAt, record.issuedAt, record.grnDate);
  const department = firstValue(record.department, record.departmentName, record.receivingDepartment, '');

  const meta = [
    { label: 'Reference', value: reference },
    { label: 'Date', value: hasValue(date) ? dateLabel(date) : '' },
    { label: 'Department', value: department },
    { label: 'Status', value: firstValue(record.status, record.stage, '') },
    ...(extra.meta || [])
  ];

  const columns = extra.columns || [
    {
      key: 'number', label: '#', weight: 0.5, align: 'center',
      render: (_row, index) => index + 1
    },
    {
      key: 'itemName', label: 'Item description', weight: 3,
      render: (row) => <>
        <span className="official-strong">{firstValue(row.itemName, row.Item, row.name, row.description, '—')}</span>
        {hasValue(row.description) && hasValue(row.itemName) && <span className="official-subtext">{row.description}</span>}
        {hasValue(row.Comment) && <span className="official-subtext">{row.Comment}</span>}
      </>
    },
    {
      key: 'quantity', label: 'Quantity', weight: 0.8, align: 'center',
      render: (row) => firstValue(row.quantity, row.Quantity, '—')
    },
    {
      key: 'unit', label: 'Unit', weight: 0.8,
      render: (row) => firstValue(row.unit, row.Unit, 'unit')
    }
  ];

  const signatures = extra.signatures || [
    { label: 'Prepared by', name: firstValue(record.preparedBy, record.createdByName, record.requester, record.requesterName, ''), date: hasValue(date) ? dateLabel(date) : '', signature: record.preparedSignature },
    { label: 'Reviewed by', name: firstValue(record.reviewedBy, record.verifiedByName, record.supervisorName, ''), date: firstValue(record.reviewedAt, record.verifiedAt, record.supervisorDecisionAt, '') ? dateLabel(firstValue(record.reviewedAt, record.verifiedAt, record.supervisorDecisionAt)) : '', signature: firstValue(record.reviewedSignature, record.verifiedSignature, record.supervisorSignature) },
    { label: 'Approved by', name: firstValue(record.approvedBy, record.hodName, record.authorisedBy, ''), date: firstValue(record.approvedAt, record.hodDecisionAt, record.authorisedAt, '') ? dateLabel(firstValue(record.approvedAt, record.hodDecisionAt, record.authorisedAt)) : '', signature: firstValue(record.approvedSignature, record.hodSignature) }
  ].filter((entry) => hasValue(entry.name) || hasValue(entry.date) || hasValue(entry.signature));

  return {
    type,
    title: documentTitle,
    subtitle: firstValue(record.title, extra.subtitle, ''),
    reference,
    status: firstValue(record.status, record.stage, ''),
    date,
    meta,
    fields: extra.fields || [],
    notes: extra.notes || firstValue(record.justification, record.notes, record.purpose, record.comments, ''),
    notesLabel: extra.notesLabel || 'Purpose / comments',
    columns,
    rows: extra.rows || items,
    totals: extra.totals || [],
    signatures,
    footerNote: extra.footerNote || `Status: ${firstValue(record.status, record.stage, 'Record')}`,
    landscape: Boolean(extra.landscape)
  };
}

export default function RecordDocument({ document = {}, className = '' }) {
  const model = document.title ? document : buildRecordDocument({ record: document });
  const fields = (model.meta || []).filter((field) => hasValue(field.value) || hasValue(field.children));
  const hasRows = Array.isArray(model.rows) && model.rows.length > 0;

  return <DocumentSheet label={`Official ${model.title.toLowerCase()}`}
    className={`${model.landscape ? 'official-landscape ' : ''}${className}`.trim()}>
    <DocumentHeader meta={[model.reference, model.status, hasValue(model.date) ? dateLabel(model.date) : '']} />
    <DocumentTitle subtitle={model.subtitle}>{model.title}</DocumentTitle>

    {fields.length > 0 && <DocumentInfo>
      {fields.map((field, index) => <DocumentField key={`${field.label}-${index}`} label={field.label}
        value={field.value} wide={field.wide}>{field.children}</DocumentField>)}
    </DocumentInfo>}

    {(model.fields || []).length > 0 && <DocumentSection title="Document details">
      <DocumentInfo>
        {model.fields.map((field, index) => <DocumentField key={`${field.label}-${index}`} label={field.label}
          value={field.value} wide={field.wide}>{field.children}</DocumentField>)}
      </DocumentInfo>
    </DocumentSection>}

    {hasRows && <DocumentTable columns={model.columns} rows={model.rows} emptyMessage="No line items." />}

    {hasValue(model.notes) && <DocumentNotes label={`${model.notesLabel}:`}>{model.notes}</DocumentNotes>}

    {(model.totals || []).length > 0 && <div className="official-po-totals">
      {model.totals.map((total, index) => <div key={`${total.label}-${index}`}>
        <span className={total.strong ? 'official-strong' : ''}>{total.label}</span>
        <span className="official-value">{total.value}</span>
      </div>)}
    </div>}

    <SignatureGrid signatures={model.signatures || []} />
    <DocumentFooter reference={model.reference} note={model.footerNote} />
  </DocumentSheet>;
}
