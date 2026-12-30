import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('suppliers carry the company they work for', () => {
  const suppliers = read('../src/pages/SuppliersPage.jsx');
  const api = read('../../backend/src/routes/api.js');
  const db = read('../../backend/src/config/db.js');
  assert.match(suppliers, /company: supplier\?\.company \|\| ''/);
  assert.match(suppliers, /Company<input maxLength=\{180\} value=\{form\.company\}/);
  assert.match(suppliers, /\['Supplier', 'Company', 'Contact', 'Email', 'Phone', 'Address'/);
  assert.match(api, /\(name, company, contact_name, email, phone, address, city, district, sector, cell\)/);
  assert.match(api, /SET name = \?, company = \?, email = \?/);
  assert.match(db, /column: 'company', ddl: 'ALTER TABLE suppliers ADD COLUMN company VARCHAR\(180\) NULL AFTER name'/);
});

test('the quotation form accepts a company name and sends it with the quotation', () => {
  const form = read('../src/components/portals/SupplierRfqPage.jsx');
  const supplier = read('../../backend/src/routes/supplier.js');
  const rfqs = read('../src/pages/RfqsPage.jsx');
  assert.match(form, /Company name\s*<input maxLength=\{180\} value=\{form\.company\}/);
  assert.match(form, /JSON\.stringify\(\{ supplierName: form\.supplierName\.trim\(\), company: form\.company\.trim\(\) \}\)/);

  assert.match(form, /company: quotation\?\.company \|\| response\.rfq\.supplier\?\.company \|\| ''/);
  assert.match(form, /company: form\.company\.trim\(\)/);
  assert.match(supplier, /\(rfq_id, supplier_id, company, amount, delivery_days, delivery_date, validity_days, notes, submitted_at\)/);
  assert.match(supplier, /company: rfq\.supplierCompany \|\| null/);
  assert.match(rfqs, /quote\.company/);
});

test('supplier and company inputs appear only for suppliers not yet in the system', () => {
  const form = read('../src/components/portals/SupplierRfqPage.jsx');
  assert.match(form, /const needsSupplierIdentity = shared && !supplierToken;/);

  const identityBranch = /\{!responded && needsSupplierIdentity \? <>([\s\S]*?)<\/> : <>/.exec(form)?.[1] || '';
  assert.match(identityBranch, /Supplier name/);
  assert.match(identityBranch, /placeholder="Enter your supplier name"/);
  assert.match(identityBranch, /Company name/);
  assert.match(identityBranch, /placeholder="Enter your company name"/);

  const registeredBranch = /\{!responded && needsSupplierIdentity \? <>[\s\S]*?<\/> : <>([\s\S]*?)<\/>\}/.exec(form)?.[1] || '';
  assert.doesNotMatch(registeredBranch, /<input/);
  assert.match(registeredBranch, /Supplier name: \{rfq\.supplier\?\.name \|\| form\.supplierName \|\| '—'\}/);
  assert.match(registeredBranch, /Company name: \{rfq\.supplier\?\.company \|\| form\.company \|\| '—'\}/);
});

test('a submitted quotation is locked with an already-submitted notice and no editable inputs', () => {
  const form = read('../src/components/portals/SupplierRfqPage.jsx');
  const supplier = read('../../backend/src/routes/supplier.js');
  assert.match(form, /!loading && responded && <div role="status"[^>]*>/);
  assert.match(form, /Already submitted/);
  assert.match(form, /read-only\. You cannot enter another supplier name, company name, price, or comment/);
  assert.match(form, /if \(selected\.alreadySubmitted\) \{\s*await load\(activeToken\);\s*return;\s*\}/);
  assert.match(form, /responded \? <strong>\{currency\(price\)\}<\/strong>/);
  assert.match(form, /\{responded \? <>[\s\S]*?Only one response is accepted for each form/);
  assert.match(supplier, /return res\.json\(\{ supplierToken, alreadySubmitted: Boolean\(submitted\) \}\)/);
});
