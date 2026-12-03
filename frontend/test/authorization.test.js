import { test } from 'node:test';
import assert from 'node:assert/strict';
import { userCan } from '../src/utils/ability.js';

test('frontend CASL abilities respect own-user permission conditions', () => {
  const user = {
    id: 12,
    permissions: [
      { action: 'manage', subject: 'Users', ownUserOnly: false },
      { action: 'read', subject: 'User', ownUserOnly: true }
    ]
  };

  assert.equal(userCan(user, 'manage', 'Users'), true);
  assert.equal(userCan(user, 'read', 'User', { id: 12 }), true);
  assert.equal(userCan(user, 'read', 'User', { id: 13 }), false);
});
