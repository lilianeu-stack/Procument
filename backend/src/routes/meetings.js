import { randomBytes } from 'node:crypto';
import { Router } from 'express';
import pool from '../config/db.js';
import { apiError } from '../middleware/auth.js';
import { writeAudit } from '../lib/events.js';
import { canDeleteMeeting, isMeetingAdministrator } from '../lib/meeting-permissions.js';
import { terminateMeetingRoom } from '../lib/meeting-signaling.js';
import {
  createMeetingInvitationReference, createMeetingPortalNotification,
  dispatchMeetingEmail, hashMeetingInvitationReference,
  canResendMeetingEmail, isMeetingJoinable, meetingInvitationExpiry, queueMeetingEmail,
  refreshMeetingPortalNotificationLinks
} from '../services/meeting-invitations.js';

const router = Router();
const MEETING_ROLES = ['admin', 'procurement', 'committee', 'approver', 'finance', 'supervisor', 'storekeeper', 'petty_cash'];
const MEETING_ORGANIZER_ROLES = ['admin', 'procurement'];

function allowMeetingRoles(...roles) {
  return (req, res, next) => {
    const assignedRoles = Array.isArray(req.user?.roles) && req.user.roles.length
      ? req.user.roles : [req.user?.role];
    if (!roles.some((role) => assignedRoles.includes(role))) {
      return next(apiError(403, 'You do not have permission to perform this action.', 'FORBIDDEN'));
    }
    return next();
  };
}

function normalizeDate(value) {
  const text = String(value || '').trim();
  if (!text) return null;
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) throw apiError(400, 'Enter a valid meeting date and time.');
  return date;
}

