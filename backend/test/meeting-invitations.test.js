import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMeetingInvitationEmail, meetingInvitationLink, meetingInvitationRoute
} from '../src/services/email.js';
import {
  createMeetingInvitationReference, createMeetingPortalNotification,
  canResendMeetingEmail, hashMeetingInvitationReference, isMeetingJoinable,
  isRetryableMeetingEmailStatus, meetingInvitationExpiry,
  refreshMeetingPortalNotificationLinks
} from '../src/services/meeting-invitations.js';
import { permissionsForApiRequest } from '../src/lib/route-permissions.js';

test('meeting invitation references are unique opaque locators stored as hashes', () => {
  const first = createMeetingInvitationReference();
  const second = createMeetingInvitationReference();

  assert.match(first, /^[a-f0-9]{64}$/);
  assert.notEqual(first, second);
  assert.match(hashMeetingInvitationReference(first), /^[a-f0-9]{64}$/);
  assert.notEqual(hashMeetingInvitationReference(first), first);
  assert.equal(hashMeetingInvitationReference(first), hashMeetingInvitationReference(first));
});

test('meeting invitation expiry extends beyond the expected duration and is never already expired', () => {
  const start = new Date(Date.now() + 30 * 60_000);
  const expiry = meetingInvitationExpiry(start, 60);

  assert.ok(expiry.getTime() > start.getTime() + 60 * 60_000);
  assert.ok(expiry.getTime() > Date.now());
});

test('expired scheduled meetings cannot be opened or joined but ongoing meetings remain joinable', () => {
  const now = Date.parse('2026-12-10T12:00:00.000Z');
  assert.equal(isMeetingJoinable({
    status: 'scheduled',
    scheduled_start: '2026-12-10T10:00:00.000Z',
    duration_minutes: 60
  }, now), false);
  assert.equal(isMeetingJoinable({
    status: 'scheduled',
    scheduled_start: '2026-12-10T12:00:00.000Z',
    duration_minutes: 60
  }, now), true);
  assert.equal(isMeetingJoinable({ status: 'ongoing' }, now), true);
  assert.equal(isMeetingJoinable({ status: 'cancelled' }, now), false);
  assert.equal(isMeetingJoinable({ status: 'ended' }, now), false);
});

test('meeting invitation email retries only failed or previously unrecorded deliveries', () => {
  assert.equal(isRetryableMeetingEmailStatus(undefined), true);
  assert.equal(isRetryableMeetingEmailStatus(null), true);
  assert.equal(isRetryableMeetingEmailStatus('failed'), true);
  for (const status of ['queued', 'sending', 'accepted']) {
    assert.equal(isRetryableMeetingEmailStatus(status), false);
  }
});

test('an accepted invitation can be resent once by explicit organizer action', () => {
  assert.equal(canResendMeetingEmail({ status: 'accepted', eventType: 'invitation' }), false);
  assert.equal(canResendMeetingEmail({
    status: 'accepted', eventType: 'invitation', forceResend: true
  }), true);
  assert.equal(canResendMeetingEmail({
    status: 'accepted', eventType: 'updated', forceResend: true
  }), true);
  assert.equal(canResendMeetingEmail({
    status: 'accepted', eventType: 'resent', forceResend: true
  }), false);
  assert.equal(canResendMeetingEmail({
    status: 'sending', eventType: 'invitation', forceResend: true
  }), false);
});

test('meeting invitation email includes event details and a recipient-bound link', () => {
  const envNames = ['APP_BASE_URL', 'CLIENT_ORIGIN', 'PUBLIC_BASE_URL_FILE'];
  const previous = Object.fromEntries(envNames.map((name) => [name, process.env[name]]));
  process.env.APP_BASE_URL = 'https://meetings.example.test';
  process.env.CLIENT_ORIGIN = 'https://meetings.example.test';
  delete process.env.PUBLIC_BASE_URL_FILE;
  try {
    const link = meetingInvitationLink(42, 'a'.repeat(64));
    const message = buildMeetingInvitationEmail({
      recipientName: 'Taylor',
      recipientEmail: 'taylor@example.test',
      title: 'Procurement review',
      agenda: '<review quotations>',
      organizerName: 'Casey',
      scheduledStart: new Date('2026-12-10T10:00:00.000Z'),
      durationMinutes: 45,
      procurementLabel: 'RFQ-2026-12',
      joinLink: link
    });

    assert.equal(message.to, 'taylor@example.test');
    assert.equal(message.subject, 'You Are Invited to an Internal Procurement Meeting');
    assert.match(message.text, /<review quotations>/);
    assert.match(message.text, /Casey/);
    assert.match(message.text, /10 December 2026/);
    assert.match(message.text, /45 minutes/);
    assert.match(message.text, /RFQ-2026-12/);
    assert.match(message.text, /Join Meeting:/);
    assert.ok(message.text.includes(link));
    assert.match(message.html, /&lt;review quotations&gt;/);
    assert.match(message.html, /Join Meeting/);
    assert.match(message.text, /requires signing in to the invited account/i);
  } finally {
    for (const name of envNames) {
      if (previous[name] === undefined) delete process.env[name];
      else process.env[name] = previous[name];
    }
  }
});

