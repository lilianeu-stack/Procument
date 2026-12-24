import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dismissAllNotifications } from '../src/services/notification-service.js';

test('delete all removes personal notices and dismisses broadcasts for this user only', async () => {
  const calls = [];
  const connection = {
    async execute(sql, params) {
      calls.push({ sql, params });
      return [{ affectedRows: 1 }, []];
    }
  };

  await dismissAllNotifications(connection, 27);

  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /INSERT INTO notification_read_receipts/);
  assert.match(calls[0].sql, /n\.user_id IS NULL/);
  assert.match(calls[0].sql, /ON DUPLICATE KEY UPDATE dismissed_at/);
  assert.deepEqual(calls[0].params, [27]);
  assert.match(calls[1].sql, /DELETE FROM notifications WHERE user_id = \?/);
  assert.deepEqual(calls[1].params, [27]);
});
