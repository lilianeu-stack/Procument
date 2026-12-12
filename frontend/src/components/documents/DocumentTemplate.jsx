import { createPortal } from 'react-dom';

// ---------------------------------------------------------------------------
// Modern Corporate Business Document template.
//
// Every official document in the system is composed from these primitives so
// that screen previews, printouts and downloaded PDFs share one structure:
//   masthead -> title -> information block -> content tables -> signatures ->
//   footer.
//
// The sheet is rendered once inside the page/modal for on-screen viewing and a
// second copy is portalled to <body>. Print CSS hides everything except
// .official-print-root, so the printed page contains only the business document
// with consistent A4 margins and no dashboard chrome.
// ---------------------------------------------------------------------------

function hasValue(value) {
  return value !== null && value !== undefined && String(value).trim() !== '';
}

export function DocumentSheet({ children, label = 'Business document', className = '' }) {
  const sheet = () => (
    <article className={`official-document business-document ${className}`.trim()} aria-label={label}>
      {children}
    </article>
  );
  return <>
    {sheet()}
    {typeof document !== 'undefined'
      ? createPortal(<div className="official-print-root">{sheet()}</div>, document.body)
      : null}
  </>;
}

export function DocumentHeader({ meta = [] }) {
  const lines = meta.filter(hasValue);
  return <header className="official-header">
    <img src="/procurement-logo.png" alt="Hope Haven logo" className="official-logo" />
    <div className="official-header-text">
      <strong>HOPE HAVEN</strong>
      <span>PROCUREMENT &amp; STORES</span>
    </div>
    {lines.length > 0 && <div className="official-header-meta">
      {lines.map((line, index) => <span key={`${line}-${index}`}>{line}</span>)}
    </div>}
  </header>;
}

export function DocumentTitle({ children, subtitle = '' }) {
  return <div className="official-title-block">
    <h1 className="official-title">{children}</h1>
    {hasValue(subtitle) && <p className="official-subtitle">{subtitle}</p>}
  </div>;
}

export function DocumentInfo({ children, className = '' }) {
  return <div className={`official-info-grid ${className}`.trim()}>{children}</div>;
}

export function DocumentField({ label, value, children, className = '', wide = false }) {
  const content = children ?? value;
  if (!hasValue(content) && !children) return null;
  return <div className={`official-field${wide ? ' official-field-wide' : ''} ${className}`.trim()}>
    <span className="official-label">{label}</span>
    <span className="official-value">{content}</span>
  </div>;
}

export function DocumentSection({ title, children, className = '', avoidBreak = false }) {
  return <section className={`official-section${avoidBreak ? ' official-keep' : ''} ${className}`.trim()}>
    {hasValue(title) && <h2 className="official-section-title">{title}</h2>}
    <div className="official-section-body">{children}</div>
  </section>;
}

// Professional bordered table. Column weights are relative widths and are
// normalised so the table always fills the printable page width.
export function DocumentTable({ columns = [], rows = [], emptyMessage = 'No records.', className = '' }) {
  const visible = columns.filter((column) => column.visible !== false);
  if (!visible.length) return null;
  const totalWeight = visible.reduce((sum, column) => sum + (column.weight || 1), 0);
  return <table className={`official-table ${className}`.trim()}>
    <colgroup>
      {visible.map((column) => <col key={column.key} style={{ width: `${(column.weight || 1) / totalWeight * 100}%` }} />)}
    </colgroup>
    <thead>
      <tr>{visible.map((column) => <th key={column.key} className={column.align === 'center' ? 'official-center' : column.align === 'right' ? 'official-right' : ''}>{column.label}</th>)}</tr>
    </thead>
    <tbody>
      {rows.length === 0 && <tr><td className="official-center official-empty" colSpan={visible.length}>{emptyMessage}</td></tr>}
      {rows.map((row, rowIndex) => <tr key={row.id ?? `row-${rowIndex}`}>
        {visible.map((column) => <td key={column.key}
          className={column.align === 'center' ? 'official-center' : column.align === 'right' ? 'official-right' : ''}>
          {column.render ? column.render(row, rowIndex) : (hasValue(row[column.key]) ? row[column.key] : '—')}
        </td>)}
      </tr>)}
    </tbody>
  </table>;
}

export function DocumentNotes({ label, children, className = '' }) {
  if (!hasValue(children)) return null;
  return <div className={`official-notes ${className}`.trim()}>
    <span className="official-label">{label}</span>
    <p>{children}</p>
  </div>;
}

// Approval / authorisation block. Each entry renders a signature image when
// present, a ruled signature line, the signatory name and the signature date.
export function SignatureGrid({ signatures = [], className = '' }) {
  const entries = signatures.filter((entry) => entry && hasValue(entry.label));
  if (!entries.length) return null;
  return <section className={`official-signature-grid ${className}`.trim()} aria-label="Approval and authorisation">
    {entries.map((entry, index) => <div className="official-signature-block" key={`${entry.label}-${index}`}>
      <span className="official-signature-role">{entry.label}</span>
      <span className="official-signature-image">
        {hasValue(entry.signature) ? <img src={entry.signature} alt={`${entry.label} signature`} /> : null}
      </span>
      <span className="official-signature-rule" />
      <span className="official-signature-name">{hasValue(entry.name) ? entry.name : ' '}</span>
      <span className="official-signature-meta">{hasValue(entry.date) ? entry.date : ' '}</span>
    </div>)}
  </section>;
}

export function DocumentFooter({ reference = '', note = '' }) {
  return <footer className="official-footer">
    <div>
      <strong>Hope Haven</strong>
      <span>Procurement &amp; Stores — official document</span>
    </div>
    <div className="official-footer-meta">
      {hasValue(reference) && <span>Ref: {reference}</span>}
      {hasValue(note) && <span>{note}</span>}
      <span>Page 1</span>
    </div>
  </footer>;
}

export { hasValue };