test('meeting invitation route stores the unique reference in the existing portal route', () => {
  const previous = {
    APP_BASE_URL: process.env.APP_BASE_URL,
    CLIENT_ORIGIN: process.env.CLIENT_ORIGIN,
    PUBLIC_BASE_URL_FILE: process.env.PUBLIC_BASE_URL_FILE
  };
  process.env.APP_BASE_URL = 'https://meetings.example.test';
  process.env.CLIENT_ORIGIN = 'https://meetings.example.test';
  delete process.env.PUBLIC_BASE_URL_FILE;
  const reference = 'a'.repeat(64);
  try {
    const route = meetingInvitationRoute(42, reference);
    const url = new URL(`https://pims.example.test/${route}`);

    assert.equal(url.hash, `#/admin/Internal%20Video%20%26%20Audio%20Conferencing?meeting=42&invite=${reference}`);
    assert.equal(meetingInvitationLink(42, reference), `https://meetings.example.test/${route}`);
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('portal meeting invitation is saved for the recipient with meeting details and a dedupe key', async () => {
  const statements = [];
  const connection = {
    async execute(sql, params) {
      statements.push({ sql, params });
      if (sql.includes('INSERT')) return [{ insertId: 7 }];
      return [[{
        id: 7, title: 'New Meeting Invitation', body: 'Invitation details',
        link: '#/admin/Internal%20Video%20%26%20Audio%20Conferencing?meeting=42',
        category: 'meeting', notification_type: 'information', module: 'Meetings',
        relatedRecordId: '42', actionUrl: '#/admin/Internal%20Video%20%26%20Audio%20Conferencing?meeting=42',
        recommendedAction: 'View the invitation or join the meeting.', requestId: null,
        isRead: false, readAt: null, createdAt: new Date()
      }]];
    }
  };

  const result = await createMeetingPortalNotification(connection, {
    meetingId: 42,
    participantId: 21,
    userId: 8,
    organizerName: 'Casey',
    title: 'PO Review',
    scheduledStart: new Date('2026-12-10T10:00:00.000Z'),
    procurementLabel: 'PO-2026-12',
    invitationReference: 'b'.repeat(64),
    revision: 1
  });

  assert.equal(result.id, 7);
  const [, , body, link] = statements[0].params;
  assert.equal(statements[0].params[0], 8);
  assert.equal(statements[0].params[1], 'New Meeting Invitation');
  assert.match(body, /PO Review/);
  assert.match(body, /Casey/);
  assert.match(body, /PO-2026-12/);
  assert.match(link, /invite=b{64}/);
  assert.equal(statements[0].params[10], 'meeting:42:participant:21:invitation:1');
});

test('refreshing an invitation updates links on the recipient existing meeting notifications', async () => {
  let statement;
  const connection = {
    async execute(sql, params) {
      statement = { sql, params };
      return [{ affectedRows: 2 }];
    }
  };
  const reference = 'c'.repeat(64);

  await refreshMeetingPortalNotificationLinks(connection, {
    meetingId: 42,
    userId: 8,
    invitationReference: reference
  });

  assert.match(statement.sql, /UPDATE notifications[\s\S]*WHERE user_id = \? AND category = 'meeting'/);
  assert.equal(statement.params[0], meetingInvitationRoute(42, reference));
  assert.equal(statement.params[1], statement.params[0]);
  assert.deepEqual(statement.params.slice(2), [8, '42']);
});

test('cancellation email omits the join link', () => {
  const message = buildMeetingInvitationEmail({
    recipientName: 'Taylor',
    recipientEmail: 'taylor@example.test',
    title: 'Procurement review',
    organizerName: 'Casey',
    durationMinutes: 45,
    joinLink: 'https://example.test/should-not-appear',
    eventType: 'cancelled'
  });

  assert.match(message.subject, /^Meeting cancelled:/);
  assert.doesNotMatch(message.text, /should-not-appear/);
  assert.match(message.text, /cancelled this meeting/i);
});

test('resent meeting email announces a fresh invitation', () => {
  const message = buildMeetingInvitationEmail({
    recipientName: 'Taylor',
    recipientEmail: 'taylor@example.test',
    title: 'Procurement review',
    organizerName: 'Casey',
    durationMinutes: 45,
    joinLink: 'https://example.test/meeting',
    eventType: 'resent'
  });

  assert.match(message.text, /resent your internal procurement meeting invitation/i);
  assert.match(message.text, /https:\/\/example\.test\/meeting/);
});

test('meeting invite responses require read access while organizer changes require manage access', () => {
  assert.deepEqual(permissionsForApiRequest('POST', '/meetings/42/respond'), [
    { action: 'read', subject: 'Meeting', scope: 'all' }
  ]);
  assert.deepEqual(permissionsForApiRequest('POST', '/meetings/42/join'), [
    { action: 'read', subject: 'Meeting', scope: 'all' }
  ]);
  assert.deepEqual(permissionsForApiRequest('POST', '/meetings/42/cancel'), [
    { action: 'manage', subject: 'Meeting', scope: 'all' }
  ]);
  assert.deepEqual(permissionsForApiRequest('POST', '/meetings/42/invitations/7/resend'), [
    { action: 'manage', subject: 'Meeting', scope: 'all' }
  ]);
});
