import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('the committee review modal loads its preview once per set of RFQs, not on every parent render', () => {
  const modal = read('../src/pages/CommitteeReviewModal.jsx');
  const page = read('../src/pages/RfqsPage.jsx');
  assert.match(modal, /const rfqKey = rfqIds\.map\(Number\)\.join\(','\);/);
  assert.match(modal, /previewRef\.current\(ids\)/);
  assert.match(modal, /\}, \[rfqKey\]\);/);
  assert.doesNotMatch(modal, /\}, \[onPreview, rfqIds\]\);/);
  assert.match(page, /const reviewRfqIds = useMemo\(\(\) => selectedRfqIds\.map\(Number\), \[selectedRfqIds\]\);/);
  assert.match(page, /rfqIds=\{reviewRfqIds\}/);
});
