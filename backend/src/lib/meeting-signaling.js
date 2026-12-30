import jwt from 'jsonwebtoken';
import pool from '../config/db.js';
import { log } from './logger.js';
import { claimMeetingScreenShare, releaseMeetingScreenShare } from './meeting-screen-sharing.js';
import { emailConfigStatus } from '../utils/email-config.js';
import { hasInternalConferencingPermission } from './conference-access.js';

function normalizeOrigin(value) {
  try { return new URL(value).origin; }
  catch { return ''; }
}

function isLocalOrigin(origin) {
  try {
    const { hostname } = new URL(origin);
    return hostname === 'localhost' || hostname === '127.0.0.1' ||
      /^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
      /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(hostname);
  } catch {
    return false;
  }
}

function allowedSocketOrigin(origin) {
  if (!origin) return true;
  const allowedOrigins = [
    normalizeOrigin(process.env.CLIENT_ORIGIN || ''),
    normalizeOrigin(emailConfigStatus().appBaseUrl)
  ].filter(Boolean);
  return allowedOrigins.includes(origin) ||
    (process.env.NODE_ENV !== 'production' && isLocalOrigin(origin));
}

function meetingRoomName(meetingId) {
  return `meeting:${meetingId}`;
}

const screenSharersByIo = new WeakMap();

export async function terminateMeetingRoom(io, meetingId, status = 'deleted') {
  if (!io) return { notifiedParticipants: 0, cleanupComplete: true };
  const id = Number(meetingId);
  const room = meetingRoomName(id);
  try {
    const sockets = await io.in(room).fetchSockets();
    const screenSharers = screenSharersByIo.get(io);
    if (screenSharers) {
      for (const socket of sockets) {
        stopScreenShare(socket, io, screenSharers, id);
      }
    }
    io.to(room).emit('meeting-ended', { meetingId: id, status });
    for (const socket of sockets) {
      socket.leave(room);
      socket.leave(meetingParticipantRoomName(id, socket.data.user.id));
      delete socket.data.meetingId;
    }
    return { notifiedParticipants: sockets.length, cleanupComplete: true };
  } catch (error) {
    log('ERROR', `Deleted meeting room cleanup failed: ${error.code || 'SOCKET_ERROR'}`);
    io.to(room).emit('meeting-ended', { meetingId: id, status });
    return { notifiedParticipants: null, cleanupComplete: false };
  }
}

export function meetingParticipantRoomName(meetingId, userId) {
  return `${meetingRoomName(Number(meetingId))}:user:${Number(userId)}`;
}

function mediaStateFrom(payload) {
  return {
    muted: typeof payload?.muted === 'boolean' ? payload.muted : false,
    cameraOff: typeof payload?.cameraOff === 'boolean' ? payload.cameraOff : false
  };
}

function participantFromSocket(socket) {
  return {
    userId: Number(socket.data.user.id),
    name: socket.data.user.name,
    photo: socket.data.user.photo || null,
    sessionId: socket.id,
    screenSharing: Boolean(socket.data.screenSharing),
    screenStreamId: socket.data.screenStreamId || null,
    ...(socket.data.mediaState || mediaStateFrom())
  };
}

function participantRoster(sockets, excludedUserId) {
  const participants = new Map();
  for (const socket of sockets) {
    const participant = participantFromSocket(socket);
    if (participant.userId !== Number(excludedUserId) && !participants.has(participant.userId)) {
      participants.set(participant.userId, participant);
    }
  }
  return [...participants.values()];
}

function stopScreenShare(socket, io, screenSharers, meetingId = Number(socket.data.meetingId)) {
  socket.data.screenShareClaimVersion = Number(socket.data.screenShareClaimVersion || 0) + 1;
  if (!releaseMeetingScreenShare(screenSharers, meetingId, socket.id)) return;
  delete socket.data.screenSharing;
  delete socket.data.screenStreamId;
  io.to(meetingRoomName(meetingId)).emit('meeting-media-state', {
    meetingId,
    userId: Number(socket.data.user.id),
    screenSharing: false,
    screenStreamId: null
  });
}

