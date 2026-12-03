import { test } from 'node:test';
import assert from 'node:assert/strict';
import { abilityForPermissions, hasPermission, loadAuthorization } from '../src/lib/authorization.js';

test('authorization unions permissions across all assigned roles', async () => {
  const database = {
    execute: async () => [[
      { role: 'admin', actionSlug: 'manage_settings', action: 'manage', subject: 'Settings', ownUserOnly: 0 },
      { role: 'requestor', actionSlug: 'read_profile', action: 'read', subject: 'User', ownUserOnly: 1 }
    ]]
  };
  const authorization = await loadAuthorization(database, 7);
  const ability = abilityForPermissions(authorization.permissions, 7);

  assert.deepEqual(authorization.roles, ['admin', 'requestor']);
  assert.equal(ability.can('manage', 'Settings'), true);
  assert.equal(hasPermission(ability, 'read', 'User', { id: 7 }), true);
  assert.equal(hasPermission(ability, 'read', 'User', { id: 8 }), false);
});
