import { useEffect, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import {
  CalendarPlus, Check, Copy, Mic, MicOff, MonitorUp, Pencil, PhoneOff,
  Plus, Search, Send, Trash2, Users, Video, VideoOff, X
} from 'lucide-react';
import { api } from '../../services/api.js';
import { useNotifications } from '../../notifications/NotificationProvider.jsx';
import UserAvatar from '../ui/UserAvatar.jsx';

function localDateTimeValue(date = new Date()) {
  const parsed = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(parsed.getTime())) return '';
  const copy = new Date(parsed.getTime() - parsed.getTimezoneOffset() * 60000);
  return copy.toISOString().slice(0, 16);
}

function iceServers(config = {}) {
  const servers = [{ urls: config.stunUrls?.length ? config.stunUrls : ['stun:stun.l.google.com:19302'] }];
  if (config.turnUrls?.length) {
    servers.push({
      urls: config.turnUrls,
      username: config.turnUsername || undefined,
      credential: config.turnCredential || undefined
    });
  }
  return servers;
}

function videoConstraints(deviceId) {
  return {
    ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
    width: { ideal: 640 },
    height: { ideal: 360 },
    frameRate: { ideal: 24, max: 30 }
  };
}

export default function InternalMeetings({ user, query = {} }) {
  const { notify } = useNotifications();
  const [meetings, setMeetings] = useState([]);
  const [users, setUsers] = useState([]);
  const canOrganize = ['admin', 'procurement'].includes(user?.role) || user?.roles?.some((role) => ['admin', 'procurement'].includes(role));
  const isAdministrator = user?.role === 'admin' || user?.roles?.includes('admin');
  const [emailStatus, setEmailStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionNotice, setActionNotice] = useState(null);
  const [deleteCandidate, setDeleteCandidate] = useState(null);
  const [deletingMeetingId, setDeletingMeetingId] = useState(null);
  const [connectionError, setConnectionError] = useState('');
  const [activeMeeting, setActiveMeeting] = useState(null);
  const [detail, setDetail] = useState(null);
  const [chat, setChat] = useState([]);
  const [chatBody, setChatBody] = useState('');
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [editingMeeting, setEditingMeeting] = useState(null);
  const [participantSearch, setParticipantSearch] = useState('');
  const [invitation, setInvitation] = useState(null);
  const [participantView, setParticipantView] = useState(null);
  const [resendingParticipantId, setResendingParticipantId] = useState(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    title: '', description: '', scheduledStart: localDateTimeValue(),
    durationMinutes: 60, procurementType: '', procurementId: '', procurementLabel: '',
    participantIds: []
  });
  const [camera, setCamera] = useState(true);
  const [muted, setMuted] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [startingScreenShare, setStartingScreenShare] = useState(false);
  const [screenStream, setScreenStream] = useState(null);
  const [screenShares, setScreenShares] = useState({});
  const [presentationFocus, setPresentationFocus] = useState(true);
  const [displayMode, setDisplayMode] = useState('one');
  const [extendedDisplayAvailable, setExtendedDisplayAvailable] = useState(() => window.screen?.isExtended === true);
  const [shareError, setShareError] = useState('');
  const [localStream, setLocalStream] = useState(null);
  const [mediaStatus, setMediaStatus] = useState('idle');
  const [signalingStatus, setSignalingStatus] = useState('idle');
  const [devices, setDevices] = useState({ audio: [], video: [] });
  const [remoteStreams, setRemoteStreams] = useState({});
  const [connectionStates, setConnectionStates] = useState({});
  const [iceConfig, setIceConfig] = useState({});
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const localVideoRef = useRef(null);
  const socketRef = useRef(null);
  const localStreamRef = useRef(null);
  const screenStreamRef = useRef(null);
  const peersRef = useRef(new Map());
  const participantSessionsRef = useRef(new Map());
  const participantNamesRef = useRef(new Map());
  const screenShareIdsRef = useRef(new Map());
  const screenShareFocusKeyRef = useRef('');
  const screenShareActiveRef = useRef(false);
  const activeMeetingRef = useRef(null);
  const joiningRef = useRef(false);
  const joinAttemptRef = useRef(0);
  const iceConfigRef = useRef({});
  const meetingContainerRef = useRef(null);
  const screenStageRef = useRef(null);
  const screenShareStoppingRef = useRef(false);

  async function load() {
    setLoading(true);
    setError('');
    try {
      const [meetingResult, iceResult] = await Promise.all([api('/meetings'), api('/meetings/config')]);
      setMeetings(meetingResult.meetings || []);
      iceConfigRef.current = iceResult;
      setIceConfig(iceResult);
      if (canOrganize) {
        void api('/email/google/status')
          .then(setEmailStatus)
          .catch((exception) => setEmailStatus({
            checkError: exception.message || 'Email readiness could not be checked.'
          }));
      }
    } catch (exception) {
      setError(exception.message || 'Meetings could not be loaded.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void load(); }, []);

  useEffect(() => {
    if (!canOrganize) {
      setUsers([]);
      return undefined;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const result = await api(`/meetings/users?search=${encodeURIComponent(participantSearch.trim())}`);
        if (!cancelled) setUsers(result.users || []);
      } catch (exception) {
        if (!cancelled) setError(exception.message || 'Registered users could not be searched.');
      }
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [participantSearch, canOrganize]);

  useEffect(() => {
    const id = Number(query.meeting);
    if (id > 0 && query.invite) void openInvitation(id, query.invite, query.join === '1');
    else if (id > 0 && !activeMeeting) void openMeeting(id);
  }, [query.meeting, query.invite, query.join]);

  useEffect(() => () => cleanup(), []);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    const updateDisplaySupport = () => setExtendedDisplayAvailable(window.screen?.isExtended === true);
    window.screen?.addEventListener?.('change', updateDisplaySupport);
    window.addEventListener('resize', updateDisplaySupport);
    return () => {
      window.screen?.removeEventListener?.('change', updateDisplaySupport);
      window.removeEventListener('resize', updateDisplaySupport);
    };
  }, []);

  useEffect(() => {
    if (sharing || Object.keys(screenShares).length > 0) return;
    setPresentationFocus(false);
  }, [sharing, screenShares]);

  function cleanup() {
    joinAttemptRef.current += 1;
    peersRef.current.forEach((entry) => {
      entry.closed = true;
      clearTimeout(entry.connectionTimer);
      clearTimeout(entry.disconnectTimer);
      entry.peer.close();
    });
    peersRef.current.clear();
    participantSessionsRef.current.clear();
    participantNamesRef.current.clear();
    screenShareIdsRef.current.clear();
    screenShareFocusKeyRef.current = '';
    screenShareActiveRef.current = false;
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    screenStreamRef.current?.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });
    if (localVideoRef.current) localVideoRef.current.srcObject = null;
    const socket = socketRef.current;
    socketRef.current = null;
    socket?.disconnect();
    localStreamRef.current = null;
    screenStreamRef.current = null;
    setScreenStream(null);
    setScreenShares({});
    setSharing(false);
    activeMeetingRef.current = null;
  }

  async function schedule() {
    setSaving(true);
    setError('');
    try {
      const payload = {
        ...form,
        scheduledStart: form.scheduledStart ? new Date(form.scheduledStart).toISOString() : null
      };
      const result = await api(editingMeeting ? `/meetings/${editingMeeting.id}` : '/meetings', {
        method: editingMeeting ? 'PUT' : 'POST',
        body: JSON.stringify(payload)
      });
      setScheduleOpen(false);
      setEditingMeeting(null);
      setForm({ title: '', description: '', scheduledStart: localDateTimeValue(), durationMinutes: 60, procurementType: '', procurementId: '', procurementLabel: '', participantIds: [] });
      await load();
      const emailFailed = (result.deliveryResults || []).some((delivery) => delivery.status === 'failed');
      notify({
        type: emailFailed ? 'warning' : 'success',
        title: emailFailed ? 'Meeting saved; some emails failed' : 'Meeting invitations created',
        message: result.message,
        module: 'Meetings',
        recommendedAction: emailFailed ? 'Portal invitations are saved. Check email configuration and retry failed invitations.' : ''
      });
      if (emailFailed) {
        setError(result.message || 'The meeting was saved, but some invitation emails failed.');
      }
    } catch (exception) {
      setError(exception.message || 'The meeting could not be saved.');
    } finally {
      setSaving(false);
    }
  }

  function editMeeting(meeting) {
    setEditingMeeting(meeting);
    setForm({
      title: meeting.title || '',
      description: meeting.description || '',
      scheduledStart: localDateTimeValue(meeting.scheduledStart),
      durationMinutes: Number(meeting.durationMinutes || 60),
      procurementType: meeting.procurementType || '',
      procurementId: meeting.procurementId || '',
      procurementLabel: meeting.procurementLabel || '',
      participantIds: []
    });
    setScheduleOpen(true);
  }

  async function openInvitation(id, reference, joinWhenAccepted = false) {
    try {
      const result = await api(`/meetings/${id}/invitation?invite=${encodeURIComponent(reference)}`);
      if (joinWhenAccepted && result.invitationStatus === 'accepted'
        && ['scheduled', 'ongoing'].includes(result.meeting?.status)) {
        setInvitation(null);
        await openMeeting(id);
        return;
      }
      setInvitation({ ...result, reference });
    } catch (exception) {
      setError(exception.message || 'This meeting invitation could not be verified.');
    }
  }

  async function respondToInvitation(id, status) {
    try {
      await api(`/meetings/${id}/respond`, {
        method: 'POST',
        body: JSON.stringify({ status })
      });
      if (Number(invitation?.meeting?.id) === Number(id)) {
        setInvitation((current) => current && ({ ...current, invitationStatus: status }));
      } else {
        setInvitation(null);
      }
      await load();
      notify({
        type: 'success',
        title: status === 'accepted' ? 'Invitation accepted' : 'Invitation declined',
        message: `Your response to "${invitation?.meeting?.title || 'the meeting'}" was saved.`,
        module: 'Meetings'
      });
    } catch (exception) {
      setError(exception.message || 'Your invitation response could not be saved.');
    }
  }

  async function viewParticipants(meeting) {
    try {
      const result = await api(`/meetings/${meeting.id}`);
      setParticipantView({ meeting, participants: result.participants || [] });
    } catch (exception) {
      setError(exception.message || 'Meeting participants could not be loaded.');
    }
  }

  async function resendInvitation(meeting, participant) {
    const forceResend = participant.emailStatus === 'accepted';
    if (forceResend && !window.confirm(`Send a fresh meeting invitation to ${participant.email}?`)) return;
    setResendingParticipantId(Number(participant.id));
    try {
      const result = await api(`/meetings/${meeting.id}/invitations/${participant.id}/resend`, {
        method: 'POST',
        body: JSON.stringify({ forceResend })
      });
      const details = await api(`/meetings/${meeting.id}`);
      setParticipantView({
        meeting,
        participants: details.participants || [],
        deliveryNotice: result.message
      });
      const emailFailed = (result.deliveryResults || []).some((delivery) => delivery.status === 'failed');
      notify({
        type: emailFailed ? 'warning' : 'success',
        title: emailFailed ? 'Invitation email failed' : 'Invitation email submitted',
        message: result.message,
        module: 'Meetings',
        recommendedAction: emailFailed ? 'Correct the provider configuration and retry the email.' : ''
      });
    } catch (exception) {
      setError(exception.message || 'The meeting invitation email could not be resent.');
    } finally {
      setResendingParticipantId(null);
    }
  }

  async function cancelScheduledMeeting(meeting) {
    if (!window.confirm(`Cancel "${meeting.title}" and notify its participants?`)) return;
    try {
      const result = await api(`/meetings/${meeting.id}/cancel`, { method: 'POST' });
      await load();
      const emailFailed = (result.deliveryResults || []).some((delivery) => delivery.status === 'failed');
      notify({
        type: emailFailed ? 'warning' : 'success',
        title: emailFailed ? 'Meeting cancelled; some emails failed' : 'Meeting cancelled',
        message: result.message,
        module: 'Meetings',
        recommendedAction: emailFailed ? 'Cancellation is saved in the portal. Check email configuration and retry as needed.' : ''
      });
      if (emailFailed) {
        setError(result.message || 'Meeting cancelled, but some cancellation emails failed.');
      }
    } catch (exception) {
      setError(exception.message || 'The meeting could not be cancelled.');
    }
  }

  async function deleteMeeting() {
    if (!deleteCandidate) return;
    const meeting = deleteCandidate;
    setDeletingMeetingId(Number(meeting.id));
    setActionNotice(null);
    try {
      const result = await api(`/meetings/${meeting.id}`, { method: 'DELETE' });
      setDeleteCandidate(null);
      setMeetings((current) => current.filter((entry) => Number(entry.id) !== Number(meeting.id)));
      const cleanupIncomplete = result.roomCleanup?.cleanupComplete === false;
      const message = cleanupIncomplete
        ? `${result.message || 'Meeting deleted successfully.'} Connected participants may need to refresh.`
        : result.message || 'Meeting deleted successfully.';
      setActionNotice({ type: cleanupIncomplete ? 'warning' : 'success', message });
      notify({
        type: cleanupIncomplete ? 'warning' : 'success',
        title: 'Meeting deleted',
        message,
        module: 'Meetings'
      });
    } catch (exception) {
      setDeleteCandidate(null);
      setActionNotice({
        type: 'error',
        message: exception.message || 'The meeting could not be deleted. Please try again.'
      });
    } finally {
      setDeletingMeetingId(null);
    }
  }

  async function startInstant() {
    const meeting = await api('/meetings', {
      method: 'POST',
      body: JSON.stringify({ title: 'Instant Procurement Meeting', description: 'Instant internal meeting', durationMinutes: 60, participantIds: [] })
    });
    await api(`/meetings/${meeting.meeting.id}/start`, { method: 'POST' });
    await openMeeting(meeting.meeting.id);
  }

  function updateParticipant(userId, values) {
    const id = Number(userId);
    setDetail((current) => {
      if (!current) return current;
      const exists = current.participants.some((participant) => Number(participant.userId) === id);
      const participants = current.participants.map((participant) => (
        Number(participant.userId) === id ? { ...participant, ...values } : participant
      ));
      return {
        ...current,
        participants: exists
          ? participants
          : [...participants, { id, userId: id, ...values }]
      };
    });
  }

  function emitMeetingSignal(remoteId, values) {
    const socket = socketRef.current;
    const meetingId = Number(activeMeetingRef.current?.id);
    if (!socket?.connected || !meetingId) return;
    socket.emit('meeting-signal', { meetingId, toUserId: Number(remoteId), ...values });
  }

  function currentMediaState() {
    const audioTracks = localStreamRef.current?.getAudioTracks() || [];
    const cameraTracks = localStreamRef.current?.getVideoTracks() || [];
    return {
      muted: !audioTracks.some((track) => track.enabled && track.readyState === 'live'),
      cameraOff: !cameraTracks.some((track) => track.enabled && track.readyState === 'live')
    };
  }

  function publishMediaState() {
    socketRef.current?.emit('meeting-media-state', currentMediaState());
  }

  function requestScreenShareClaim(socket, streamId) {
    return new Promise((resolve) => {
      let completed = false;
      const timer = setTimeout(() => {
        if (completed) return;
        completed = true;
        socket.emit('meeting-screen-share-stop');
        resolve({ success: false, message: 'The meeting did not confirm presentation access in time.' });
      }, 8000);
      socket.emit('meeting-screen-share-start', { streamId }, (result) => {
        if (completed) return;
        completed = true;
        clearTimeout(timer);
        resolve(result || { success: false, message: 'The meeting could not confirm presentation access.' });
      });
    });
  }

  function addScreenTrackToPeer(entry, track, stream) {
    try {
      entry.screenSender = entry.peer.addTrack(track, stream);
      const parameters = entry.screenSender.getParameters();
      if (parameters.encodings?.length) {
        parameters.encodings[0].maxBitrate = 3_500_000;
        parameters.encodings[0].maxFramerate = 15;
        void entry.screenSender.setParameters(parameters).catch((exception) => {
          setShareError(exception.message || 'Screen-share quality settings could not be applied.');
        });
      }
    } catch (exception) {
      setShareError(exception.message || 'The shared screen could not be added to a participant connection.');
    }
  }

  function displayRemoteStream(userId, stream) {
    const id = Number(userId);
    if (!stream) return;
    const screenId = screenShareIdsRef.current.get(id);
    if (screenId && stream.id === screenId) {
      setScreenShares((current) => ({
        ...current,
        [id]: { userId: id, name: participantNamesRef.current.get(id) || 'Participant', stream }
      }));
      const focusKey = `${id}:${screenId}`;
      if (screenShareFocusKeyRef.current !== focusKey) {
        screenShareFocusKeyRef.current = focusKey;
        setPresentationFocus(true);
      }
      return;
    }
    setRemoteStreams((current) => ({ ...current, [id]: stream }));
  }

  function updateScreenShareState(userId, screenSharing, screenStreamId = null, name = '') {
    const id = Number(userId);
    if (id === Number(user.id)) {
      if (!screenSharing) {
        setScreenShares((current) => {
          const next = { ...current };
          delete next[id];
          return next;
        });
      } else if (screenStreamRef.current) {
        setScreenShares((current) => ({
          ...current,
          [id]: { userId: id, name: user.name || 'You', stream: screenStreamRef.current }
        }));
      }
      return;
    }
    participantNamesRef.current.set(id, name || participantNamesRef.current.get(id) || 'Participant');
    const peerEntry = peersRef.current.get(id);
    const received = [...(peerEntry?.remoteStreams?.values() || [])];
    if (!screenSharing || !screenStreamId) {
      screenShareIdsRef.current.delete(id);
      setScreenShares((current) => {
        const next = { ...current };
        delete next[id];
        return next;
      });
      received.forEach((stream) => setRemoteStreams((current) => (
        current[id] ? current : { ...current, [id]: stream }
      )));
      return;
    }

    screenShareIdsRef.current.set(id, screenStreamId);
    const stream = received.find((candidate) => candidate.id === screenStreamId) || null;
    const focusKey = `${id}:${screenStreamId}`;
    if (screenShareFocusKeyRef.current !== focusKey) {
      screenShareFocusKeyRef.current = focusKey;
      setPresentationFocus(true);
    }
    setScreenShares((current) => ({
      ...current,
      [id]: { userId: id, name: participantNamesRef.current.get(id), stream }
    }));
    if (stream) setPresentationFocus(true);
  }

  function peerFor(remoteId) {
    const id = Number(remoteId);
    const existing = peersRef.current.get(id);
    if (existing && existing.peer.signalingState !== 'closed') return existing;

    const peer = new RTCPeerConnection({
      iceServers: iceServers(iceConfigRef.current),
      iceCandidatePoolSize: 1
    });
    const entry = {
      peer,
      stream: new MediaStream(),
      pendingCandidates: [],
      makingOffer: false,
      ignoreOffer: false,
      settingRemoteAnswerPending: false,
      polite: Number(user.id) > id,
      closed: false,
      restartAttempted: false,
      remoteStreams: new Map(),
      screenSender: null
    };
    peersRef.current.set(id, entry);
    setConnectionStates((current) => ({ ...current, [id]: 'connecting' }));
    const timeoutConnection = () => {
      clearTimeout(entry.connectionTimer);
      entry.connectionTimer = setTimeout(() => {
        if (!entry.closed && peer.connectionState !== 'connected') {
          setConnectionStates((current) => ({ ...current, [id]: 'failed' }));
        }
      }, 15000);
    };

    peer.onicecandidate = ({ candidate }) => {
      if (candidate && !entry.closed) emitMeetingSignal(id, { candidate: candidate.toJSON() });
    };
    peer.ontrack = (event) => {
      if (entry.closed) return;
      clearTimeout(entry.connectionTimer);
      clearTimeout(entry.disconnectTimer);
      const stream = event.streams[0] || entry.stream;
      if (!event.streams[0] && !stream.getTracks().some((track) => track.id === event.track.id)) {
        stream.addTrack(event.track);
      }
      entry.remoteStreams.set(stream.id, stream);
      displayRemoteStream(id, stream);
      setConnectionStates((current) => ({ ...current, [id]: 'connected' }));
      event.track.onended = () => {
        if (entry.closed) return;
        if (screenShareIdsRef.current.get(id) === stream.id) {
          setScreenShares((current) => current[id]?.stream?.id === stream.id
            ? { ...current, [id]: { ...current[id], stream: null } }
            : current);
        } else {
          const stillLiveVideo = stream.getVideoTracks().some((track) => track.readyState === 'live');
          if (!stillLiveVideo) {
            setRemoteStreams((current) => {
              if (current[id]?.id !== stream.id) return current;
              const next = { ...current };
              delete next[id];
              return next;
            });
          }
        }
      };
    };
    peer.onconnectionstatechange = () => {
      if (entry.closed) return;
      if (peer.connectionState === 'connected') {
        clearTimeout(entry.connectionTimer);
        clearTimeout(entry.disconnectTimer);
        entry.restartAttempted = false;
      } else if (peer.connectionState === 'connecting') {
        timeoutConnection();
      }
      const status = peer.connectionState === 'disconnected'
        ? 'reconnecting'
        : ['new', 'connecting'].includes(peer.connectionState)
          ? 'connecting'
          : peer.connectionState;
      setConnectionStates((current) => ({ ...current, [id]: status }));
      if (peer.connectionState === 'disconnected') {
        clearTimeout(entry.connectionTimer);
        clearTimeout(entry.disconnectTimer);
        entry.disconnectTimer = setTimeout(() => {
          if (entry.closed || peer.connectionState !== 'disconnected') return;
          setConnectionStates((current) => ({ ...current, [id]: 'failed' }));
          if (entry.restartAttempted) return;
          entry.restartAttempted = true;
          try { peer.restartIce(); }
          catch (exception) { setError(exception.message || 'The meeting connection could not be restarted.'); }
        }, 5000);
      }
      if (peer.connectionState === 'failed') {
        clearTimeout(entry.connectionTimer);
        if (!entry.restartAttempted) {
          entry.restartAttempted = true;
          try { peer.restartIce(); }
          catch (exception) { setError(exception.message || 'The meeting connection could not be restarted.'); }
        }
      }
    };
    timeoutConnection();
    peer.onnegotiationneeded = async () => {
      const socket = socketRef.current;
      if (!socket?.connected || entry.closed) return;
      try {
        entry.makingOffer = true;
        await peer.setLocalDescription();
        emitMeetingSignal(id, { description: peer.localDescription.toJSON() });
      } catch (exception) {
        if (!entry.closed) setError(exception.message || `Could not negotiate media with participant ${id}.`);
      } finally {
        entry.makingOffer = false;
      }
    };

    const stream = localStreamRef.current;
    if (stream) {
      stream.getTracks().forEach((track) => peer.addTrack(track, stream));
    }
    const screenTrack = screenShareActiveRef.current
      ? screenStreamRef.current?.getVideoTracks().find((track) => track.readyState === 'live')
      : null;
    if (screenTrack && screenStreamRef.current) {
      addScreenTrackToPeer(entry, screenTrack, screenStreamRef.current);
    }
    return entry;
  }

  async function handleMeetingSignal(socket, message, meetingId) {
    if (Number(message.meetingId) !== Number(meetingId)
      || Number(message.toUserId) !== Number(user.id)
      || !Number.isInteger(Number(message.fromUserId))) return;

    const remoteId = Number(message.fromUserId);
    if (remoteId === Number(user.id)) return;
    const entry = peerFor(remoteId);
    const { peer } = entry;

    try {
      if (message.description) {
        const description = message.description;
        const readyForOffer = !entry.makingOffer
          && (peer.signalingState === 'stable' || entry.settingRemoteAnswerPending);
        const offerCollision = description.type === 'offer' && !readyForOffer;
        entry.ignoreOffer = !entry.polite && offerCollision;
        if (entry.ignoreOffer) return;

        entry.settingRemoteAnswerPending = description.type === 'answer';
        await peer.setRemoteDescription(description);
        entry.settingRemoteAnswerPending = false;

        for (const candidate of entry.pendingCandidates.splice(0)) {
          await peer.addIceCandidate(candidate);
        }

        if (description.type === 'offer') {
          await peer.setLocalDescription();
          socket.emit('meeting-signal', {
            meetingId,
            toUserId: remoteId,
            description: peer.localDescription.toJSON()
          });
        }
      } else if (message.candidate) {
        if (entry.ignoreOffer) return;
        if (peer.remoteDescription) {
          await peer.addIceCandidate(message.candidate);
        } else {
          entry.pendingCandidates.push(message.candidate);
        }
      }
    } catch (exception) {
      entry.settingRemoteAnswerPending = false;
      if (!entry.ignoreOffer) {
        setError(exception.message || `Signaling with participant ${remoteId} failed.`);
      }
    }
  }

  function applyParticipantRoster(roster = []) {
    const receivedAt = new Date().toISOString();
    const members = new Map(roster
      .filter((participant) => Number(participant.userId) !== Number(user.id))
      .map((participant) => [Number(participant.userId), participant]));
    for (const member of members.values()) {
      participantNamesRef.current.set(Number(member.userId), member.name || 'Participant');
      updateScreenShareState(
        member.userId,
        Boolean(member.screenSharing),
        member.screenStreamId || null,
        member.name
      );
    }
    participantSessionsRef.current = new Map([...members.values()]
      .filter((participant) => participant.sessionId)
      .map((participant) => [Number(participant.userId), participant.sessionId]));

    setDetail((current) => {
      if (!current) return current;
      const present = new Set(members.keys());
      const participants = current.participants.map((participant) => {
        const id = Number(participant.userId);
        if (id === Number(user.id)) {
          return { ...participant, joinedAt: participant.joinedAt || receivedAt, leftAt: null, status: 'Joined' };
        }
        const member = members.get(id);
        if (member) return { ...participant, ...member, joinedAt: participant.joinedAt || receivedAt, leftAt: null, status: 'Joined' };
        if (participant.joinedAt && !participant.leftAt) {
          return { ...participant, leftAt: receivedAt, status: 'Left' };
        }
        return participant;
      });
      for (const member of members.values()) {
        if (!participants.some((participant) => Number(participant.userId) === Number(member.userId))) {
          participants.push({ id: Number(member.userId), ...member, joinedAt: receivedAt, leftAt: null, status: 'Joined' });
        }
      }
      return { ...current, participants };
    });

    for (const member of members.values()) peerFor(member.userId);
  }

  function closePeer(remoteId) {
    const id = Number(remoteId);
    const entry = peersRef.current.get(id);
    if (entry) {
      entry.closed = true;
      clearTimeout(entry.connectionTimer);
      clearTimeout(entry.disconnectTimer);
      entry.peer.close();
      peersRef.current.delete(id);
    }
    setRemoteStreams((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
    setConnectionStates((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  }

  function closePeers() {
    [...peersRef.current.keys()].forEach(closePeer);
    peersRef.current.clear();
  }

  async function addLocalTracksToPeers(stream = localStreamRef.current) {
    if (!stream) return;
    const replacementTasks = [];
    peersRef.current.forEach((entry) => {
      const { peer, closed } = entry;
      if (closed) return;
      const tracks = stream.getTracks().filter((track) => track.readyState === 'live');
      tracks.forEach((track) => {
        try {
          const sender = peer.getSenders().find((item) => item !== entry.screenSender && item.track?.kind === track.kind);
          if (sender) {
            if (sender.track !== track) replacementTasks.push(sender.replaceTrack(track));
          } else {
            peer.addTrack(track, stream);
          }
        } catch (exception) {
          setError(exception.message || 'A media track could not be sent to a participant.');
        }
      });
      const screenTrack = screenShareActiveRef.current
        ? screenStreamRef.current?.getVideoTracks().find((track) => track.readyState === 'live')
        : null;
      if (screenTrack && screenStreamRef.current && !entry.screenSender) {
        addScreenTrackToPeer(entry, screenTrack, screenStreamRef.current);
      }
    });
    const results = await Promise.allSettled(replacementTasks);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) setError(failure.reason?.message || 'A media track could not be sent to one or more participants.');
  }

  function reclaimScreenShare(socket, attempt) {
    const stream = screenStreamRef.current;
    const track = stream?.getVideoTracks().find((item) => item.readyState === 'live');
    if (!stream || !track) return;
    void requestScreenShareClaim(socket, stream.id).then((result) => {
      if (attempt !== joinAttemptRef.current || socketRef.current !== socket) return;
      if (!result?.success) {
        setShareError(result?.message || 'Screen sharing could not resume after reconnecting.');
        void stopScreenShare({ notifyServer: false });
        return;
      }
      screenShareActiveRef.current = true;
      setSharing(true);
      setScreenShares((current) => ({
        ...current,
        [Number(user.id)]: { userId: Number(user.id), name: user.name || 'You', stream }
      }));
      void addLocalTracksToPeers();
      publishMediaState();
    });
  }

  async function loadMediaDevices(attempt) {
    try {
      const available = await navigator.mediaDevices.enumerateDevices();
      if (attempt !== joinAttemptRef.current) return;
      setDevices({
        audio: available.filter((device) => device.kind === 'audioinput'),
        video: available.filter((device) => device.kind === 'videoinput')
      });
    } catch {
      if (attempt === joinAttemptRef.current) {
        setDevices({ audio: [], video: [] });
        setError('The available microphone and camera devices could not be listed.');
      }
    }
  }

  async function acquireLocalMedia(id, audioOnly, attempt, cameraOnly = false) {
    if (attempt !== joinAttemptRef.current || Number(activeMeetingRef.current?.id) !== Number(id)) return;
    setMediaStatus(cameraOnly ? 'requesting-camera' : audioOnly ? 'requesting-audio' : 'requesting');
    setError('');
    let requestedStream;
    const audioConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true
    };
    try {
      requestedStream = await navigator.mediaDevices.getUserMedia({
        audio: cameraOnly ? false : audioConstraints,
        video: audioOnly ? false : videoConstraints()
      });
    } catch (mediaException) {
      if (attempt !== joinAttemptRef.current) return;
      if (!audioOnly && !cameraOnly) {
        try {
          requestedStream = await navigator.mediaDevices.getUserMedia({
            audio: audioConstraints,
            video: false
          });
          setError('Camera access is unavailable. You joined with audio; retry the camera when ready.');
        } catch (audioException) {
          try {
            requestedStream = await navigator.mediaDevices.getUserMedia({
              audio: false,
              video: videoConstraints()
            });
            cameraOnly = true;
            setError('Microphone access is unavailable. You joined with video; retry the microphone when ready.');
          } catch {
            setMediaStatus('unavailable');
            setError(`Camera and microphone could not be started: ${mediaException.message || audioException.message}. Retry media access or join audio-only.`);
            return;
          }
        }
      } else {
        setMediaStatus(localStreamRef.current?.getAudioTracks().length ? 'audio-only' : 'unavailable');
        setError(`${cameraOnly ? 'Camera' : 'Media'} access failed: ${mediaException.message || 'permission was not granted'}. You can retry when ready.`);
        return;
      }
    }

    if (attempt !== joinAttemptRef.current || Number(activeMeetingRef.current?.id) !== Number(id)) {
      requestedStream?.getTracks().forEach((track) => track.stop());
      return;
    }

    if (cameraOnly || audioOnly) {
      const kind = cameraOnly ? 'video' : 'audio';
      const newTrack = requestedStream.getTracks().find((track) => track.kind === kind);
      if (!newTrack) {
        requestedStream.getTracks().forEach((track) => track.stop());
        setMediaStatus(localStreamRef.current?.getTracks().length ? 'audio-only' : 'unavailable');
        setError(`The ${kind === 'video' ? 'camera' : 'microphone'} did not provide a media track. Check the device and retry.`);
        return;
      }
      const current = localStreamRef.current || new MediaStream();
      current.getTracks().filter((track) => track.kind === kind).forEach((track) => {
        current.removeTrack(track);
        track.stop();
      });
      current.addTrack(newTrack);
      localStreamRef.current = current;
      setLocalStream(current);
    } else {
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      localStreamRef.current = requestedStream;
      setLocalStream(requestedStream);
    }

    const availableTracks = localStreamRef.current?.getTracks() || [];
    const hasVideoTrack = availableTracks.some((track) => track.kind === 'video' && track.readyState === 'live');
    const hasAudioTrack = availableTracks.some((track) => track.kind === 'audio' && track.readyState === 'live');
    setCamera(hasVideoTrack && availableTracks.some((track) => track.kind === 'video' && track.enabled));
    setMuted(!hasAudioTrack || !availableTracks.some((track) => track.kind === 'audio' && track.enabled));
    setMediaStatus(hasVideoTrack && hasAudioTrack ? 'ready' : hasAudioTrack ? 'audio-only' : hasVideoTrack ? 'video-only' : 'unavailable');
    void loadMediaDevices(attempt);
    void addLocalTracksToPeers();
    publishMediaState();
  }

  function retryConnection(remoteId) {
    if (!socketRef.current?.connected) {
      setConnectionError('The meeting signaling server is reconnecting. Retry once it is connected.');
      return;
    }
    closePeer(remoteId);
    peerFor(remoteId);
  }

  function retryMeetingConnections() {
    const socket = socketRef.current;
    if (!socket?.connected || signalingStatus === 'failed') {
      if (socket?.connected) socket.disconnect();
      socket?.connect();
      setSignalingStatus('reconnecting');
      return;
    }
    const remoteIds = (detail?.participants || [])
      .filter((participant) => Number(participant.userId) !== Number(user.id)
        && participant.joinedAt && !participant.leftAt)
      .map((participant) => Number(participant.userId));
    remoteIds.forEach(retryConnection);
  }

  function retryMedia() {
    if (!activeMeetingRef.current) return;
    const hasAudio = Boolean(localStreamRef.current?.getAudioTracks().length);
    const hasVideo = Boolean(localStreamRef.current?.getVideoTracks().length);
    const cameraOnly = hasAudio && !hasVideo;
    const audioOnly = hasVideo && !hasAudio;
    void acquireLocalMedia(
      activeMeetingRef.current.id,
      audioOnly,
      joinAttemptRef.current,
      cameraOnly
    );
  }

  async function openMeeting(id, { audioOnly = false } = {}) {
    if (joiningRef.current || Number(activeMeetingRef.current?.id) === Number(id)) return;
    joiningRef.current = true;
    setError('');
    setConnectionError('');
    let joined = false;
    try {
      if (activeMeetingRef.current) cleanup();
      await api(`/meetings/${id}/join`, { method: 'POST' });
      joined = true;
      const result = await api(`/meetings/${id}`);
      const attempt = ++joinAttemptRef.current;
      localStreamRef.current = null;
      setLocalStream(null);
      activeMeetingRef.current = result.meeting;
      setActiveMeeting(result.meeting);
      setDetail(result);
      setChat(result.chat || []);
      setCamera(false);
      setMuted(true);
      setSharing(false);
      setScreenStream(null);
      setScreenShares({});
      setPresentationFocus(true);
      setShareError('');
      setMediaStatus(audioOnly ? 'requesting-audio' : 'requesting');
      setSignalingStatus('connecting');
      setRemoteStreams({});
      setConnectionStates({});

      void acquireLocalMedia(id, audioOnly, attempt);
      void loadMediaDevices(attempt);
      const socketUrl = (import.meta.env?.VITE_SOCKET_URL || '').replace(/\/$/, '') || window.location.origin;
      const socket = io(socketUrl, {
        auth: { token: localStorage.getItem('pims-token') },
        transports: ['websocket', 'polling']
      });
      socketRef.current = socket;
      socket.on('connect', () => {
        if (attempt !== joinAttemptRef.current) return;
        setSignalingStatus('connecting');
        screenShareActiveRef.current = false;
        const localState = currentMediaState();
        socket.emit('join-meeting', { meetingId: id, ...localState }, async (resultMessage) => {
          if (attempt !== joinAttemptRef.current) return;
          if (!resultMessage?.success) {
            let message = resultMessage?.message || 'Could not join the meeting media room.';
            try {
              await api(`/meetings/${id}/leave`, { method: 'POST' });
            } catch (exception) {
              message = `${message} Attendance cleanup failed: ${exception.message}`;
            }
            cleanup();
            setActiveMeeting(null);
            setDetail(null);
            setLocalStream(null);
            setRemoteStreams({});
            setConnectionStates({});
            setSignalingStatus('failed');
            setError(message);
            return;
          }
          setSignalingStatus('connected');
          setConnectionError('');
          applyParticipantRoster(resultMessage.participants);
          reclaimScreenShare(socket, attempt);
        });
      });
      socket.on('disconnect', () => {
        if (attempt !== joinAttemptRef.current || Number(activeMeetingRef.current?.id) !== Number(id)) return;
        screenShareActiveRef.current = false;
        setSignalingStatus('reconnecting');
        closePeers();
        setConnectionError('Meeting connection interrupted. Reconnecting…');
      });
      socket.on('connect_error', (exception) => {
        if (attempt !== joinAttemptRef.current) return;
        setSignalingStatus('reconnecting');
        setConnectionError(exception.message || 'Could not connect to meeting signaling.');
      });
      socket.on('conference-access-revoked', () => {
        if (attempt !== joinAttemptRef.current) return;
        cleanup();
        setActiveMeeting(null);
        setDetail(null);
        setLocalStream(null);
        setRemoteStreams({});
        setConnectionStates({});
        setSignalingStatus('failed');
        setError('Your Internal Video & Audio Conferencing permission has been revoked.');
      });
      socket.io.on('reconnect_attempt', () => {
        if (attempt === joinAttemptRef.current) setSignalingStatus('reconnecting');
      });
      socket.io.on('reconnect_failed', () => {
        if (attempt !== joinAttemptRef.current) return;
        setSignalingStatus('failed');
        setConnectionError('Meeting signaling could not reconnect. Retry the connection.');
      });
      socket.on('participant-joined', (participant) => {
        if (attempt !== joinAttemptRef.current || Number(participant.meetingId) !== Number(id)
          || Number(participant.userId) === Number(user.id)) return;
        const participantId = Number(participant.userId);
        participantSessionsRef.current.set(participantId, participant.sessionId);
        participantNamesRef.current.set(participantId, participant.name || 'Participant');
        updateScreenShareState(participantId, participant.screenSharing, participant.screenStreamId, participant.name);
        updateParticipant(participant.userId, {
          ...participant,
          joinedAt: new Date().toISOString(),
          leftAt: null,
          status: 'Joined'
        });
        peerFor(participant.userId);
      });
      socket.on('participant-left', ({ meetingId, userId, sessionId }) => {
        if (attempt !== joinAttemptRef.current || Number(meetingId) !== Number(id) || Number(userId) === Number(user.id)) return;
        const participantId = Number(userId);
        const currentSessionId = participantSessionsRef.current.get(participantId);
        if (currentSessionId && sessionId && currentSessionId !== sessionId) return;
        participantSessionsRef.current.delete(participantId);
        participantNamesRef.current.delete(participantId);
        screenShareIdsRef.current.delete(participantId);
        setScreenShares((current) => {
          const next = { ...current };
          delete next[participantId];
          return next;
        });
        closePeer(userId);
        updateParticipant(userId, { leftAt: new Date().toISOString(), status: 'Left' });
      });
      socket.on('meeting-media-state', (participant) => {
        if (attempt !== joinAttemptRef.current || Number(participant.meetingId) !== Number(id)) return;
        updateScreenShareState(
          participant.userId,
          Boolean(participant.screenSharing),
          participant.screenStreamId || null
        );
        updateParticipant(participant.userId, {
          muted: Boolean(participant.muted),
          cameraOff: Boolean(participant.cameraOff),
          screenSharing: Boolean(participant.screenSharing)
        });
      });
      socket.on('meeting-screen-share-revoked', ({ meetingId }) => {
        if (attempt !== joinAttemptRef.current || Number(meetingId) !== Number(id)
          || !screenStreamRef.current) return;
        void stopScreenShare({ notifyServer: false });
        setShareError('The organizer stopped your screen sharing.');
      });
      socket.on('meeting-signal', (message) => {
        if (attempt !== joinAttemptRef.current) return;
        void handleMeetingSignal(socket, message, id);
      });
      socket.on('meeting-chat', (message) => {
        if (attempt === joinAttemptRef.current) setChat((current) => [...current, message].slice(-500));
      });
      socket.on('meeting-ended', ({ status }) => {
        if (attempt !== joinAttemptRef.current) return;
        cleanup();
        setActiveMeeting(null);
        setDetail(null);
        setLocalStream(null);
        setRemoteStreams({});
        setConnectionStates({});
        const message = status === 'deleted'
          ? 'The meeting organizer deleted this meeting.'
          : status === 'cancelled' ? 'This meeting was cancelled.' : 'This meeting has ended.';
        void load().then(() => setError(message));
      });
      socket.on('meeting-removed', ({ meetingId }) => {
        if (attempt !== joinAttemptRef.current || Number(meetingId) !== Number(id)) return;
        cleanup();
        setActiveMeeting(null);
        setDetail(null);
        setLocalStream(null);
        setRemoteStreams({});
        setConnectionStates({});
        void load().then(() => setError('The meeting organizer removed you from this meeting.'));
      });
      socket.on('meeting-session-replaced', ({ meetingId }) => {
        if (attempt !== joinAttemptRef.current || Number(meetingId) !== Number(id)) return;
        cleanup();
        setActiveMeeting(null);
        setDetail(null);
        setLocalStream(null);
        setRemoteStreams({});
        setConnectionStates({});
        setError('This meeting was opened in another session for your account.');
      });
    } catch (exception) {
      if (joined) {
        try { await api(`/meetings/${id}/leave`, { method: 'POST' }); }
        catch (leaveError) {
          setError(`${exception.message || 'Unable to join the meeting.'} Meeting attendance cleanup failed: ${leaveError.message}`);
          joiningRef.current = false;
          return;
        }
      }
      cleanup();
      setActiveMeeting(null);
      setDetail(null);
      setLocalStream(null);
      setMediaStatus('idle');
      setSignalingStatus('idle');
      setRemoteStreams({});
      setConnectionStates({});
      if (exception.status === 409) {
        try {
          const result = await api(`/meetings/${id}`);
          if (['invited', 'declined'].includes(result.meeting?.myInvitationStatus)) {
            setInvitation({
              meeting: {
                id: result.meeting.id,
                title: result.meeting.title,
                description: result.meeting.description,
                scheduledStart: result.meeting.scheduled_start,
                durationMinutes: result.meeting.duration_minutes,
                organizerName: result.meeting.organizerName,
                procurementLabel: result.meeting.procurement_label,
                status: result.meeting.status
              },
              invitationStatus: result.meeting.myInvitationStatus
            });
            joiningRef.current = false;
            return;
          }
        } catch (detailError) {
          setError(detailError.message || 'Meeting details could not be loaded.');
          joiningRef.current = false;
          return;
        }
      }
      setError(exception.message || 'Unable to join the meeting.');
    } finally {
      joiningRef.current = false;
    }
  }

  async function toggleMute() {
    const nextMuted = !muted;
    localStreamRef.current?.getAudioTracks().forEach((track) => { track.enabled = !nextMuted; });
    setMuted(nextMuted);
    publishMediaState();
  }

  async function toggleCamera() {
    const enabled = !camera;
    let track = localStreamRef.current?.getVideoTracks()[0];
    if (enabled && !track) {
      try {
        const cameraStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(), audio: false });
        track = cameraStream.getVideoTracks()[0];
        if (!track) throw new Error('No camera track was provided by the selected device.');
        localStreamRef.current.addTrack(track);
        peersRef.current.forEach((entry) => {
          if (entry.closed) return;
          const sender = entry.peer.getSenders().find((item) => item !== entry.screenSender && item.track?.kind === 'video');
          if (sender) void sender.replaceTrack(track).catch((exception) => setError(exception.message || 'Camera could not be restored to the meeting.'));
          else entry.peer.addTrack(track, localStreamRef.current);
        });
      } catch (exception) {
        setError(exception.message || 'Camera access could not be enabled.');
        return;
      }
    }
    if (track) track.enabled = enabled;
    setCamera(enabled);
    publishMediaState();
  }

  async function stopScreenShare({ notifyServer = true } = {}) {
    if (screenShareStoppingRef.current || !screenStreamRef.current) return;
    screenShareStoppingRef.current = true;
    screenShareActiveRef.current = false;
    const stream = screenStreamRef.current;
    screenStreamRef.current = null;
    stream.getTracks().forEach((track) => {
      track.onended = null;
      track.stop();
    });

    peersRef.current.forEach((entry) => {
      if (!entry.screenSender) return;
      try {
        entry.peer.removeTrack(entry.screenSender);
        entry.screenSender = null;
      } catch (exception) {
        setShareError(exception.message || 'The shared screen track could not be removed.');
      }
    });
    if (notifyServer && socketRef.current?.connected) {
      socketRef.current.emit('meeting-screen-share-stop', (result) => {
        if (result?.success === false) setShareError('The meeting server could not confirm that screen sharing stopped.');
      });
    }
    setScreenStream(null);
    setScreenShares((current) => {
      const next = { ...current };
      delete next[Number(user.id)];
      return next;
    });
    setSharing(false);
    setPresentationFocus(false);
    setShareError('');
    publishMediaState();
    screenShareStoppingRef.current = false;
  }

  function revokeParticipantScreenShare(userId) {
    const socket = socketRef.current;
    if (!socket?.connected || !activeMeetingRef.current) {
      setShareError('The meeting connection is unavailable; presentation permissions could not be changed.');
      return;
    }
    socket.emit('meeting-screen-share-revoke', { userId: Number(userId) }, (result) => {
      if (!result?.success) setShareError(result?.message || 'The active presentation could not be stopped.');
    });
  }

  async function toggleScreenShare() {
    if (sharing) {
      await stopScreenShare();
      return;
    }
    if (startingScreenShare) return;
    setShareError('');
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setShareError('This browser does not support screen sharing. Use a current desktop version of Chrome, Edge, or Firefox.');
      return;
    }
    if (!socketRef.current?.connected) {
      setShareError('Connect to the meeting before sharing your screen.');
      return;
    }

    setStartingScreenShare(true);
    let stream;
    try {
      // Invoke the native picker directly from the click handler. The browser
      // controls whether tabs, windows or physical displays can be selected.
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 15, max: 30 } },
        audio: false,
        preferCurrentTab: false,
        selfBrowserSurface: 'include',
        surfaceSwitching: 'include',
        monitorTypeSurfaces: 'include'
      });
      const track = stream.getVideoTracks()[0];
      if (!track) throw new Error('The selected sharing source did not provide a video track.');
      track.contentHint = 'detail';
      if (!socketRef.current?.connected) {
        stream.getTracks().forEach((item) => item.stop());
        setShareError('The meeting connection was interrupted before the screen could be shared.');
        return;
      }
      const started = await requestScreenShareClaim(socketRef.current, stream.id);
      if (!started.success) {
        stream.getTracks().forEach((item) => item.stop());
        setShareError(started.message || 'Another participant is already sharing. Ask them to stop before presenting.');
        return;
      }
      if (track.readyState !== 'live') {
        socketRef.current?.emit('meeting-screen-share-stop');
        stream.getTracks().forEach((item) => item.stop());
        setShareError('The selected sharing source ended before it could be published. Choose a source and retry.');
        return;
      }

      screenStreamRef.current = stream;
      screenShareActiveRef.current = true;
      setScreenStream(stream);
      setSharing(true);
      setPresentationFocus(true);
      setScreenShares((current) => ({
        ...current,
        [Number(user.id)]: { userId: Number(user.id), name: user.name || 'You', stream }
      }));
      track.onended = () => { void stopScreenShare(); };
      peersRef.current.forEach((entry) => {
        if (entry.closed || entry.screenSender) return;
        addScreenTrackToPeer(entry, track, stream);
      });
      publishMediaState();
    } catch (exception) {
      stream?.getTracks().forEach((track) => {
        track.onended = null;
        track.stop();
      });
      setShareError(exception.message || 'Screen sharing could not be started.');
    } finally {
      setStartingScreenShare(false);
    }
  }

  async function changeDevice(kind, deviceId) {
    if (!deviceId) return;
    let stream;
    try {
      const constraints = kind === 'audio'
        ? { audio: { deviceId: { exact: deviceId } }, video: false }
        : { video: videoConstraints(deviceId), audio: false };
      stream = await navigator.mediaDevices.getUserMedia(constraints);
      const track = kind === 'audio' ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
      if (!track) throw new Error(`The selected ${kind === 'audio' ? 'microphone' : 'camera'} did not provide a media track.`);
      const oldTrack = kind === 'audio' ? localStreamRef.current?.getAudioTracks()[0] : localStreamRef.current?.getVideoTracks()[0];
      track.enabled = oldTrack ? oldTrack.enabled : kind === 'audio' || camera;
      await Promise.all([...peersRef.current.values()].map(async (entry) => {
        const sender = entry.peer.getSenders().find((item) => item !== entry.screenSender && item.track?.kind === track.kind);
        if (sender) await sender.replaceTrack(track);
        else if (localStreamRef.current) entry.peer.addTrack(track, localStreamRef.current);
      }));
      if (oldTrack) {
        localStreamRef.current.removeTrack(oldTrack);
        oldTrack.stop();
      }
      localStreamRef.current?.addTrack(track);
      if (kind === 'audio') setMuted(!track.enabled);
      else setCamera(track.enabled);
      publishMediaState();
    } catch (exception) {
      stream?.getTracks().forEach((track) => track.stop());
      setError(exception.message || 'The selected media device could not be enabled.');
    }
  }

  async function sendChat() {
    const body = chatBody.trim();
    if (!body || !activeMeeting) return;
    await api(`/meetings/${activeMeeting.id}/chat`, {
      method: 'POST',
      body: JSON.stringify({ body, procurementReference: activeMeeting.procurement_label || '' })
    });
    setChatBody('');
  }

  async function leaveMeeting() {
    if (activeMeeting) await api(`/meetings/${activeMeeting.id}/leave`, { method: 'POST' });
    cleanup();
    setActiveMeeting(null);
    setDetail(null);
    setLocalStream(null);
    setMediaStatus('idle');
    setSignalingStatus('idle');
    setRemoteStreams({});
    await load();
  }

  async function endMeeting() {
    if (!activeMeeting) return;
    await api(`/meetings/${activeMeeting.id}/end`, { method: 'POST' });
    await leaveMeeting();
  }

  async function copyInvite() {
    if (!activeMeeting) return;
    const link = `${window.location.origin}${window.location.pathname}#/admin/Internal%20Video%20%26%20Audio%20Conferencing?meeting=${activeMeeting.id}`;
    await navigator.clipboard.writeText(link);
  }

  if (activeMeeting) {
    const isOrganizer = Number(detail?.meeting?.organizer_id) === Number(user.id);
    const joinedParticipants = (detail?.participants || []).filter((participant) =>
      Number(participant.userId) !== Number(user.id) && participant.joinedAt && !participant.leftAt
    );
    const activeScreenShare = sharing && screenStream
      ? { userId: Number(user.id), name: user.name || 'You', stream: screenStream }
      : Object.values(screenShares).find((share) => Number(share.userId) !== Number(user.id)) || null;
    const hasFailedPeer = joinedParticipants.some((participant) => connectionStates[participant.userId] === 'failed');
    const tileCount = joinedParticipants.length + 1;
    const gridColumns = viewportWidth < 640 ? 1 : Math.ceil(Math.sqrt(tileCount));
    return <div ref={meetingContainerRef} className="grid min-h-[680px] overflow-hidden rounded-2xl border border-brand bg-black lg:grid-cols-[minmax(0,1fr)_320px]">
      <div className="flex min-h-[500px] flex-col">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-brand bg-white px-4 py-2 text-xs text-black" role="status" aria-live="polite">
          <div>
            <span className="font-bold">Meeting: </span>
            {signalingStatus === 'connected' ? 'Connected' : signalingStatus === 'failed' ? 'Connection failed' : signalingStatus === 'reconnecting' ? 'Reconnecting…' : 'Connecting to meeting…'}
            <span className="mx-2">·</span>
            <span className="font-bold">Media: </span>
            {mediaStatus === 'ready' ? 'Camera and microphone ready' : mediaStatus === 'audio-only' ? 'Audio only; camera unavailable or off' : mediaStatus === 'video-only' ? 'Video ready; microphone unavailable' : mediaStatus === 'unavailable' ? 'Camera and microphone unavailable' : mediaStatus === 'requesting-audio' ? 'Waiting for microphone permission…' : mediaStatus === 'requesting-camera' ? 'Waiting for camera permission…' : 'Waiting for camera and microphone permission…'}
          </div>
          {['unavailable', 'audio-only', 'video-only'].includes(mediaStatus) && <button type="button" onClick={retryMedia} className="rounded-lg border border-brand px-3 py-1.5 font-bold hover:bg-accent-tint">
            {mediaStatus === 'audio-only' ? 'Retry camera' : mediaStatus === 'video-only' ? 'Retry microphone' : 'Retry media'}
          </button>}
          {(signalingStatus === 'failed' || hasFailedPeer) && <button type="button" onClick={retryMeetingConnections} className="rounded-lg border border-brand bg-brand px-3 py-1.5 font-bold hover:bg-accent-tint">Retry connection</button>}
          {error && <span role="alert" className="basis-full text-black">{error}</span>}
          {connectionError && <span role="alert" className="basis-full text-black">{connectionError}</span>}
          {(signalingStatus === 'failed' || hasFailedPeer) && !iceConfig.turnUrls?.length
            && <span className="basis-full text-black">No TURN server is configured. Some networks require TURN_URLS, TURN_USERNAME and TURN_PASSWORD to connect.</span>}
          {shareError && <span role="alert" className="basis-full text-black">{shareError}</span>}
        </div>
        {activeScreenShare && presentationFocus && <section ref={screenStageRef} className="m-3 flex min-h-64 flex-1 flex-col overflow-hidden rounded-xl border border-brand bg-black" aria-label="Currently shared screen">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-brand bg-white px-3 py-2 text-xs text-black">
            <span className="font-bold">Currently Sharing: {activeScreenShare.name}</span>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => setPresentationFocus(false)} className="rounded-lg border border-brand px-3 py-1.5 font-bold hover:bg-accent-tint">Return to Meeting</button>
              <button type="button" onClick={() => {
                const stage = screenStageRef.current;
                if (stage?.requestFullscreen) void stage.requestFullscreen().catch(() => setShareError('Full screen is unavailable in this browser window.'));
              }} className="rounded-lg border border-brand px-3 py-1.5 font-bold hover:bg-accent-tint">Full Screen</button>
              {sharing && <button type="button" onClick={() => void stopScreenShare()} className="rounded-lg border border-brand bg-brand px-3 py-1.5 font-bold hover:bg-accent-tint">Stop Sharing</button>}
            </div>
          </div>
          {activeScreenShare.stream
            ? <ScreenShareStage stream={activeScreenShare.stream} presenterName={activeScreenShare.name} />
            : <div className="grid min-h-60 flex-1 place-items-center text-sm text-black">Connecting to {activeScreenShare.name}'s shared screen…</div>}
        </section>}
        <div
          className={activeScreenShare && presentationFocus
            ? 'flex gap-3 overflow-x-auto p-3'
            : 'grid flex-1 content-center gap-3 p-3'}
          style={activeScreenShare && presentationFocus ? undefined : { gridTemplateColumns: `repeat(${gridColumns}, minmax(0, 1fr))` }}
        >
          <ParticipantTile
            userId={user?.id}
            name={user?.name || 'You'}
            email={user?.email}
            photo={user?.profilePhoto}
            stream={localStream}
            videoEnabled={camera}
            microphoneMuted={muted}
            connectionStatus={mediaStatus}
            local
            compact={Boolean(activeScreenShare && presentationFocus)}
            videoRef={localVideoRef}
          />
          {joinedParticipants.map((participant) => <ParticipantTile
            key={participant.userId}
            userId={participant.userId}
            name={participant.name}
            email={participant.email}
            photo={participant.photo}
            stream={remoteStreams[participant.userId]}
            videoEnabled={!participant.cameraOff}
            microphoneMuted={Boolean(participant.muted)}
            connectionStatus={connectionStates[participant.userId] || (remoteStreams[participant.userId] ? 'connected' : 'connecting')}
            onRetry={() => retryConnection(participant.userId)}
            compact={Boolean(activeScreenShare && presentationFocus)}
          />)}
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2 border-t border-brand bg-black p-3">
          <select aria-label="Microphone" onChange={(event) => void changeDevice('audio', event.target.value)} className="max-w-36 rounded-lg border border-brand bg-white px-2 py-2 text-xs text-black">
            {devices.audio.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Microphone ${index + 1}`}</option>)}
          </select>
          <select aria-label="Camera" onChange={(event) => void changeDevice('video', event.target.value)} className="max-w-36 rounded-lg border border-brand bg-white px-2 py-2 text-xs text-black">
            {devices.video.map((device, index) => <option key={device.deviceId} value={device.deviceId}>{device.label || `Camera ${index + 1}`}</option>)}
          </select>
          <button type="button" onClick={() => void toggleMute()} disabled={!localStream?.getAudioTracks().some((track) => track.readyState === 'live')} title={muted ? 'Unmute microphone' : 'Mute microphone'} className="grid h-11 w-11 place-items-center rounded-full border border-brand bg-white text-black hover:bg-accent-tint disabled:opacity-50">{muted ? <MicOff size={18} /> : <Mic size={18} />}</button>
          <button type="button" onClick={() => void toggleCamera()} disabled={['requesting', 'requesting-audio', 'requesting-camera'].includes(mediaStatus)} title={camera ? 'Turn camera off' : 'Turn camera on'} className="grid h-11 w-11 place-items-center rounded-full border border-brand bg-white text-black hover:bg-accent-tint disabled:opacity-50">{camera ? <Video size={18} /> : <VideoOff size={18} />}</button>
          <button type="button" onClick={() => void toggleScreenShare()} disabled={startingScreenShare} title={sharing ? 'Stop sharing screen' : 'Share screen'} className={`inline-flex h-11 items-center gap-2 rounded-full border border-brand bg-white px-4 text-xs font-bold text-black hover:bg-accent-tint disabled:opacity-50 ${sharing ? 'ring-2 ring-accent-focus' : ''}`}>
            <MonitorUp size={18} />{sharing ? 'Stop Sharing' : startingScreenShare ? 'Starting…' : 'Share Screen'}
          </button>
          <label className="flex items-center gap-2 rounded-lg border border-brand bg-white px-3 py-2 text-xs text-black">
            <span className="font-bold">Display Mode</span>
            <select aria-label="Display Mode" value={displayMode} onChange={(event) => setDisplayMode(event.target.value)} className="max-w-40 bg-white text-xs">
              <option value="one">One Screen</option>
              <option value="two">Two Screens (Extended Display)</option>
            </select>
          </label>
          {activeScreenShare && <button type="button" onClick={() => setPresentationFocus((current) => !current)} className="rounded-full border border-brand bg-white px-4 py-3 text-xs font-bold text-black hover:bg-accent-tint">
            {presentationFocus ? 'Show Participants' : 'Focus Shared Content'}
          </button>}
          <button type="button" onClick={() => void copyInvite()} title="Copy invitation link" className="grid h-11 w-11 place-items-center rounded-full border border-brand bg-white text-black hover:bg-accent-tint"><Copy size={18} /></button>
          {isOrganizer && <button type="button" onClick={() => void endMeeting()} className="rounded-full border border-brand bg-white px-4 py-3 text-xs font-bold text-black hover:bg-accent-tint">End meeting</button>}
          <button type="button" onClick={() => void leaveMeeting()} title="Leave meeting" className="grid h-11 w-11 place-items-center rounded-full border border-brand bg-white text-black hover:bg-accent-tint"><PhoneOff size={18} /></button>
        </div>
        <p className="border-t border-brand bg-white px-4 py-2 text-[10px] text-black">
          {displayMode === 'two'
            ? (extendedDisplayAvailable
              ? 'Extended display detected. Keep this meeting on one monitor and choose the other monitor in the browser sharing picker.'
              : window.screen?.isExtended === false
                ? 'A second physical monitor is required for extended display. Connect another display, then choose its screen in the native browser picker.'
                : 'This browser cannot confirm whether a second physical display is connected. The native picker shows the displays available to share.')
            : 'Screen sharing opens your browser’s native picker. Choose a tab, application window, or entire screen; available sources depend on browser and operating-system permissions.'}
        </p>
      </div>
      <aside className="flex min-h-[360px] flex-col border-l border-slate-800 bg-white">
        <div className="border-b border-subtle p-4">
          <p className="text-sm font-bold text-black">{activeMeeting.title}</p>
          {activeMeeting.procurement_label && <p className="mt-1 text-[11px] text-black">Related: {activeMeeting.procurement_label}</p>}
        </div>
        <div className="border-b border-subtle p-3">
          <p className="mb-2 flex items-center gap-2 text-[10px] font-extrabold uppercase text-black"><Users size={13} />Participants</p>
          <div className="space-y-1">
            {(detail?.participants || []).map((participant) => <div key={participant.id} className="flex items-center justify-between gap-2 text-xs">
              <span>{participant.name}</span>
              <span className="flex items-center gap-2 text-[10px] text-black">
                {participant.screenSharing ? 'Sharing' : participant.status}
                {isOrganizer && participant.screenSharing && Number(participant.userId) !== Number(user.id)
                  && <button type="button" onClick={() => revokeParticipantScreenShare(participant.userId)} className="rounded border border-brand px-2 py-1 font-bold hover:bg-accent-tint">Stop presentation</button>}
              </span>
            </div>)}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto p-3">
          {chat.map((message) => <div key={message.id} className="mb-3 rounded-lg border border-subtle p-2">
            <p className="text-[10px] font-bold text-black">{message.senderName || 'Participant'}</p>
            <p className="mt-1 whitespace-pre-wrap text-xs text-black">{message.body}</p>
          </div>)}
        </div>
        <div className="flex gap-2 border-t border-subtle p-3">
          <input value={chatBody} onChange={(event) => setChatBody(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') void sendChat(); }} className="field min-w-0 flex-1" placeholder="Write a message…" />
          <button type="button" onClick={() => void sendChat()} className="grid h-10 w-10 place-items-center rounded-lg bg-brand text-black"><Send size={15} /></button>
        </div>
      </aside>
    </div>;
  }

  if (invitation) {
    return <div className="mx-auto max-w-xl rounded-2xl border border-brand bg-white p-6">
      <p className="text-xs font-bold uppercase text-black">Internal meeting invitation</p>
      <h2 className="mt-2 text-xl font-extrabold">{invitation.meeting.title}</h2>
      <p className="mt-2 whitespace-pre-wrap text-sm text-black">{invitation.meeting.description || 'No agenda provided.'}</p>
      <p className="mt-3 text-xs text-black">Organizer: {invitation.meeting.organizerName}</p>
      <p className="mt-1 text-xs text-black">{invitation.meeting.scheduledStart ? new Date(invitation.meeting.scheduledStart).toLocaleString() : 'Immediate meeting'} · {invitation.meeting.durationMinutes} minutes</p>
      {invitation.meeting.procurementLabel && <p className="mt-1 text-xs text-black">Related: {invitation.meeting.procurementLabel}</p>}
      <p className="mt-3 text-xs text-black">Signed in as {user?.email}. Only the invited registered account can respond or join.</p>
      <p className="mt-3 text-xs font-bold text-black">Your response: {invitation.invitationStatus === 'invited' ? 'Pending' : invitation.invitationStatus}</p>
      <div className="mt-5 flex flex-wrap gap-2">
        <button type="button" onClick={() => void respondToInvitation(invitation.meeting.id, 'accepted')} disabled={['ended', 'cancelled'].includes(invitation.meeting.status) || invitation.invitationStatus === 'accepted'} className="inline-flex items-center gap-2 rounded-lg border border-brand bg-brand px-4 py-2 text-xs font-bold disabled:opacity-50"><Check size={14} />Accept invitation</button>
        <button type="button" onClick={() => void respondToInvitation(invitation.meeting.id, 'declined')} disabled={['ended', 'cancelled'].includes(invitation.meeting.status) || invitation.invitationStatus === 'declined'} className="inline-flex items-center gap-2 rounded-lg border border-brand px-4 py-2 text-xs font-bold disabled:opacity-50"><X size={14} />Decline</button>
        {invitation.invitationStatus === 'accepted' && ['scheduled', 'ongoing'].includes(invitation.meeting.status) && <>
          <button type="button" onClick={() => void openMeeting(invitation.meeting.id)} className="rounded-lg border border-brand bg-brand px-4 py-2 text-xs font-bold">Join with video</button>
          <button type="button" onClick={() => void openMeeting(invitation.meeting.id, { audioOnly: true })} className="rounded-lg border border-brand px-4 py-2 text-xs font-bold">Join audio only</button>
        </>}
        <button type="button" onClick={() => setInvitation(null)} className="ml-auto rounded-lg px-4 py-2 text-xs font-bold">Back</button>
      </div>
    </div>;
  }

  return <div>
    {error && <div className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-xs font-semibold text-black">{error}</div>}
    {actionNotice && <div role={actionNotice.type === 'error' ? 'alert' : 'status'} className={`mb-4 rounded-lg border px-4 py-3 text-center text-xs font-semibold text-black ${actionNotice.type === 'error' ? 'border-red-300 bg-red-50' : actionNotice.type === 'warning' ? 'border-amber-300 bg-amber-50' : 'border-green-300 bg-green-50'}`}>{actionNotice.message}</div>}
    {canOrganize && emailStatus?.checkError && <div role="status" className="mb-4 rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-xs text-black">{emailStatus.checkError}</div>}
    {canOrganize && emailStatus && !emailStatus.checkError && !emailStatus.smtpConfigured && !emailStatus.googleSendEnabled && <div role="alert" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-black">
      <p className="font-bold">Meeting invitation email is not configured, so emails cannot be delivered.</p>
      {emailStatus.smtpMissing?.length > 0 && <p className="mt-1">SMTP settings missing: {emailStatus.smtpMissing.join(', ')}.</p>}
      {emailStatus.missing?.length > 0 && <p className="mt-1">Google email settings missing: {emailStatus.missing.join(', ')}.</p>}
      <p className="mt-1">Configure an existing provider in the backend environment or Google Email settings, then resend failed invitations.</p>
      <a href="#/admin/Email%20Inbox" className="mt-2 inline-block font-bold underline">Open Email Inbox settings</a>
    </div>}
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div>
        <p className="text-xs text-black">Create, join, and manage secure internal procurement meetings.</p>
      </div>
      {canOrganize && <div className="flex gap-2">
        <button type="button" onClick={() => { setEditingMeeting(null); setForm({ title: '', description: '', scheduledStart: localDateTimeValue(), durationMinutes: 60, procurementType: '', procurementId: '', procurementLabel: '', participantIds: [] }); setScheduleOpen(true); }} className="inline-flex items-center gap-2 rounded-lg border border-brand bg-white px-4 py-2.5 text-xs font-bold hover:bg-accent-tint"><CalendarPlus size={15} />Schedule meeting</button>
        <button type="button" onClick={() => void startInstant()} className="inline-flex items-center gap-2 rounded-lg border border-brand bg-brand px-4 py-2.5 text-xs font-bold text-black"><Plus size={15} />Start instant meeting</button>
      </div>}
    </div>
    {scheduleOpen && <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4" role="dialog" aria-modal="true">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-brand bg-white p-5">
        <h2 className="display-font text-xl font-extrabold">{editingMeeting ? 'Update meeting' : 'Schedule meeting'}</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="sm:col-span-2"><span className="mb-1 block text-[10px] font-bold">Meeting title</span><input className="field" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} /></label>
          <label className="sm:col-span-2"><span className="mb-1 block text-[10px] font-bold">Agenda</span><textarea className="field min-h-24" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} /></label>
          <label><span className="mb-1 block text-[10px] font-bold">Date and time</span><input type="datetime-local" className="field" value={form.scheduledStart} onChange={(event) => setForm({ ...form, scheduledStart: event.target.value })} /></label>
          <label><span className="mb-1 block text-[10px] font-bold">Duration (minutes)</span><input type="number" min="5" max="480" className="field" value={form.durationMinutes} onChange={(event) => setForm({ ...form, durationMinutes: Number(event.target.value) })} /></label>
          <label><span className="mb-1 block text-[10px] font-bold">Procurement reference type</span><select className="field" value={form.procurementType} onChange={(event) => setForm({ ...form, procurementType: event.target.value })}><option value="">Not linked</option><option>Purchase Request</option><option>Purchase Order</option><option>RFQ</option><option>Supplier quotation</option><option>Supplier recommendation</option></select></label>
          <label><span className="mb-1 block text-[10px] font-bold">Reference ID</span><input className="field" value={form.procurementId} onChange={(event) => setForm({ ...form, procurementId: event.target.value })} /></label>
          <label className="sm:col-span-2"><span className="mb-1 block text-[10px] font-bold">Reference label</span><input className="field" value={form.procurementLabel} onChange={(event) => setForm({ ...form, procurementLabel: event.target.value })} placeholder="e.g. PO-2026-001" /></label>
          {!editingMeeting && <div className="sm:col-span-2">
            <label className="mb-1 block text-[10px] font-bold" htmlFor="meeting-participant-search">Search registered participants</label>
            <div className="relative">
              <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-black" />
              <input id="meeting-participant-search" className="field pl-9" value={participantSearch} onChange={(event) => setParticipantSearch(event.target.value)} placeholder="Search by name or registered email" />
            </div>
            <p className="mt-1 text-[10px] text-black">Only active, authorized system accounts can be invited. External email addresses are not accepted.</p>
            <div className="mt-2 max-h-44 overflow-y-auto rounded-lg border border-subtle">
              {users.length ? users.map((participant) => <label key={participant.id} className="flex cursor-pointer items-start gap-2 border-b border-subtle p-2 last:border-b-0">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={form.participantIds.includes(Number(participant.id))}
                  onChange={(event) => setForm((current) => ({
                    ...current,
                    participantIds: event.target.checked
                      ? [...new Set([...current.participantIds, Number(participant.id)])]
                      : current.participantIds.filter((id) => Number(id) !== Number(participant.id))
                  }))}
                />
                <span className="min-w-0 text-xs">
                  <span className="block font-bold">{participant.name}</span>
                  <span className="block text-black">{participant.email}</span>
                  <span className="block text-[10px] text-black">{(participant.roles || []).join(', ')}{participant.department ? ` · ${participant.department}` : ''}</span>
                </span>
              </label>) : <p className="p-3 text-xs text-black">No authorized registered users match this search.</p>}
            </div>
            <p className="mt-2 text-[10px] font-bold">{form.participantIds.length} participant(s) selected</p>
          </div>}
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => { setScheduleOpen(false); setEditingMeeting(null); }} className="rounded-lg border border-brand px-4 py-2 text-xs font-bold">Cancel</button>
          <button type="button" onClick={() => void schedule()} disabled={!form.title.trim() || saving} className="rounded-lg border border-brand bg-brand px-4 py-2 text-xs font-bold disabled:opacity-50">{saving ? 'Saving…' : editingMeeting ? 'Save changes' : 'Create meeting'}</button>
        </div>
      </div>
    </div>}
    {loading ? <p className="py-12 text-center text-xs text-black">Loading meetings…</p> : meetings.length === 0 ? <div className="rounded-2xl border border-brand bg-white p-10 text-center"><Video className="mx-auto text-black" /><p className="mt-3 text-sm font-bold">No meetings scheduled</p></div> :
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {meetings.map((meeting) => <article key={meeting.id} className="rounded-2xl border border-brand bg-white p-4">
          <div className="flex items-start justify-between gap-3"><div><p className="text-sm font-bold">{meeting.title}</p><p className="mt-1 text-[10px] text-black">{meeting.status}</p></div><span className="rounded-full border border-brand px-2 py-1 text-[9px] font-bold">{meeting.participantCount} people</span></div>
          <p className="mt-1 text-[10px] text-black">Your invitation: {meeting.myStatus}</p>
          <p className="mt-3 text-xs text-black">{meeting.description || 'No agenda provided.'}</p>
          <p className="mt-2 text-[11px] text-black">Organizer: {meeting.organizerName}</p>
          {meeting.procurementLabel && <p className="mt-1 text-[11px] font-bold text-black">Related: {meeting.procurementLabel}</p>}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2"><span className="text-[10px] text-black">{meeting.scheduledStart ? new Date(meeting.scheduledStart).toLocaleString() : 'Instant meeting'}</span>
            <div className="flex flex-wrap gap-2">
              {['scheduled', 'ongoing'].includes(meeting.status) && ['invited', 'declined'].includes(meeting.myInvitationStatus) && <button type="button" onClick={() => void respondToInvitation(meeting.id, 'accepted')} className="rounded-lg border border-brand bg-brand px-3 py-2 text-[11px] font-bold">Accept</button>}
              {['scheduled', 'ongoing'].includes(meeting.status) && ['invited', 'declined'].includes(meeting.myInvitationStatus) && <button type="button" onClick={() => void respondToInvitation(meeting.id, 'declined')} className="rounded-lg border border-brand px-3 py-2 text-[11px] font-bold">Decline</button>}
              {['scheduled', 'ongoing'].includes(meeting.status) && meeting.myInvitationStatus === 'accepted' && <>
                <button type="button" onClick={() => void openMeeting(meeting.id)} className="rounded-lg border border-brand bg-brand px-3 py-2 text-[11px] font-bold">Join</button>
                <button type="button" onClick={() => void openMeeting(meeting.id, { audioOnly: true })} className="rounded-lg border border-brand px-3 py-2 text-[11px] font-bold">Audio only</button>
              </>}
            </div>
          </div>
          {Number(meeting.organizerId) === Number(user.id) && <div className="mt-3 flex flex-wrap gap-2 border-t border-subtle pt-3">
            <button type="button" onClick={() => void viewParticipants(meeting)} className="rounded-lg border border-brand px-3 py-2 text-[10px] font-bold">Participant status</button>
            {meeting.status === 'scheduled' && <button type="button" onClick={() => editMeeting(meeting)} className="inline-flex items-center gap-1 rounded-lg border border-brand px-3 py-2 text-[10px] font-bold"><Pencil size={12} />Edit / reschedule</button>}
            {['scheduled', 'ongoing'].includes(meeting.status) && <button type="button" onClick={() => void cancelScheduledMeeting(meeting)} className="rounded-lg border border-brand px-3 py-2 text-[10px] font-bold text-black">Cancel meeting</button>}
            <button type="button" onClick={() => { setActionNotice(null); setDeleteCandidate(meeting); }} disabled={deletingMeetingId === Number(meeting.id)} className="inline-flex items-center gap-1 rounded-lg border border-red-300 px-3 py-2 text-[10px] font-bold text-black hover:bg-red-50 disabled:opacity-50"><Trash2 size={12} />Delete Meeting</button>
          </div>}
          {isAdministrator && Number(meeting.organizerId) !== Number(user.id) && <div className="mt-3 flex flex-wrap gap-2 border-t border-subtle pt-3">
            <button type="button" onClick={() => { setActionNotice(null); setDeleteCandidate(meeting); }} disabled={deletingMeetingId === Number(meeting.id)} className="inline-flex items-center gap-1 rounded-lg border border-red-300 px-3 py-2 text-[10px] font-bold text-black hover:bg-red-50 disabled:opacity-50"><Trash2 size={12} />Delete Meeting</button>
          </div>}
        </article>)}
      </div>}
    {deleteCandidate && <div className="fixed inset-0 z-[60] grid place-items-center bg-black/40 p-4" role="dialog" aria-modal="true" aria-labelledby="delete-meeting-title">
      <div className="w-full max-w-md rounded-2xl border border-brand bg-white p-5 shadow-xl">
        <h2 id="delete-meeting-title" className="text-lg font-extrabold">Delete Meeting?</h2>
        <p className="mt-3 text-sm text-black">Are you sure you want to delete this meeting? This action cannot be undone.</p>
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => setDeleteCandidate(null)} disabled={deletingMeetingId !== null} className="rounded-lg border border-brand px-4 py-2 text-xs font-bold disabled:opacity-50">Cancel</button>
          <button type="button" onClick={() => void deleteMeeting()} disabled={deletingMeetingId === Number(deleteCandidate.id)} className="inline-flex items-center gap-2 rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-xs font-bold text-black disabled:opacity-50"><Trash2 size={14} />{deletingMeetingId === Number(deleteCandidate.id) ? 'Deleting…' : 'Yes, Delete Meeting'}</button>
        </div>
      </div>
    </div>}
    {participantView && <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4" role="dialog" aria-modal="true">
      <div className="w-full max-w-xl rounded-2xl border border-brand bg-white p-5">
        <div className="flex items-start justify-between gap-3">
          <div><h2 className="text-lg font-extrabold">Participant status</h2><p className="mt-1 text-xs text-black">{participantView.meeting.title}</p></div>
          <button type="button" aria-label="Close participants" onClick={() => setParticipantView(null)} className="rounded-lg border border-brand p-2"><X size={15} /></button>
        </div>
        <div className="mt-4 max-h-80 overflow-y-auto">
          {participantView.deliveryNotice && <p role="status" className="mb-2 rounded-lg border border-brand bg-accent-tint p-2 text-xs text-black">{participantView.deliveryNotice}</p>}
          {participantView.participants.map((participant) => <div key={participant.id} className="flex flex-wrap items-center justify-between gap-2 border-b border-subtle py-2 text-xs">
            <span className="min-w-0"><span className="font-bold">{participant.name}</span><span className="ml-2 text-black">{participant.email}</span>
              <span className="block text-[10px] text-black">Invitation: {participant.status} · Portal: {participant.portalNotificationStatus || 'Not available'} · Email: {participant.emailStatus === 'accepted' ? 'Accepted by provider' : participant.emailStatus || 'Not recorded'}</span>
              {participant.emailError && <span className="block text-[10px] text-black">{participant.emailError}</span>}
            </span>
            <div className="flex items-center gap-2">
              <span className="rounded-full border border-brand px-2 py-1 text-[10px] font-bold">{participant.status}</span>
              {Number(participant.userId) !== Number(participantView.meeting.organizerId) && participant.status !== 'Revoked' && ['scheduled', 'ongoing'].includes(participantView.meeting.status) && (['failed', null].includes(participant.emailStatus || null) || (participant.emailStatus === 'accepted' && participant.emailEventType !== 'resent')) && <button type="button" onClick={() => void resendInvitation(participantView.meeting, participant)} disabled={resendingParticipantId === Number(participant.id)} className="rounded-lg border border-brand bg-white px-2 py-1 text-[10px] font-bold text-black disabled:opacity-50">{resendingParticipantId === Number(participant.id) ? 'Sending…' : participant.emailStatus === 'failed' ? 'Retry email' : participant.emailStatus === 'accepted' ? 'Resend invitation' : 'Send invitation email'}</button>}
            </div>
          </div>)}
        </div>
      </div>
    </div>}
  </div>;
}

function ParticipantTile({
  userId, name, email, photo, stream, videoEnabled = true, microphoneMuted = false,
  connectionStatus = 'connecting', local = false, videoRef = null, onRetry, compact = false
}) {
  const remoteVideoRef = useRef(null);
  const remoteAudioRef = useRef(null);
  const [audioBlocked, setAudioBlocked] = useState(false);
  const [videoWaitExpired, setVideoWaitExpired] = useState(false);
  const ref = videoRef || remoteVideoRef;
  useEffect(() => {
    const video = ref.current;
    if (!stream) {
      if (video) video.srcObject = null;
      setAudioBlocked(false);
      return undefined;
    }
    if (!video) return undefined;
    video.srcObject = stream;
  }, [ref, stream]);
  useEffect(() => {
    if (local) return undefined;
    const audio = remoteAudioRef.current;
    if (!audio) return undefined;
    audio.srcObject = stream || null;
    if (!stream) {
      setAudioBlocked(false);
      return undefined;
    }
    let current = true;
    void audio.play().then(() => {
      if (current) setAudioBlocked(false);
    }).catch(() => {
      if (current) setAudioBlocked(true);
    });
    return () => { current = false; };
  }, [stream, local]);
  const hasVideoTrack = Boolean(stream?.getVideoTracks().some((track) => track.readyState === 'live'));
  const showVideo = Boolean(stream && videoEnabled && hasVideoTrack);
  useEffect(() => {
    if (local || !videoEnabled || hasVideoTrack || connectionStatus !== 'connected') {
      setVideoWaitExpired(false);
      return undefined;
    }
    const timeout = setTimeout(() => setVideoWaitExpired(true), 12000);
    return () => clearTimeout(timeout);
  }, [local, videoEnabled, hasVideoTrack, connectionStatus]);
  const displayName = local ? 'You' : (name || email || 'Meeting participant');
  const statusMessage = local
    ? connectionStatus === 'requesting' ? 'Waiting for camera and microphone permission…'
      : connectionStatus === 'requesting-audio' ? 'Waiting for microphone permission…'
        : connectionStatus === 'requesting-camera' ? 'Waiting for camera permission…'
      : connectionStatus === 'unavailable' ? 'Camera unavailable'
        : connectionStatus === 'audio-only' ? 'Audio only'
          : connectionStatus === 'video-only' ? 'Video only; microphone unavailable'
          : !videoEnabled ? 'Camera is off' : ''
    : connectionStatus === 'failed' ? 'Connection failed'
      : connectionStatus === 'reconnecting' || connectionStatus === 'disconnected' ? 'Reconnecting…'
        : connectionStatus === 'connected' ? (hasVideoTrack ? '' : 'Connected · waiting for video…')
          : 'Connecting to participant…';
  async function enableAudio() {
    try {
      await remoteAudioRef.current?.play();
      setAudioBlocked(false);
    } catch {
      setAudioBlocked(true);
    }
  }
  return <div className={`meeting-participant-tile relative flex ${compact ? 'min-h-36 w-56 shrink-0' : 'min-h-60'} items-center justify-center overflow-hidden rounded-xl bg-black ${showVideo ? '' : 'meeting-participant-tile-fallback'}`}>
    {stream && <video
      ref={ref}
      autoPlay
      muted
      playsInline
      className={showVideo ? `h-full w-full object-cover ${compact ? 'min-h-36' : 'min-h-60'}` : 'absolute h-px w-px opacity-0'}
    />}
    {!local && <audio ref={remoteAudioRef} autoPlay className="sr-only" />}
    {!showVideo && <div className="meeting-participant-fallback-content flex flex-col items-center gap-3 px-4 text-center">
      <UserAvatar
        userId={userId}
        name={name}
        photo={photo}
        className="meeting-participant-avatar"
        size={compact ? 'h-12 w-12' : 'h-20 w-20'}
        textSize={compact ? 'text-lg' : 'text-2xl'}
        fallbackClassName="border border-brand bg-accent-tint text-black"
      />
      <span className="text-sm font-bold">{displayName}</span>
      {statusMessage && <span className="text-xs">{statusMessage}</span>}
    </div>}
    <span className={`meeting-participant-tile-label absolute bottom-3 left-3 max-w-[80%] truncate rounded-full px-3 py-1 text-[10px] font-bold ${showVideo ? 'bg-black/70' : 'border border-brand bg-black'}`}>
      {displayName}
      {!local && email && <span className="ml-1 font-normal">· {email}</span>}
    </span>
    <span className="meeting-participant-tile-label absolute right-3 top-3 flex items-center gap-1 rounded-full bg-black/70 px-2 py-1 text-[10px]">
      <span aria-label={microphoneMuted ? 'Microphone muted' : 'Microphone on'} title={microphoneMuted ? 'Microphone muted' : 'Microphone on'}>
        {microphoneMuted ? 'Mic off' : 'Mic on'}
      </span>
      {!videoEnabled && <span aria-label="Camera off" title="Camera off">· Cam off</span>}
      {connectionStatus !== 'connected' && <span title={`Connection ${connectionStatus}`}>· {connectionStatus}</span>}
    </span>
    {audioBlocked && !local && <button type="button" onClick={() => void enableAudio()} className="meeting-participant-tile-label absolute right-3 top-12 rounded-lg border border-brand bg-black px-3 py-2 text-[10px] font-bold">Enable audio</button>}
    {(connectionStatus === 'failed' || videoWaitExpired) && onRetry && <button type="button" onClick={onRetry} className="meeting-participant-tile-label absolute bottom-12 right-3 rounded-lg border border-brand bg-black px-3 py-2 text-[10px] font-bold">Retry connection</button>}
  </div>;
}

function ScreenShareStage({ stream, presenterName }) {
  const videoRef = useRef(null);
  useEffect(() => {
    if (videoRef.current) videoRef.current.srcObject = stream || null;
  }, [stream]);
  return <div className="relative grid min-h-60 flex-1 place-items-center overflow-hidden bg-black">
    <video ref={videoRef} autoPlay muted playsInline className="h-full max-h-[65vh] min-h-60 w-full object-contain" />
    <span className="meeting-participant-tile-label absolute bottom-3 left-3 rounded-full border border-brand bg-black px-3 py-1 text-xs font-bold">
      Currently Sharing · {presenterName}
    </span>
  </div>;
}
