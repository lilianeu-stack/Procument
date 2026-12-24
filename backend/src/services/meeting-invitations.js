import { createHash, randomBytes } from 'node:crypto';
import pool from '../config/db.js';
import { createNotification } from '../lib/events.js';
import { log } from '../lib/logger.js';
import { sanitizeEmailError } from '../utils/email-config.js';
import {
  buildMeetingInvitationEmail, meetingInvitationLink, meetingInvitationRoute, sendEmail
} from './email.js';

export function createMeetingInvitationReference() {
  return randomBytes(32).toString('hex');
}

export function hashMeetingInvitationReference(reference) {
  return createHash('sha256').update(String(reference)).digest('hex');
}

export function meetingInvitationExpiry(scheduledStart, durationMinutes) {
  const now = Date.now();
  const start = scheduledStart ? new Date(scheduledStart).getTime() : now;
  const end = Number.isFinite(start) ? start + (Number(durationMinutes) + 24 * 60) * 60_000 : now;
  return new Date(Math.max(end, now + 60 * 60_000));
}

export function isMeetingJoinable(meeting, now = Date.now()) {
  if (!meeting || ['ended', 'cancelled'].includes(meeting.status)) return false;
  if (meeting.status === 'ongoing') return true;
  if (meeting.status !== 'scheduled' || !meeting.scheduled_start) return meeting.status === 'scheduled';
  const start = new Date(meeting.scheduled_start).getTime();
  const duration = Number(meeting.duration_minutes);
  return Number.isFinite(start) && Number.isFinite(duration) && duration > 0
    && now <= start + duration * 60_000;
}

export function isRetryableMeetingEmailStatus(status) {
  return status === undefined || status === null || status === 'failed';
}

export function canResendMeetingEmail({ status, eventType, forceResend = false }) {
  return isRetryableMeetingEmailStatus(status)
    || (forceResend && status === 'accepted' && eventType !== 'resent');
}

function meetingDateTimeLabel(value) {
  if (!value) return 'Immediate meeting';
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return 'Time to be confirmed';
  return new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'full', timeStyle: 'short', timeZone: 'UTC'
  }).format(date);
}

export async function createMeetingPortalNotification(connection, {
  meetingId, participantId, userId, organizerName, title, scheduledStart,
  procurementLabel = '', invitationReference = '', eventType = 'invitation',
  revision = 1
}) {
  const cancelled = eventType === 'cancelled';
  const updated = eventType === 'updated';
  const notificationTitle = cancelled
    ? 'Meeting Cancelled'
    : updated ? 'Meeting Invitation Updated' : 'New Meeting Invitation';
  const summary = cancelled
    ? `${organizerName} cancelled the meeting.`
    : updated
      ? `${organizerName} updated the meeting details.`
      : 'You have been invited to attend a meeting.';
  const body = [
    summary,
    `Meeting: ${title}`,
    `Organizer: ${organizerName}`,
    `Date and time (UTC): ${meetingDateTimeLabel(scheduledStart)}`,
    procurementLabel ? `Related reference: ${procurementLabel}` : ''
  ].filter(Boolean).join('\n');
  const link = meetingInvitationRoute(
    meetingId,
    cancelled ? '' : invitationReference
  );

  return createNotification(
    connection,
    userId,
    notificationTitle,
    body,
    link,
    'meeting',
    {
      module: 'Meetings',
      relatedRecordId: String(meetingId),
      type: 'information',
      recommendedAction: cancelled ? 'Review the meeting history.' : 'View the invitation or join the meeting.',
      dedupeKey: `meeting:${meetingId}:participant:${participantId}:${eventType}:${revision}`
    }
  );
}

export async function refreshMeetingPortalNotificationLinks(connection, {
  meetingId, userId, invitationReference
}) {
  const link = meetingInvitationRoute(meetingId, invitationReference);
  await connection.execute(
    `UPDATE notifications
        SET link = ?, action_url = ?
      WHERE user_id = ? AND category = 'meeting' AND module = 'Meetings'
        AND related_record_id = ?`,
    [link, link, userId, String(meetingId)]
  );
}

export async function queueMeetingEmail(connection, {
  meetingId, participantId, eventType, revision, recipientEmail
}) {
  await connection.execute(
    `INSERT INTO meeting_email_deliveries
       (meeting_id, participant_id, event_type, revision, recipient_email, status)
     VALUES (?, ?, ?, ?, ?, 'queued')`,
    [meetingId, participantId, eventType, revision, recipientEmail]
  );
}

export async function dispatchMeetingEmail({
  meeting, participant, eventType, revision, invitationReference = ''
}) {
  const [claim] = await pool.execute(
    `UPDATE meeting_email_deliveries
        SET status = 'sending', attempts = attempts + 1, error_code = NULL, error_message = NULL
      WHERE meeting_id = ? AND participant_id = ? AND event_type = ? AND revision = ?
        AND status IN ('queued', 'failed')`,
    [meeting.id, participant.id, eventType, revision]
  );
  if (!claim.affectedRows) {
    const [[existing]] = await pool.execute(
      `SELECT status FROM meeting_email_deliveries
        WHERE meeting_id = ? AND participant_id = ? AND event_type = ? AND revision = ?
        LIMIT 1`,
      [meeting.id, participant.id, eventType, revision]
    );
    if (existing?.status === 'accepted') return { participantId: participant.id, status: 'accepted', skipped: true };
    if (existing?.status === 'sending') return { participantId: participant.id, status: 'sending', skipped: true };
    throw new Error('The meeting email delivery record could not be claimed.');
  }

  let result;
  try {
    const joinLink = eventType === 'cancelled'
      ? null : meetingInvitationLink(meeting.id, invitationReference);
    result = await sendEmail(buildMeetingInvitationEmail({
      recipientName: participant.name,
      recipientEmail: participant.email,
      title: meeting.title,
      agenda: meeting.description || '',
      organizerName: meeting.organizerName,
      scheduledStart: meeting.scheduledStart,
      durationMinutes: meeting.durationMinutes,
      procurementLabel: meeting.procurementLabel || '',
      joinLink,
      eventType
    }));
  } catch (error) {
    const sanitized = sanitizeEmailError(error);
    log('ERROR', `Meeting invitation email failed (${sanitized.code}): ${sanitized.message}`);
    result = { ok: false, error: sanitized };
  }

  const status = result?.ok ? 'accepted' : 'failed';
  const error = result?.error || null;
  await pool.execute(
    `UPDATE meeting_email_deliveries
        SET status = ?, provider_message_id = ?, error_code = ?, error_message = ?,
            sent_at = IF(? = 'accepted', UTC_TIMESTAMP(), sent_at)
      WHERE meeting_id = ? AND participant_id = ? AND event_type = ? AND revision = ?`,
    [
      status,
      result?.providerMessageId || null,
      error?.code || null,
      error?.message || null,
      status,
      meeting.id,
      participant.id,
      eventType,
      revision
    ]
  );
  return {
    participantId: participant.id,
    status,
    ...(error ? { error: error.message } : {})
  };
}
