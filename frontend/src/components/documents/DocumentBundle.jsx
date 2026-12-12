import RecordDocument, { buildRecordDocument } from './RecordDocument.jsx';

// A procurement bundle groups the related documents of one process (request,
// approved requisition, RFQ, quotations, evaluation, purchase order, GRN and
// approvals) into one printable file. Each document keeps its own title and
// reference while sharing the same corporate template.
export default function DocumentBundle({ documents = [], className = '' }) {
  const models = documents.map((entry) => (
    entry && entry.title && entry.columns
      ? entry
      : buildRecordDocument({ type: entry?.type, title: entry?.title, record: entry?.record || {}, extra: entry?.extra || {} })
  ));
  if (!models.length) return null;
  return <div className={`document-bundle ${className}`.trim()}>
    {models.map((model, index) => <div className="document-bundle-item" key={`${model.reference || model.title}-${index}`}>
      <RecordDocument document={model} />
    </div>)}
  </div>;
}