function dateKey(value) {
  if (!value) return '';
  const text = value instanceof Date ? value.toISOString() : String(value).trim();
  const normalized = text.includes('T') ? text : `${text.replace(' ', 'T')}Z`;
  const date = new Date(normalized);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

function participantDeliveryStatus(results) {
  return results.filter((result) => result.status === 'failed');
}

function rememberNotification(events, userId, notification) {
  if (notification?.id && !notification.duplicate) {
    events.push({ userId: Number(userId), notificationId: Number(notification.id) });
  }
}

function emitNotificationUpdates(req, events) {
  const io = req.app.get('io');
  if (!io) return;
  for (const event of events) {
    io.to(`user:${event.userId}`).emit('notifications-updated', {
      notificationId: event.notificationId
    });
  }
}

async function meetingForUser(id, user, connection = pool) {
  const [rows] = await connection.execute(
    `SELECT m.id, m.title, m.description, m.scheduled_start, m.duration_minutes,
            m.organizer_id, m.procurement_type, m.procurement_id, m.procurement_label,
            m.invitation_revision, m.status, m.started_at, m.ended_at,
            u.name AS organizerName, p.id AS participantId,
            p.invitation_status AS myInvitationStatus, p.joined_at AS myJoinedAt,
            p.left_at AS myLeftAt
       FROM meetings m
       JOIN users u ON u.id = m.organizer_id
       JOIN meeting_participants p ON p.meeting_id = m.id AND p.user_id = ? AND p.invitation_status != 'removed'
       WHERE m.id = ? LIMIT 1`,
    [user.id, id]
  );
  if (!rows[0]) throw apiError(404, 'Meeting not found or you are not an authorized participant.');
  return rows[0];
}

async function meetingDetail(id, user) {
  const meeting = await meetingForUser(id, user);
  const isOrganizer = Number(meeting.organizer_id) === Number(user.id);
  const participantFilter = isOrganizer ? '' : "AND p.invitation_status != 'removed'";
  const [participants] = await pool.execute(
    `SELECT p.id, p.user_id AS userId, p.invitation_status AS invitationStatus,
            CASE WHEN p.invitation_status = 'removed' THEN 'Revoked'
                 WHEN p.left_at IS NOT NULL THEN 'Left'
                 WHEN p.joined_at IS NOT NULL THEN 'Joined'
                 WHEN p.invitation_status = 'accepted' THEN 'Accepted'
                 WHEN p.invitation_status = 'declined' THEN 'Declined'
                 ELSE 'Pending' END AS status,
            p.joined_at AS joinedAt, p.left_at AS leftAt, u.name, u.email, u.profile_photo AS photo
       FROM meeting_participants p JOIN users u ON u.id = p.user_id
       WHERE p.meeting_id = ? ${participantFilter}
       ORDER BY p.created_at, u.name`,
    [id]
  );
  if (isOrganizer) {
    const [deliveries] = await pool.execute(
      `SELECT participant_id AS participantId, event_type AS eventType, revision,
              status AS emailStatus, error_message AS emailError
         FROM meeting_email_deliveries
        WHERE meeting_id = ? AND event_type IN ('invitation','updated','resent')
        ORDER BY revision DESC, id DESC`,
      [id]
    );
    const latest = new Map();
    for (const delivery of deliveries) {
      if (!latest.has(Number(delivery.participantId))) latest.set(Number(delivery.participantId), delivery);
    }
    for (const participant of participants) {
      const delivery = latest.get(Number(participant.id));
      participant.emailStatus = delivery?.emailStatus || null;
      participant.emailEventType = delivery?.eventType || null;
      participant.emailError = delivery?.emailError || null;
    }
    const [portalNotifications] = await pool.execute(
      `SELECT user_id AS userId, is_read AS isRead, created_at AS notificationAt
         FROM notifications
        WHERE related_record_id = ? AND category = 'meeting' AND module = 'Meetings'
        ORDER BY created_at DESC, id DESC`,
      [String(id)]
    );
    const latestNotification = new Map();
    for (const notification of portalNotifications) {
      if (!latestNotification.has(Number(notification.userId))) {
        latestNotification.set(Number(notification.userId), notification);
      }
    }
    for (const participant of participants) {
      const notification = latestNotification.get(Number(participant.userId));
      participant.portalNotificationStatus = notification
        ? (notification.isRead ? 'Read' : 'Unread')
        : 'Not available';
      participant.portalNotificationAt = notification?.notificationAt || null;
    }
  }
  const [chat] = await pool.execute(
    `SELECT c.id, c.sender_id AS senderId, c.body, c.procurement_reference AS procurementReference,
            c.created_at AS createdAt, u.name AS senderName
       FROM meeting_chat c JOIN users u ON u.id = c.sender_id
       WHERE c.meeting_id = ? ORDER BY c.created_at ASC LIMIT 500`,
    [id]
  );
  return { meeting, participants, chat };
}

router.get('/users', allowMeetingRoles(...MEETING_ORGANIZER_ROLES), async (req, res, next) => {
  try {
    const search = String(req.query.search || '').trim().slice(0, 120);
    const term = `%${search}%`;
    const [users] = await pool.execute(
      `SELECT u.id, u.name, u.email, d.name AS department,
              GROUP_CONCAT(DISTINCT r.slug ORDER BY r.slug SEPARATOR ',') AS roles
         FROM users u
         LEFT JOIN departments d ON d.id = u.department_id
         JOIN user_roles ur ON ur.user_id = u.id
         JOIN roles r ON r.id = ur.role_id
        WHERE u.active = TRUE AND u.id != ?
          AND u.email IS NOT NULL AND TRIM(u.email) != ''
          AND r.slug IN ('admin','procurement','committee','approver','finance','supervisor','storekeeper','petty_cash')
          AND (? = '' OR u.name LIKE ? OR u.email LIKE ?)
        GROUP BY u.id, u.name, u.email, d.name
        ORDER BY u.name LIMIT 50`,
      [req.user.id, search, term, term]
    );
    return res.json({
      users: users.map((candidate) => ({
        ...candidate,
        roles: String(candidate.roles || '').split(',').filter(Boolean),
        role: String(candidate.roles || '').split(',')[0] || ''
      }))
    });
  } catch (error) { return next(error); }
});

router.get('/config', allowMeetingRoles(...MEETING_ROLES), async (_req, res) => {
  return res.json({
    stunUrls: String(process.env.STUN_URLS || 'stun:stun.l.google.com:19302').split(',').map((value) => value.trim()).filter(Boolean),
    turnUrls: String(process.env.TURN_URLS || '').split(',').map((value) => value.trim()).filter(Boolean),
    turnUsername: process.env.TURN_USERNAME || '',
    turnCredential: process.env.TURN_PASSWORD || ''
  });
});

router.get('/', allowMeetingRoles(...MEETING_ROLES), async (req, res, next) => {
  try {
    const adminAccess = isMeetingAdministrator(req.user);
    const [meetings] = await pool.execute(
      `SELECT m.id, m.title, m.description, m.scheduled_start AS scheduledStart,
              m.duration_minutes AS durationMinutes, m.organizer_id AS organizerId,
              m.procurement_type AS procurementType, m.procurement_id AS procurementId,
              m.procurement_label AS procurementLabel, m.status, m.started_at AS startedAt,
              m.ended_at AS endedAt, m.created_at AS createdAt, u.name AS organizerName,
              mp.invitation_status AS myInvitationStatus,
              CASE WHEN mp.user_id IS NULL THEN 'Administrator access'
                   WHEN mp.left_at IS NOT NULL THEN 'Left'
                   WHEN mp.joined_at IS NOT NULL THEN 'Joined'
                   WHEN mp.invitation_status = 'accepted' THEN 'Accepted'
                   WHEN mp.invitation_status = 'declined' THEN 'Declined'
                   ELSE 'Pending' END AS myStatus,
              (SELECT COUNT(*) FROM meeting_participants mp2
                 WHERE mp2.meeting_id = m.id AND mp2.invitation_status != 'removed') AS participantCount
         FROM meetings m
         JOIN users u ON u.id = m.organizer_id
          LEFT JOIN meeting_participants mp ON mp.meeting_id = m.id AND mp.user_id = ? AND mp.invitation_status != 'removed'
         WHERE ${adminAccess ? '1 = 1' : 'mp.user_id IS NOT NULL'}
         ORDER BY CASE m.status WHEN 'ongoing' THEN 0 WHEN 'scheduled' THEN 1 ELSE 2 END,
                  COALESCE(m.scheduled_start, m.started_at, m.created_at) DESC`,
      [req.user.id]
    );
    return res.json({ meetings });
  } catch (error) { return next(error); }
});

router.delete('/:id', allowMeetingRoles(...MEETING_ORGANIZER_ROLES), async (req, res, next) => {
  const connection = await pool.getConnection();
  let released = false;
  const notificationUserIds = [];
  try {
    await connection.beginTransaction();
    const [rows] = await connection.execute(
      `SELECT id, title, status, organizer_id, procurement_type, procurement_id, procurement_label
         FROM meetings WHERE id = ? FOR UPDATE`,
      [req.params.id]
    );
    const meeting = rows[0];
    if (!meeting) throw apiError(404, 'Meeting not found.');
    if (!canDeleteMeeting(req.user, meeting)) {
      throw apiError(403, 'Only the meeting organizer or an administrator can delete this meeting.');
    }

    await connection.execute(
      `UPDATE meeting_invitation_references r
         JOIN meeting_participants p ON p.id = r.participant_id
          SET r.revoked_at = UTC_TIMESTAMP()
        WHERE p.meeting_id = ? AND r.revoked_at IS NULL`,
      [meeting.id]
    );
    await writeAudit(
      connection,
      req.user.id,
      'deleted',
      'meeting',
      meeting.id,
      {
        title: meeting.title,
        procurementType: meeting.procurement_type,
        procurementId: meeting.procurement_id,
        procurementLabel: meeting.procurement_label
      },
      { previousStatus: meeting.status, newStatus: 'deleted' }
    );
    const [notificationRows] = await connection.execute(
      `SELECT DISTINCT user_id
         FROM notifications
        WHERE related_record_id = ? AND category = 'meeting' AND module = 'Meetings'
          AND user_id IS NOT NULL`,
      [String(meeting.id)]
    );
    notificationUserIds.push(...notificationRows.map((row) => Number(row.user_id)));
    await connection.execute(
      `DELETE FROM notifications
        WHERE related_record_id = ? AND category = 'meeting' AND module = 'Meetings'`,
      [String(meeting.id)]
    );
    const [result] = await connection.execute('DELETE FROM meetings WHERE id = ?', [meeting.id]);
    if (!result.affectedRows) throw apiError(404, 'Meeting not found.');
    await connection.commit();
    connection.release();
    released = true;

    const roomCleanup = await terminateMeetingRoom(req.app.get('io'), meeting.id, 'deleted');
    const io = req.app.get('io');
    for (const userId of notificationUserIds) {
      io?.to(`user:${userId}`).emit('notifications-updated', { meetingId: meeting.id });
    }
    return res.json({
      success: true,
      message: 'Meeting deleted successfully.',
      roomCleanup
    });
  } catch (error) {
    if (!released) await connection.rollback();
    return next(error);
  } finally {
    if (!released) connection.release();
  }
});

router.post('/', allowMeetingRoles(...MEETING_ORGANIZER_ROLES), async (req, res, next) => {
  const connection = await pool.getConnection();
  let released = false;
  const notificationEvents = [];
  try {
    const body = req.body || {};
    const title = String(body.title || '').trim();
    if (!title || title.length > 180) throw apiError(400, 'Meeting title is required and must be 180 characters or fewer.');
    const description = String(body.description || '').trim().slice(0, 5000) || null;
    const scheduledStart = normalizeDate(body.scheduledStart);
    const duration = Number(body.durationMinutes);
    if (!Number.isInteger(duration) || duration < 5 || duration > 480) throw apiError(400, 'Meeting duration must be between 5 and 480 minutes.');
    if (body.participantIds !== undefined && !Array.isArray(body.participantIds)) throw apiError(400, 'Choose meeting participants from the registered user list.');
    const submittedIds = Array.isArray(body.participantIds) ? body.participantIds.map(Number) : [];
    if (submittedIds.some((id) => !Number.isInteger(id) || id <= 0)) throw apiError(400, 'Select only registered system users as meeting participants.');
    const participantIds = [...new Set(submittedIds)].filter((id) => id !== Number(req.user.id));
    if (participantIds.length > 50) throw apiError(400, 'A meeting may have no more than 50 invited participants.');
    let eligibleParticipants = [];
    if (participantIds.length) {
      const [eligible] = await connection.execute(
        `SELECT u.id, u.name, u.email
           FROM users u
          WHERE u.active = TRUE AND u.email IS NOT NULL AND TRIM(u.email) != ''
            AND u.id IN (${participantIds.map(() => '?').join(',')})
            AND EXISTS (
              SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
               WHERE ur.user_id = u.id
                 AND r.slug IN ('admin','procurement','committee','approver','finance','supervisor','storekeeper','petty_cash')
            )`,
        participantIds
      );
      if (eligible.length !== participantIds.length) {
        throw apiError(400, 'One or more selected participants are inactive or are not authorized meeting members.');
      }
      eligibleParticipants = eligible;
    }
    await connection.beginTransaction();
    const accessToken = randomBytes(32).toString('hex');
    const procurementType = String(body.procurementType || '').trim().slice(0, 40) || null;
    const procurementId = Number.isInteger(Number(body.procurementId)) && Number(body.procurementId) > 0 ? Number(body.procurementId) : null;
    const procurementLabel = String(body.procurementLabel || '').trim().slice(0, 190) || null;
    const [result] = await connection.execute(
      `INSERT INTO meetings
         (title, description, scheduled_start, duration_minutes, organizer_id, procurement_type, procurement_id, procurement_label, access_token)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        title, description, scheduledStart ? scheduledStart : null, duration, req.user.id,
        procurementType, procurementId, procurementLabel,
        accessToken
      ]
    );
    const meetingId = result.insertId;
    await connection.execute(
      `INSERT INTO meeting_participants (meeting_id, user_id, invitation_status)
       VALUES (?, ?, 'accepted')`,
      [meetingId, req.user.id]
    );
    const emailParticipants = [];
    const expiry = meetingInvitationExpiry(scheduledStart, duration);
    for (const participant of eligibleParticipants) {
      const [participantResult] = await connection.execute(
        `INSERT INTO meeting_participants (meeting_id, user_id, invitation_status)
         VALUES (?, ?, 'invited')`,
        [meetingId, participant.id]
      );
      const reference = createMeetingInvitationReference();
      await connection.execute(
        `INSERT INTO meeting_invitation_references (participant_id, reference_hash, expires_at)
         VALUES (?, ?, ?)`,
        [participantResult.insertId, hashMeetingInvitationReference(reference), expiry]
      );
      await queueMeetingEmail(connection, {
        meetingId, participantId: participantResult.insertId,
        eventType: 'invitation', revision: 1, recipientEmail: participant.email
      });
      const notification = await createMeetingPortalNotification(connection, {
        meetingId,
        participantId: participantResult.insertId,
        userId: participant.id,
        organizerName: req.user.name,
        title,
        scheduledStart,
        procurementLabel,
        invitationReference: reference,
        revision: 1
      });
      rememberNotification(notificationEvents, participant.id, notification);
      emailParticipants.push({
        id: participantResult.insertId,
        name: participant.name,
        email: participant.email,
        reference
      });
    }
    await writeAudit(connection, req.user.id, 'created', 'meeting', meetingId, { title, participantCount: participantIds.length + 1 });
    await connection.commit();
    connection.release();
    released = true;
    emitNotificationUpdates(req, notificationEvents);
    const meeting = {
      id: meetingId, title, description, scheduledStart, durationMinutes: duration,
      organizerName: req.user.name, procurementLabel, status: 'scheduled'
    };
    const deliveryResults = await Promise.all(emailParticipants.map((participant) =>
      dispatchMeetingEmail({
        meeting, participant, eventType: 'invitation', revision: 1,
        invitationReference: participant.reference
      })
    ));
    const failedInvitations = deliveryResults.filter((delivery) => delivery.status === 'failed');
    return res.status(201).json({
      success: true, meeting: { id: meetingId, title },
      deliveryResults,
      message: failedInvitations.length
        ? `Meeting created, but invitation email failed for ${failedInvitations.length} participant(s).`
        : emailParticipants.length
          ? 'Meeting created; invitation emails were accepted by the configured email provider.'
          : 'Meeting created successfully.'
    });
  } catch (error) {
    if (!released) await connection.rollback();
    return next(error);
  } finally { if (!released) connection.release(); }
});

router.get('/:id', allowMeetingRoles(...MEETING_ROLES), async (req, res, next) => {
  try { return res.json(await meetingDetail(req.params.id, req.user)); }
  catch (error) { return next(error); }
});

router.put('/:id', allowMeetingRoles(...MEETING_ORGANIZER_ROLES), async (req, res, next) => {
  const connection = await pool.getConnection();
  let released = false;
  const notificationEvents = [];
  try {
    const meeting = await meetingForUser(req.params.id, req.user, connection);
    if (meeting.organizer_id !== req.user.id) throw apiError(403, 'Only the meeting organizer can update this meeting.');
    if (meeting.status !== 'scheduled') throw apiError(409, 'Only scheduled meetings can be updated.');
    const body = req.body || {};
    const title = body.title === undefined ? meeting.title : String(body.title || '').trim();
    if (!title || title.length > 180) throw apiError(400, 'Meeting title is required and must be 180 characters or fewer.');
    const description = body.description === undefined
      ? meeting.description
      : String(body.description || '').trim().slice(0, 5000) || null;
    const scheduledStart = body.scheduledStart === undefined
      ? meeting.scheduled_start
      : normalizeDate(body.scheduledStart);
    const duration = body.durationMinutes === undefined ? Number(meeting.duration_minutes) : Number(body.durationMinutes);
    if (!Number.isInteger(duration) || duration < 5 || duration > 480) throw apiError(400, 'Meeting duration must be between 5 and 480 minutes.');
    const procurementType = body.procurementType === undefined
      ? meeting.procurement_type
      : String(body.procurementType || '').trim().slice(0, 40) || null;
    const procurementId = body.procurementId === undefined
      ? meeting.procurement_id
      : Number.isInteger(Number(body.procurementId)) && Number(body.procurementId) > 0
        ? Number(body.procurementId) : null;
    const procurementLabel = body.procurementLabel === undefined
      ? meeting.procurement_label
      : String(body.procurementLabel || '').trim().slice(0, 190) || null;
    const changed = title !== meeting.title
      || description !== meeting.description
      || dateKey(scheduledStart) !== dateKey(meeting.scheduled_start)
      || duration !== Number(meeting.duration_minutes)
      || procurementType !== meeting.procurement_type
      || Number(procurementId || 0) !== Number(meeting.procurement_id || 0)
      || procurementLabel !== meeting.procurement_label;
    if (!changed) {
      return res.json({ success: true, changed: false, deliveryResults: [], message: 'No meeting details changed; no duplicate invitations were sent.' });
    }

    await connection.beginTransaction();
    const revision = Number(meeting.invitation_revision || 1) + 1;
    await connection.execute(
      `UPDATE meetings
          SET title = ?, description = ?, scheduled_start = ?, duration_minutes = ?,
              procurement_type = ?, procurement_id = ?, procurement_label = ?,
              invitation_revision = ?
        WHERE id = ?`,
      [title, description, scheduledStart, duration, procurementType, procurementId, procurementLabel, revision, meeting.id]
    );
    const [participants] = await connection.execute(
      `SELECT p.id, p.user_id AS userId, u.name, u.email
         FROM meeting_participants p JOIN users u ON u.id = p.user_id
        WHERE p.meeting_id = ? AND p.invitation_status != 'removed'
          AND p.user_id != ? AND u.email IS NOT NULL`,
      [meeting.id, meeting.organizer_id]
    );
    const expiry = meetingInvitationExpiry(scheduledStart, duration);
    for (const participant of participants) {
      const reference = createMeetingInvitationReference();
      await connection.execute(
        `INSERT INTO meeting_invitation_references (participant_id, reference_hash, expires_at, revoked_at)
         VALUES (?, ?, ?, NULL)
         ON DUPLICATE KEY UPDATE reference_hash = VALUES(reference_hash),
           expires_at = VALUES(expires_at), revoked_at = NULL`,
        [participant.id, hashMeetingInvitationReference(reference), expiry]
      );
      await queueMeetingEmail(connection, {
        meetingId: meeting.id, participantId: participant.id,
        eventType: 'updated', revision, recipientEmail: participant.email
      });
      const notification = await createMeetingPortalNotification(connection, {
        meetingId: meeting.id,
        participantId: participant.id,
        userId: participant.userId,
        organizerName: req.user.name,
        title,
        scheduledStart,
        procurementLabel,
        invitationReference: reference,
        eventType: 'updated',
        revision
      });
      await refreshMeetingPortalNotificationLinks(connection, {
        meetingId: meeting.id,
        userId: participant.userId,
        invitationReference: reference
      });
      rememberNotification(notificationEvents, participant.userId, notification);
      participant.reference = reference;
    }
    await writeAudit(connection, req.user.id, 'updated', 'meeting', meeting.id, { revision });
    await connection.commit();
    connection.release();
    released = true;
    emitNotificationUpdates(req, notificationEvents);
    const updatedMeeting = {
      ...meeting, title, description, scheduledStart, durationMinutes: duration,
      organizerName: meeting.organizerName, procurementLabel
    };
    const deliveryResults = await Promise.all(participants.map((participant) =>
      dispatchMeetingEmail({
        meeting: updatedMeeting, participant, eventType: 'updated', revision,
        invitationReference: participant.reference
      })
    ));
    const failures = participantDeliveryStatus(deliveryResults);
    return res.json({
      success: true, changed: true, deliveryResults,
      message: failures.length
        ? `Meeting updated, but notification email failed for ${failures.length} participant(s).`
        : participants.length
          ? 'Meeting updated; notification emails were accepted by the configured email provider.'
          : 'Meeting updated successfully.'
    });
  } catch (error) {
    if (!released) await connection.rollback();
    return next(error);
  } finally { if (!released) connection.release(); }
});

router.get('/:id/invitation', allowMeetingRoles(...MEETING_ROLES), async (req, res, next) => {
  try {
    const meeting = await meetingForUser(req.params.id, req.user);
    const reference = String(req.query.invite || '');
    if (!/^[a-f0-9]{64}$/i.test(reference)) throw apiError(404, 'This meeting invitation is invalid or expired.');
    const [references] = await pool.execute(
      `SELECT id FROM meeting_invitation_references
        WHERE participant_id = ? AND reference_hash = ?
          AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP()
        LIMIT 1`,
      [meeting.participantId, hashMeetingInvitationReference(reference)]
    );
    if (!references[0] || !isMeetingJoinable(meeting)) {
      throw apiError(404, 'This meeting invitation is invalid or expired.');
    }
    return res.json({
      meeting: {
        id: meeting.id, title: meeting.title, description: meeting.description,
        scheduledStart: meeting.scheduled_start, durationMinutes: meeting.duration_minutes,
        organizerName: meeting.organizerName, procurementLabel: meeting.procurement_label,
        status: meeting.status
      },
      invitationStatus: meeting.myInvitationStatus
    });
  } catch (error) { return next(error); }
});

router.post('/:id/respond', allowMeetingRoles(...MEETING_ROLES), async (req, res, next) => {
  try {
    const meeting = await meetingForUser(req.params.id, req.user);
    if (!isMeetingJoinable(meeting)) throw apiError(409, 'This meeting is no longer available.');
    const status = req.body?.status;
    if (!['accepted', 'declined'].includes(status)) throw apiError(400, 'Choose whether to accept or decline the invitation.');
    await pool.execute(
      `UPDATE meeting_participants
          SET invitation_status = ?, joined_at = NULL, left_at = NULL
        WHERE meeting_id = ? AND user_id = ?`,
      [status, meeting.id, req.user.id]
    );
    await writeAudit(pool, req.user.id, `invitation_${status}`, 'meeting', meeting.id, {});
    return res.json({ success: true, status, message: `Meeting invitation ${status}.` });
  } catch (error) { return next(error); }
});

router.post('/:id/start', allowMeetingRoles(...MEETING_ORGANIZER_ROLES), async (req, res, next) => {
  try {
    const meeting = await meetingForUser(req.params.id, req.user);
    if (meeting.organizer_id !== req.user.id) throw apiError(403, 'Only the meeting organizer can start or end this meeting.');
    if (meeting.status === 'cancelled' || meeting.status === 'ended') throw apiError(409, 'This meeting is no longer available.');
    await pool.execute("UPDATE meetings SET status = 'ongoing', started_at = COALESCE(started_at, UTC_TIMESTAMP()) WHERE id = ?", [meeting.id]);
    await writeAudit(pool, req.user.id, 'started', 'meeting', meeting.id, {});
    return res.json({ success: true, message: 'Meeting started successfully.' });
  } catch (error) { return next(error); }
});

router.post('/:id/end', allowMeetingRoles(...MEETING_ORGANIZER_ROLES), async (req, res, next) => {
  try {
    const meeting = await meetingForUser(req.params.id, req.user);
    if (meeting.organizer_id !== req.user.id) throw apiError(403, 'Only the meeting organizer can end this meeting.');
    if (meeting.status === 'cancelled') throw apiError(409, 'A cancelled meeting cannot be ended.');
    if (meeting.status === 'ended') return res.json({ success: true, changed: false, message: 'Meeting already ended.' });
    await pool.execute("UPDATE meetings SET status = 'ended', ended_at = UTC_TIMESTAMP() WHERE id = ?", [meeting.id]);
    await pool.execute(
      `UPDATE meeting_participants SET left_at = UTC_TIMESTAMP()
        WHERE meeting_id = ? AND invitation_status = 'accepted'
          AND joined_at IS NOT NULL AND left_at IS NULL`,
      [meeting.id]
    );
    await pool.execute(
      `UPDATE meeting_invitation_references r
         JOIN meeting_participants p ON p.id = r.participant_id
          SET r.revoked_at = UTC_TIMESTAMP()
        WHERE p.meeting_id = ? AND r.revoked_at IS NULL`,
      [meeting.id]
    );
    req.app.get('io')?.to(`meeting:${meeting.id}`).emit('meeting-ended', { meetingId: meeting.id, status: 'ended' });
    await writeAudit(pool, req.user.id, 'ended', 'meeting', meeting.id, {});
    return res.json({ success: true, message: 'Meeting ended successfully.' });
  } catch (error) { return next(error); }
});

router.post('/:id/cancel', allowMeetingRoles(...MEETING_ORGANIZER_ROLES), async (req, res, next) => {
  const connection = await pool.getConnection();
  let released = false;
  const notificationEvents = [];
  try {
    const meeting = await meetingForUser(req.params.id, req.user, connection);
    if (meeting.organizer_id !== req.user.id) throw apiError(403, 'Only the meeting organizer can cancel this meeting.');
    if (meeting.status === 'cancelled') {
      return res.json({ success: true, changed: false, deliveryResults: [], message: 'Meeting was already cancelled; no duplicate notifications were sent.' });
    }
    if (meeting.status === 'ended') throw apiError(409, 'An ended meeting cannot be cancelled.');
    await connection.beginTransaction();
    await connection.execute("UPDATE meetings SET status = 'cancelled', ended_at = UTC_TIMESTAMP() WHERE id = ?", [meeting.id]);
    await connection.execute(
      `UPDATE meeting_participants SET left_at = UTC_TIMESTAMP()
        WHERE meeting_id = ? AND invitation_status = 'accepted'
          AND joined_at IS NOT NULL AND left_at IS NULL`,
      [meeting.id]
    );
    await connection.execute(
      `UPDATE meeting_invitation_references r
         JOIN meeting_participants p ON p.id = r.participant_id
          SET r.revoked_at = UTC_TIMESTAMP()
        WHERE p.meeting_id = ? AND r.revoked_at IS NULL`,
      [meeting.id]
    );
    const [participants] = await connection.execute(
      `SELECT p.id, p.user_id AS userId, u.name, u.email
         FROM meeting_participants p JOIN users u ON u.id = p.user_id
        WHERE p.meeting_id = ? AND p.invitation_status != 'removed'
          AND p.user_id != ? AND u.email IS NOT NULL`,
      [meeting.id, meeting.organizer_id]
    );
    const revision = Number(meeting.invitation_revision || 1);
    for (const participant of participants) {
      await queueMeetingEmail(connection, {
        meetingId: meeting.id, participantId: participant.id,
        eventType: 'cancelled', revision, recipientEmail: participant.email
      });
      const notification = await createMeetingPortalNotification(connection, {
        meetingId: meeting.id,
        participantId: participant.id,
        userId: participant.userId,
        organizerName: req.user.name,
        title: meeting.title,
        scheduledStart: meeting.scheduled_start,
        procurementLabel: meeting.procurement_label,
        eventType: 'cancelled',
        revision
      });
      rememberNotification(notificationEvents, participant.userId, notification);
    }
    await writeAudit(connection, req.user.id, 'cancelled', 'meeting', meeting.id, { revision });
    await connection.commit();
    connection.release();
    released = true;
    emitNotificationUpdates(req, notificationEvents);
    req.app.get('io')?.to(`meeting:${meeting.id}`).emit('meeting-ended', { meetingId: meeting.id, status: 'cancelled' });
    const deliveryResults = await Promise.all(participants.map((participant) =>
      dispatchMeetingEmail({
        meeting: { ...meeting, organizerName: meeting.organizerName },
        participant, eventType: 'cancelled', revision
      })
    ));
    const failures = participantDeliveryStatus(deliveryResults);
    return res.json({
      success: true, changed: true, deliveryResults,
      message: failures.length
        ? `Meeting cancelled, but cancellation email failed for ${failures.length} participant(s).`
        : participants.length
          ? 'Meeting cancelled; cancellation emails were accepted by the configured email provider.'
          : 'Meeting cancelled successfully.'
    });
  } catch (error) {
    if (!released) await connection.rollback();
    return next(error);
  } finally { if (!released) connection.release(); }
});

router.post('/:id/join', allowMeetingRoles(...MEETING_ROLES), async (req, res, next) => {
  try {
    const meeting = await meetingForUser(req.params.id, req.user);
    if (!isMeetingJoinable(meeting)) throw apiError(409, 'This meeting is no longer available.');
    if (meeting.myInvitationStatus !== 'accepted') throw apiError(409, 'Accept the meeting invitation before joining.');
    await pool.execute(
      `UPDATE meeting_participants
          SET joined_at = UTC_TIMESTAMP(), left_at = NULL
       WHERE meeting_id = ? AND user_id = ?`,
      [meeting.id, req.user.id]
    );
    return res.json({ success: true, meeting: { id: meeting.id }, message: 'You have joined the meeting.' });
  } catch (error) { return next(error); }
});

router.post('/:id/leave', allowMeetingRoles(...MEETING_ROLES), async (req, res, next) => {
  try {
    await meetingForUser(req.params.id, req.user);
    await pool.execute(
      'UPDATE meeting_participants SET left_at = UTC_TIMESTAMP() WHERE meeting_id = ? AND user_id = ?',
      [req.params.id, req.user.id]
    );
    return res.json({ success: true, message: 'You left the meeting.' });
  } catch (error) { return next(error); }
});

router.post('/:id/invitations/:participantId', allowMeetingRoles(...MEETING_ORGANIZER_ROLES), async (req, res, next) => {
  try {
    const meeting = await meetingForUser(req.params.id, req.user);
    if (meeting.organizer_id !== req.user.id) throw apiError(403, 'Only the meeting organizer can update invitations.');
    const participantId = Number(req.params.participantId);
    if (req.body?.status !== 'removed') throw apiError(400, 'Organizers may remove participants but cannot respond on their behalf.');
    const [result] = await pool.execute(
      `UPDATE meeting_participants SET invitation_status = 'removed'
        WHERE meeting_id = ? AND user_id = ? AND invitation_status != 'removed'`,
      [meeting.id, participantId]
    );
    if (!result.affectedRows) throw apiError(404, 'Meeting participant not found.');
    await pool.execute(
      `UPDATE meeting_invitation_references r
         JOIN meeting_participants p ON p.id = r.participant_id
          SET r.revoked_at = UTC_TIMESTAMP()
        WHERE p.meeting_id = ? AND p.user_id = ? AND r.revoked_at IS NULL`,
      [meeting.id, participantId]
    );
    req.app.get('io')?.to(`user:${participantId}`).emit('meeting-removed', { meetingId: meeting.id });
    return res.json({ success: true, message: 'Participant removed.' });
  } catch (error) { return next(error); }
});

router.post('/:id/invitations/:participantId/resend', allowMeetingRoles(...MEETING_ORGANIZER_ROLES), async (req, res, next) => {
  const connection = await pool.getConnection();
  let released = false;
  try {
    const meeting = await meetingForUser(req.params.id, req.user, connection);
    if (meeting.organizer_id !== req.user.id) throw apiError(403, 'Only the meeting organizer can resend invitations.');
    if (['ended', 'cancelled'].includes(meeting.status)) throw apiError(409, 'This meeting is no longer available for invitations.');
    const participantId = Number(req.params.participantId);
    const [[participant]] = await connection.execute(
      `SELECT p.id, p.user_id AS userId, p.invitation_status AS invitationStatus, u.name, u.email
         FROM meeting_participants p JOIN users u ON u.id = p.user_id
        WHERE p.meeting_id = ? AND p.id = ? AND p.user_id != ?
          AND p.invitation_status != 'removed' AND u.active = TRUE
          AND u.email IS NOT NULL AND TRIM(u.email) != ''
          AND EXISTS (
            SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
             WHERE ur.user_id = p.user_id
               AND r.slug IN ('admin','procurement','committee','approver','finance','supervisor','storekeeper','petty_cash')
          )
        LIMIT 1`,
      [meeting.id, participantId, meeting.organizer_id]
    );
    if (!participant) throw apiError(404, 'The active registered participant could not be found.');

    await connection.beginTransaction();
    await connection.execute('SELECT id FROM meetings WHERE id = ? FOR UPDATE', [meeting.id]);
    const [previousDeliveries] = await connection.execute(
      `SELECT status, event_type AS eventType FROM meeting_email_deliveries
        WHERE meeting_id = ? AND participant_id = ?
          AND event_type IN ('invitation','updated','resent')
        ORDER BY id DESC LIMIT 1 FOR UPDATE`,
      [meeting.id, participant.id]
    );
    const forceResend = req.body?.forceResend === true;
    if (!canResendMeetingEmail({
      status: previousDeliveries[0]?.status,
      eventType: previousDeliveries[0]?.eventType,
      forceResend
    })) {
      throw apiError(409, 'This invitation email is already accepted or in progress. Retry only a failed delivery.');
    }
    const revision = Number(meeting.invitation_revision || 1) + 1;
    await connection.execute(
      'UPDATE meetings SET invitation_revision = ? WHERE id = ?',
      [revision, meeting.id]
    );
    const reference = createMeetingInvitationReference();
    const expiry = meetingInvitationExpiry(meeting.scheduled_start, meeting.duration_minutes);
    await connection.execute(
      `INSERT INTO meeting_invitation_references (participant_id, reference_hash, expires_at, revoked_at)
       VALUES (?, ?, ?, NULL)
       ON DUPLICATE KEY UPDATE reference_hash = VALUES(reference_hash),
         expires_at = VALUES(expires_at), revoked_at = NULL`,
      [participant.id, hashMeetingInvitationReference(reference), expiry]
    );
    await queueMeetingEmail(connection, {
      meetingId: meeting.id, participantId: participant.id,
      eventType: 'resent', revision, recipientEmail: participant.email
    });
    await refreshMeetingPortalNotificationLinks(connection, {
      meetingId: meeting.id,
      userId: participant.userId,
      invitationReference: reference
    });
    await writeAudit(connection, req.user.id, 'invitation_resent', 'meeting', meeting.id, { participantId });
    await connection.commit();
    connection.release();
    released = true;
    req.app.get('io')?.to(`user:${participant.userId}`).emit('notifications-updated', {
      meetingId: meeting.id
    });

    const delivery = await dispatchMeetingEmail({
      meeting: {
        ...meeting,
        organizerName: meeting.organizerName,
        scheduledStart: meeting.scheduled_start,
        durationMinutes: meeting.duration_minutes,
        procurementLabel: meeting.procurement_label
      },
      participant,
      eventType: 'resent',
      revision,
      invitationReference: reference
    });
    return res.json({
      success: true,
      deliveryResults: [delivery],
      message: delivery.status === 'failed'
        ? 'The meeting email could not be delivered. Check the configured email provider and try again.'
        : 'The invitation email was accepted by the configured email provider.'
    });
  } catch (error) {
    if (!released) await connection.rollback();
    return next(error);
  } finally { if (!released) connection.release(); }
});

router.post('/:id/chat', allowMeetingRoles(...MEETING_ROLES), async (req, res, next) => {
  try {
    const meeting = await meetingForUser(req.params.id, req.user);
    if (meeting.myInvitationStatus !== 'accepted') throw apiError(403, 'Accept the meeting invitation before using meeting chat.');
    if (meeting.status === 'ended' || meeting.status === 'cancelled') throw apiError(409, 'Chat is unavailable after the meeting has ended.');
    const body = String(req.body?.body || '').trim().slice(0, 4000);
    if (!body) throw apiError(400, 'Enter a chat message.');
    const reference = String(req.body?.procurementReference || '').trim().slice(0, 190) || null;
    const [result] = await pool.execute(
      'INSERT INTO meeting_chat (meeting_id, sender_id, body, procurement_reference) VALUES (?, ?, ?, ?)',
      [meeting.id, req.user.id, body, reference]
    );
    const message = { id: result.insertId, meetingId: meeting.id, senderId: req.user.id, senderName: req.user.name, body, procurementReference: reference, createdAt: new Date().toISOString() };
    req.app.get('io')?.to(`meeting:${meeting.id}`).emit('meeting-chat', message);
    return res.status(201).json({ success: true, message });
  } catch (error) { return next(error); }
});

export default router;
