import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('the Email Inbox can mark both emails and merged notifications as read', () => {
  const routes = read('../../backend/src/routes/google-email.js');
  const app = read('../src/App.jsx');
  assert.match(routes, /router\.patch\('\/email\/inbox\/messages\/:id\/read', allowRoles\(\.\.\.managers\)/);
  assert.match(routes, /if \(rawId\.startsWith\('notification:'\)\)/);
  assert.match(routes, /await markEmailRead\(pool, req\.user\.id, rawId\)/);
  const service = read('../../backend/src/services/google-email.js');
  assert.match(service, /\(\$\{READ_NOTIFICATION_SQL\}\) AS isRead/);
  assert.match(service, /\(\$\{UNREAD_EMAIL_SQL\.replaceAll\('e\.', 'g\.'\)\}\) AS unread/);
  const server = read('../../backend/src/server.js');
  assert.match(server, /Mailbox sync skipped: Gmail could not be reached/);

  assert.match(app, /api\(`\/email\/inbox\/messages\/\$\{encodeURIComponent\(id\)\}\/read`, \{ method: 'PATCH' \}\)/);
});
