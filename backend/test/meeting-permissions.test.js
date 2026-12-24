import assert from 'node:assert/strict';
import test from 'node:test';
import { canDeleteMeeting, isMeetingAdministrator } from '../src/lib/meeting-permissions.js';

test('only the organizer or an administrator can delete a meeting', () => {
  const meeting = { organizer_id: 12 };

  assert.equal(canDeleteMeeting({ id: 12, role: 'procurement' }, meeting), true);
  assert.equal(canDeleteMeeting({ id: 13, role: 'procurement' }, meeting), false);
  assert.equal(canDeleteMeeting({ id: 13, roles: ['admin'] }, meeting), true);
  assert.equal(isMeetingAdministrator({ id: 13, role: 'admin' }), true);
});
