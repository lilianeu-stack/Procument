import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8');

test('the Email Inbox can mark both emails and merged notifications as read', () => {
  const routes = read('../../backend/src/routes/google-email.js');
  const app = read('../src/App.jsx');
  assert.match(routes, /router\.patch\('\/email\/inbox\/messages\/:id\/read', allowRoles\(\.\.\.managers\)/);
  assert.match(routes, /if \(rawId\.startsWith\('notification:'\)\)/);
  assert.match(routes, /UPDATE google_email_messages SET unread = FALSE WHERE gmail_message_id = \?/);
  assert.match(app, /api\(`\/email\/inbox\/messages\/\$\{encodeURIComponent\(id\)\}\/read`, \{ method: 'PATCH' \}\)/);
});
