import test from 'node:test';
import assert from 'node:assert/strict';
import {
  claimMeetingScreenShare, releaseMeetingScreenShare
} from '../src/lib/meeting-screen-sharing.js';
import { terminateMeetingRoom } from '../src/lib/meeting-signaling.js';

test('only one participant can claim screen sharing per meeting', () => {
  const shares = new Map();
  assert.deepEqual(claimMeetingScreenShare(shares, {
    meetingId: 7, userId: 11, sessionId: 'session-a', streamId: 'screen-a'
  }), { success: true });

  assert.deepEqual(claimMeetingScreenShare(shares, {
    meetingId: 7, userId: 12, sessionId: 'session-b', streamId: 'screen-b'
  }), { success: false, presenterUserId: 11 });
  assert.deepEqual(shares.get(7), {
    userId: 11, sessionId: 'session-a', streamId: 'screen-a'
  });
});

test('screen-share claims are isolated per meeting and releasable only by their owner', () => {
  const shares = new Map();
  claimMeetingScreenShare(shares, {
    meetingId: 7, userId: 11, sessionId: 'session-a', streamId: 'screen-a'
  });
  assert.deepEqual(claimMeetingScreenShare(shares, {
    meetingId: 8, userId: 12, sessionId: 'session-b', streamId: 'screen-b'
  }), { success: true });

  assert.equal(releaseMeetingScreenShare(shares, 7, 'session-b'), false);
  assert.equal(releaseMeetingScreenShare(shares, 7, 'session-a'), true);
  assert.equal(shares.has(7), false);
  assert.equal(shares.has(8), true);
});

test('deleting a meeting notifies active sockets and removes their meeting membership', async () => {
  const emitted = [];
  const leftRooms = [];
  const sockets = [{
    id: 'socket-a',
    data: { meetingId: 7, user: { id: 11 } },
    leave(room) { leftRooms.push(room); }
  }];
  const io = {
    in(room) {
      assert.equal(room, 'meeting:7');
      return { fetchSockets: async () => sockets };
    },
    to(room) {
      return { emit: (event, payload) => emitted.push({ room, event, payload }) };
    }
  };

  const result = await terminateMeetingRoom(io, 7, 'deleted');

  assert.deepEqual(result, { notifiedParticipants: 1, cleanupComplete: true });
  assert.deepEqual(emitted, [{
    room: 'meeting:7',
    event: 'meeting-ended',
    payload: { meetingId: 7, status: 'deleted' }
  }]);
  assert.deepEqual(leftRooms, ['meeting:7', 'meeting:7:user:11']);
  assert.equal(sockets[0].data.meetingId, undefined);
});
