import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('the RFQ form reuses the signature saved on the account', () => {
  const rfqs = read('../src/pages/RfqsPage.jsx');
  const hook = read('../src/utils/savedSignature.js');
  const profile = read('../../backend/src/routes/profile.js');
  const db = read('../../backend/src/config/db.js');

  assert.match(rfqs, /const \[senderSignature, setSenderSignature\] = useSavedSignature\(\);/);
  assert.match(hook, /api\('\/profile\/signature'\)/);
  assert.match(hook, /api\('\/profile\/signature', \{ method: 'PUT', body: JSON\.stringify\(\{ signature: value \}\) \}\)/);
  assert.match(hook, /api\('\/profile\/signature', \{ method: 'DELETE' \}\)/);
  assert.match(profile, /router\.get\('\/signature'/);
  assert.match(profile, /router\.put\('\/signature'/);
  assert.match(profile, /router\.delete\('\/signature'/);
  assert.match(profile, /normalizeSignature\(req\.body\.signature, 'Your'\)/);
  assert.match(db, /column: 'signature', ddl: 'ALTER TABLE users ADD COLUMN signature MEDIUMTEXT NULL AFTER profile_photo'/);
});

test('an uploaded signature can be changed in place or removed', () => {
  const upload = read('../src/components/ui/SignatureUpload.jsx');
  assert.match(upload, /Change image/);
  assert.match(upload, /<Trash2 size=\{12\} \/>Remove/);
});