async function leaveMeetingRoom(socket, io, screenSharers) {
  const meetingId = Number(socket.data.meetingId);
  if (!Number.isInteger(meetingId) || meetingId <= 0) return;

  const userId = Number(socket.data.user.id);
  stopScreenShare(socket, io, screenSharers, meetingId);
  socket.leave(meetingRoomName(meetingId));
  socket.leave(meetingParticipantRoomName(meetingId, userId));
  delete socket.data.meetingId;

  const remainingSockets = await io.in(meetingParticipantRoomName(meetingId, userId)).fetchSockets();
  if (remainingSockets.length) return;

  await pool.execute(
    `UPDATE meeting_participants SET left_at = UTC_TIMESTAMP()
      WHERE meeting_id = ? AND user_id = ? AND invitation_status = 'accepted'
        AND joined_at IS NOT NULL AND left_at IS NULL`,
    [meetingId, userId]
  );
  io.to(meetingRoomName(meetingId)).emit('participant-left', {
    meetingId, userId, sessionId: socket.id
  });
}

export function attachMeetingSignaling(httpServer) {
  return import('socket.io').then(({ Server }) => {
    const io = new Server(httpServer, {
      cors: {
        origin(origin, callback) {
          callback(null, allowedSocketOrigin(origin));
        },
        credentials: true
      },
      transports: ['websocket', 'polling']
    });
    const activeScreenSharers = new Map();
    screenSharersByIo.set(io, activeScreenSharers);
    const conferencePacketEvents = new Set([
      'join-meeting', 'leave-meeting', 'meeting-media-state', 'meeting-signal',
      'meeting-screen-share-start', 'meeting-screen-share-stop', 'meeting-screen-share-revoke'
    ]);
    let monitoringConferenceAccess = false;
    const accessMonitor = setInterval(async () => {
      if (monitoringConferenceAccess) return;
      monitoringConferenceAccess = true;
      try {
        for (const socket of io.sockets.sockets.values()) {
          if (!Number(socket.data.meetingId)) continue;
          let permitted = false;
          try {
            permitted = await hasInternalConferencingPermission(pool, socket.data.user.id);
          } catch (error) {
            log('WARN', `Conference permission refresh failed: ${error.code || 'DB_ERROR'}`);
          }
          if (permitted) continue;
          try {
            await leaveMeetingRoom(socket, io, activeScreenSharers);
          } catch (error) {
            log('WARN', `Unauthorized conference room cleanup failed: ${error.code || 'DB_ERROR'}`);
          }
          socket.emit('conference-access-revoked');
        }
      } catch (error) {
        log('WARN', `Conference access refresh failed: ${error.code || 'SOCKET_ERROR'}`);
      } finally {
        monitoringConferenceAccess = false;
      }
    }, 10000);
    accessMonitor.unref?.();
    httpServer.once('close', () => clearInterval(accessMonitor));

    io.use(async (socket, next) => {
      try {
        const token = socket.handshake.auth?.token;
        if (!token) return next(new Error('Authentication required'));
        const claims = jwt.verify(token, process.env.JWT_SECRET);
        const [rows] = await pool.execute(
          'SELECT id, name, active, profile_photo AS photo FROM users WHERE id = ? LIMIT 1',
          [Number(claims.id)]
        );
        if (!rows[0]?.active) return next(new Error('Unauthorized'));
        socket.data.user = rows[0];
        return next();
      } catch {
        return next(new Error('Invalid session'));
      }
    });

    io.on('connection', (socket) => {
      socket.join(`user:${socket.data.user.id}`);
      socket.use(async ([eventName], next) => {
        if (!conferencePacketEvents.has(eventName)) return next();
        try {
          if (await hasInternalConferencingPermission(pool, socket.data.user.id)) return next();
        } catch (error) {
          log('WARN', `Conference permission check failed: ${error.code || 'DB_ERROR'}`);
        }
        try {
          await leaveMeetingRoom(socket, io, activeScreenSharers);
        } catch (error) {
          log('WARN', `Unauthorized conference room cleanup failed: ${error.code || 'DB_ERROR'}`);
        }
        socket.emit('conference-access-revoked');
        return next(new Error('Internal conferencing permission is required.'));
      });
      socket.on('join-meeting', async (payload = {}, acknowledge) => {
        const respond = (result) => {
          if (typeof acknowledge === 'function') acknowledge(result);
        };
        const meetingId = Number(payload.meetingId);
        const userId = Number(socket.data.user.id);
        if (!Number.isInteger(meetingId) || meetingId <= 0) {
          respond({ success: false, message: 'Invalid meeting.' });
          return;
        }

        if (Number(socket.data.meetingId) === meetingId) {
          const sockets = await io.in(meetingRoomName(meetingId)).fetchSockets();
          respond({ success: true, participants: participantRoster(sockets, userId) });
          return;
        }

        try {
          await leaveMeetingRoom(socket, io, activeScreenSharers);
        } catch (error) {
          log('WARN', `Previous meeting room cleanup failed: ${error.code || 'DB_ERROR'}`);
          respond({ success: false, message: 'Could not leave the previous meeting room.' });
          return;
        }

        try {
          const [rows] = await pool.execute(
            `SELECT m.status FROM meetings m
             JOIN meeting_participants p ON p.meeting_id = m.id AND p.user_id = ? AND p.invitation_status = 'accepted'
             JOIN users meeting_user ON meeting_user.id = p.user_id AND meeting_user.active = TRUE
             WHERE m.id = ? AND m.status IN ('scheduled','ongoing')
               AND (m.status = 'ongoing' OR m.scheduled_start IS NULL
                    OR UTC_TIMESTAMP() <= DATE_ADD(m.scheduled_start, INTERVAL m.duration_minutes MINUTE))
               AND EXISTS (
                 SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                  WHERE ur.user_id = ? AND r.slug IN ('admin','procurement','committee','approver','finance','supervisor','storekeeper','petty_cash')
               )
             LIMIT 1`,
            [userId, meetingId, userId]
          );
          if (!rows[0]) {
            respond({ success: false, message: 'You are not authorized to join this meeting.' });
            return;
          }

          await pool.execute(
            `UPDATE meeting_participants
                SET joined_at = UTC_TIMESTAMP(), left_at = NULL
              WHERE meeting_id = ? AND user_id = ? AND invitation_status = 'accepted'`,
            [meetingId, userId]
          );
          const memberRoom = meetingParticipantRoomName(meetingId, userId);
          const existingSessions = await io.in(memberRoom).fetchSockets();
          for (const existing of existingSessions) {
            stopScreenShare(existing, io, activeScreenSharers, meetingId);
            existing.emit('meeting-session-replaced', { meetingId });
            existing.leave(meetingRoomName(meetingId));
            existing.leave(memberRoom);
            delete existing.data.meetingId;
            io.to(meetingRoomName(meetingId)).emit('participant-left', {
              meetingId, userId, sessionId: existing.id
            });
          }

          socket.data.meetingId = meetingId;
          socket.data.mediaState = mediaStateFrom(payload);
          socket.data.screenSharing = false;
          socket.data.screenStreamId = null;
          await socket.join(meetingRoomName(meetingId));
          await socket.join(memberRoom);

          const sockets = await io.in(meetingRoomName(meetingId)).fetchSockets();
          const participants = participantRoster(sockets, userId);
          respond({ success: true, participants });
          socket.to(meetingRoomName(meetingId)).emit('participant-joined', {
            meetingId,
            ...participantFromSocket(socket)
          });
        } catch (error) {
          delete socket.data.meetingId;
          socket.leave(meetingRoomName(meetingId));
          socket.leave(meetingParticipantRoomName(meetingId, userId));
          log('WARN', `Meeting socket membership check failed: ${error.code || 'DB_ERROR'}`);
          respond({ success: false, message: 'Meeting membership could not be verified.' });
        }
      });

      socket.on('meeting-media-state', (payload = {}) => {
        const meetingId = Number(socket.data.meetingId);
        if (!Number.isInteger(meetingId) || meetingId <= 0) return;
        if (typeof payload.muted !== 'boolean' || typeof payload.cameraOff !== 'boolean') return;
        socket.data.mediaState = mediaStateFrom(payload);
        socket.to(meetingRoomName(meetingId)).emit('meeting-media-state', {
          meetingId,
          userId: Number(socket.data.user.id),
          screenSharing: Boolean(socket.data.screenSharing),
          screenStreamId: socket.data.screenStreamId || null,
          ...socket.data.mediaState
        });
      });

      socket.on('meeting-screen-share-start', async (payload = {}, acknowledge) => {
        const respond = (result) => {
          if (typeof acknowledge === 'function') acknowledge(result);
        };
        const meetingId = Number(socket.data.meetingId);
        const streamId = String(payload.streamId || '').trim();
        if (!Number.isInteger(meetingId) || meetingId <= 0
          || !socket.rooms.has(meetingRoomName(meetingId))
          || !streamId || streamId.length > 200) {
          respond({ success: false, message: 'A verified meeting connection and valid screen stream are required.' });
          return;
        }
        const claimVersion = Number(socket.data.screenShareClaimVersion || 0) + 1;
        socket.data.screenShareClaimVersion = claimVersion;
        try {
          const [memberships] = await pool.execute(
            `SELECT 1 FROM meetings m
              JOIN meeting_participants p ON p.meeting_id = m.id AND p.user_id = ? AND p.invitation_status = 'accepted'
              JOIN users u ON u.id = p.user_id AND u.active = TRUE
             WHERE m.id = ? AND m.status IN ('scheduled','ongoing')
               AND (m.status = 'ongoing' OR m.scheduled_start IS NULL
                    OR UTC_TIMESTAMP() <= DATE_ADD(m.scheduled_start, INTERVAL m.duration_minutes MINUTE))
               AND EXISTS (
                 SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
                  WHERE ur.user_id = u.id
                    AND r.slug IN ('admin','procurement','committee','approver','finance','supervisor','storekeeper','petty_cash')
               )
             LIMIT 1`,
            [Number(socket.data.user.id), meetingId]
          );
          if (!memberships[0]) {
            respond({ success: false, message: 'Meeting membership or meeting status no longer permits screen sharing.' });
            return;
          }
        } catch (error) {
          log('WARN', `Meeting screen-share authorization failed: ${error.code || 'DB_ERROR'}`);
          respond({ success: false, message: 'Meeting permissions could not be verified for screen sharing.' });
          return;
        }
        if (socket.data.screenShareClaimVersion !== claimVersion
          || Number(socket.data.meetingId) !== meetingId
          || !socket.rooms.has(meetingRoomName(meetingId))) {
          respond({ success: false, message: 'Screen sharing was cancelled before it could start.' });
          return;
        }
        const claim = claimMeetingScreenShare(activeScreenSharers, {
          meetingId,
          userId: Number(socket.data.user.id),
          sessionId: socket.id,
          streamId
        });
        if (!claim.success) {
          respond({
            success: false,
            message: 'Another participant is already sharing. Ask them to stop before starting your presentation.',
            presenterUserId: claim.presenterUserId
          });
          return;
        }
        socket.data.screenSharing = true;
        socket.data.screenStreamId = streamId;
        io.to(meetingRoomName(meetingId)).emit('meeting-media-state', {
          meetingId,
          userId: Number(socket.data.user.id),
          screenSharing: true,
          screenStreamId: streamId
        });
        respond({ success: true });
      });

      socket.on('meeting-screen-share-stop', (acknowledge) => {
        const meetingId = Number(socket.data.meetingId);
        if (!Number.isInteger(meetingId) || meetingId <= 0
          || !socket.rooms.has(meetingRoomName(meetingId))) {
          if (typeof acknowledge === 'function') acknowledge({ success: false });
          return;
        }
        socket.data.screenShareClaimVersion = Number(socket.data.screenShareClaimVersion || 0) + 1;
        const active = activeScreenSharers.get(meetingId);
        const stopped = Boolean(active && active.sessionId === socket.id);
        stopScreenShare(socket, io, activeScreenSharers, meetingId);
        if (typeof acknowledge === 'function') acknowledge({ success: true, stopped });
      });

      socket.on('meeting-screen-share-revoke', async (payload = {}, acknowledge) => {
        const respond = (result) => {
          if (typeof acknowledge === 'function') acknowledge(result);
        };
        const meetingId = Number(socket.data.meetingId);
        const presenterUserId = Number(payload.userId);
        const active = activeScreenSharers.get(meetingId);
        if (!Number.isInteger(meetingId) || meetingId <= 0
          || !socket.rooms.has(meetingRoomName(meetingId))
          || !active || active.userId !== presenterUserId) {
          respond({ success: false, message: 'That participant is not currently sharing in this meeting.' });
          return;
        }
        try {
          const [meetings] = await pool.execute(
            'SELECT organizer_id AS organizerId FROM meetings WHERE id = ? AND status IN (\'scheduled\',\'ongoing\') LIMIT 1',
            [meetingId]
          );
          if (Number(meetings[0]?.organizerId) !== Number(socket.data.user.id)) {
            respond({ success: false, message: 'Only the meeting organizer can revoke a presentation.' });
            return;
          }
          const [presenters] = await io.in(meetingParticipantRoomName(meetingId, presenterUserId)).fetchSockets();
          const presenter = presenters.find((candidate) => candidate.id === active.sessionId);
          if (!presenter || Number(presenter.data.meetingId) !== meetingId) {
            respond({ success: false, message: 'The presenter connection is no longer active.' });
            return;
          }
          stopScreenShare(presenter, io, activeScreenSharers, meetingId);
          presenter.emit('meeting-screen-share-revoked', { meetingId });
          respond({ success: true });
        } catch (error) {
          log('WARN', `Meeting presentation revocation failed: ${error.code || 'DB_ERROR'}`);
          respond({ success: false, message: 'Presentation permissions could not be verified.' });
        }
      });

      socket.on('meeting-signal', async (payload = {}) => {
        const id = Number(socket.data.meetingId);
        if (!Number.isInteger(id) || id <= 0 || Number(payload.meetingId) !== id) return;
        const toUserId = Number(payload.toUserId);
        const { description, candidate } = payload;
        if (!Number.isInteger(toUserId) || toUserId <= 0 || toUserId === Number(socket.data.user.id)) return;
        if (description && !['offer', 'answer'].includes(description.type)) return;
        if (candidate && typeof candidate.candidate !== 'string') return;
        const targetRoom = meetingParticipantRoomName(id, toUserId);
        if (!socket.rooms.has(meetingRoomName(id))) return;
        let targetSockets;
        try {
          targetSockets = await io.in(targetRoom).fetchSockets();
        } catch (error) {
          log('WARN', `Meeting signal recipient lookup failed: ${error.code || 'SOCKET_ERROR'}`);
          return;
        }
        if (!targetSockets.some((target) => Number(target.data.meetingId) === id)) return;

        // Room membership is granted only after the database authorization in
        // join-meeting, avoiding a MySQL round-trip for every trickled ICE candidate.
        io.to(targetRoom).emit('meeting-signal', {
          meetingId: id,
          fromUserId: socket.data.user.id,
          toUserId,
          description,
          candidate
        });
      });

      socket.on('leave-meeting', async (acknowledge) => {
        try {
          await leaveMeetingRoom(socket, io, activeScreenSharers);
          if (typeof acknowledge === 'function') acknowledge({ success: true });
        } catch (error) {
          log('WARN', `Meeting room leave failed: ${error.code || 'DB_ERROR'}`);
          if (typeof acknowledge === 'function') acknowledge({ success: false });
        }
      });

      socket.on('disconnect', async () => {
        try {
          await leaveMeetingRoom(socket, io, activeScreenSharers);
        } catch (error) {
          log('WARN', `Meeting participant leave status could not be saved: ${error.code || 'DB_ERROR'}`);
        }
      });
    });

    return io;
  });
}
