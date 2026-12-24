import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, Check, ChevronRight, Download, Eye, Megaphone, Mic, Paperclip, Send, Square, Trash2
} from 'lucide-react';
import PageCard from '../ui/PageCard.jsx';
import Modal from '../ui/Modal.jsx';
import UserAvatar from '../ui/UserAvatar.jsx';
import {
  EmptyState, ErrorState, LoadingState,
  PageHeader, primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateTimeLabel } from '../../utils/format.js';
import { filesToAttachments, formatFileSize } from '../../utils/attachments.js';

const MESSAGE_ATTACHMENT_ACCEPT = '.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.png,.jpg,.jpeg,.webp,.mp4';
const MAX_MESSAGE_ATTACHMENTS = 5;
const MAX_MESSAGE_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const PAGE_SIZE = 20;
const CONVERSATION_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'unread', label: 'Unread' },
  { key: 'read', label: 'Read' },
  { key: 'sent', label: 'Sent' }
];
const VOICE_RECORDING_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/ogg',
  'audio/mp4'
];

function ConversationRow({ conversation, active, onClick }) {
  const unread = Number(conversation.unreadCount) > 0;
  const messagePreview = unread
    ? 'Unread message—open to read'
    : conversation.lastBody || 'No messages yet';
  return <button type="button" onClick={onClick}
    className={`flex w-full items-center gap-3 border-b border-subtle px-4 py-3 text-left transition ${unread ? 'message-unread' : 'bg-white'} ${active ? 'ring-1 ring-inset ring-brand' : 'hover:bg-hover'}`}>
    <UserAvatar userId={conversation.id} name={conversation.name} photo={conversation.photo}
      size="h-9 w-9" textSize="text-xs" className={active ? 'border border-brand' : 'border border-brand'} />
    <span className="min-w-0 flex-1">
      <span className="flex items-center justify-between gap-2">
        <span className={`truncate text-xs ${unread ? 'font-extrabold' : 'font-normal'} text-black`}>{conversation.name}</span>
        {conversation.lastAt && <span className="shrink-0 text-[10px] text-black">{dateTimeLabel(conversation.lastAt)}</span>}
      </span>
      <span className="mt-1 block truncate text-[11px] text-black">{messagePreview}</span>
      {conversation.lastRequisitionDisplayReference && <span className="mt-1 block text-[10px] font-semibold text-black">Re: {conversation.lastRequisitionDisplayReference}</span>}
    </span>
    {unread && <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full border border-brand bg-white px-1 text-[10px] font-bold text-black">{conversation.unreadCount}</span>}
  </button>;
}

function MessageAttachments({ attachments, onPreview, onDownload, onError }) {
  return <ul className="space-y-2">
    {attachments.map((attachment) => <li key={attachment.id}
      className="flex items-center gap-2 rounded-lg border border-brand bg-white px-3 py-2">
      {String(attachment.mimeType || '').startsWith('audio/')
        ? <Mic size={14} className="shrink-0" /> : <Paperclip size={14} className="shrink-0" />}
      <button type="button" onClick={(event) => {
        event.stopPropagation();
        onPreview(attachment);
      }} title={`Open ${attachment.name}`} aria-label={`Open attachment ${attachment.name}`}
        className="flex min-w-0 flex-1 items-center gap-2 text-left text-xs hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus">
        <span className="truncate font-semibold">{attachment.name}</span>
        <span className="shrink-0 text-[10px] text-black">{formatFileSize(attachment.size)}</span>
      </button>
      <button type="button" onClick={async (event) => {
        event.stopPropagation();
        try {
          await onDownload(attachment.id, attachment.name);
        } catch (exception) {
          onError(exception.message || 'Attachment could not be downloaded.');
        }
      }} title={`Download ${attachment.name}`} aria-label={`Download attachment ${attachment.name}`}
        className="inline-flex shrink-0 items-center gap-1 text-[11px] font-bold text-black hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus">
        <Download size={12} />Download
      </button>
    </li>)}
  </ul>;
}

function MessageBubble({ message, userId, onOpen, opening = false, onDelete, onPreviewAttachment, onDownloadAttachment, onAttachmentError }) {
  const mine = Number(message.senderId) === Number(userId);
  const unread = !mine && !message.isRead;
  const hasVoiceNote = message.attachments?.some((attachment) => String(attachment.mimeType || '').startsWith('audio/'));
  return <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
    <div data-message-id={message.id}
      className={`max-w-[85%] rounded-2xl border px-4 py-3 sm:max-w-[70%] ${mine ? 'rounded-br-sm border-brand bg-brand/10 text-black' : 'rounded-bl-sm border-subtle bg-white text-black'} ${unread ? 'message-unread' : ''}`}>
      <div className="mb-1 flex flex-wrap items-center gap-2 text-[10px] font-bold">
        <UserAvatar userId={message.senderId} name={message.senderName} photo={message.senderPhoto} size="h-5 w-5" textSize="text-[8px]" className="border border-brand" />
        <span className={unread ? 'font-extrabold' : 'font-normal'}>{mine ? 'You' : message.senderName || 'Other party'}</span>
        <span className="text-black">{dateTimeLabel(message.createdAt)}</span>
        {unread && <span aria-hidden="true" className="rounded-full bg-brand px-2 py-0.5 text-[9px] font-bold text-black">NEW</span>}
        {mine && <Check size={11} className="text-black" />}
      </div>
      {unread
        ? <button type="button" disabled={opening} onClick={() => onOpen(message)}
          className="rounded-lg border border-brand bg-white px-3 py-2 text-left text-xs font-bold text-black disabled:opacity-60">
          {opening ? 'Opening message…' : 'Open message to read'}
        </button>
        : <p className="whitespace-pre-wrap break-words text-xs leading-5">{message.body || (hasVoiceNote ? 'Voice note attached' : 'Document attached')}</p>}
      {message.requisitionDisplayReference && <div className="mt-2 rounded bg-slate-50 px-2 py-1 text-[10px] font-bold">
        Related request: {message.requisitionDisplayReference}
      </div>}
      {!unread && message.attachments?.length > 0 && <div className="mt-2">
        <MessageAttachments attachments={message.attachments} onPreview={onPreviewAttachment}
          onDownload={onDownloadAttachment} onError={onAttachmentError} />
      </div>}
      <div className="mt-2 flex items-center justify-between gap-3">
        <span className="text-[9px] text-black">{unread ? 'Unread' : ''}</span>
        {mine && onDelete && <button type="button" onClick={() => onDelete(message)} className="text-[10px] font-semibold text-black hover:underline">Delete</button>}
      </div>
    </div>
  </div>;
}

export default function PortalMessages({
  portal, portalApi, query = {}, navigate, initial = null, userId = null, userRole = ''
}) {
  const isSupervisor = portal === 'supervisor';
  const isCommittee = userRole === 'committee';
  const isFinance = userRole === 'finance';
  const isPettyCash = userRole === 'petty_cash';
  const isApprover = userRole === 'approver';
  const inboxPage = isSupervisor ? 'Department Messages' : 'Messages';
  const [conversations, setConversations] = useState(initial?.conversations || []);
  const [conversationCounts, setConversationCounts] = useState(initial?.counts || { all: 0, unread: 0, read: 0, sent: 0 });
  const [filter, setFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState(query.userId
    ? Number(query.userId) : query.announcementId ? Number(query.announcementId) : null);
  const [selectedKind, setSelectedKind] = useState(query.announcementId ? 'announcement' : 'private');
  const [mobileView, setMobileView] = useState('list');
  const [thread, setThread] = useState(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState('');
  const [messageToDelete, setMessageToDelete] = useState(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [openingMessageId, setOpeningMessageId] = useState(null);
  const openedFromQueryRef = useRef(null);
  const composerRef = useRef(null);
  const threadEndRef = useRef(null);
  const attachmentPreviewSequence = useRef(0);
  const attachmentPreviewUrl = useRef('');
  const inboxRequestRef = useRef(0);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const recordedChunksRef = useRef([]);
  const recordedSizeRef = useRef(0);
  const recordingStartedAtRef = useRef(0);
  const recordingTimerRef = useRef(null);
  const recordingCancelledRef = useRef(false);
  const [attachmentPreview, setAttachmentPreview] = useState(null);
  const [body, setBody] = useState('');
  const [relatedRequest, setRelatedRequest] = useState(query.request || '');
  const [files, setFiles] = useState([]);
  const [sending, setSending] = useState(false);
  const [recordingStarting, setRecordingStarting] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const filePreviews = useMemo(() => files.map((file) => ({
    file,
    isImage: String(file.type || '').startsWith('image/'),
    isAudio: String(file.type || '').startsWith('audio/'),
    url: String(file.type || '').startsWith('image/') || String(file.type || '').startsWith('audio/')
      ? URL.createObjectURL(file) : ''
  })), [files]);
  useEffect(() => () => { filePreviews.forEach((p) => { if (p.url) URL.revokeObjectURL(p.url); }); }, [filePreviews]);
  const [requestOptions, setRequestOptions] = useState([]);
  const [announcementBody, setAnnouncementBody] = useState('');
  const [announcementFiles, setAnnouncementFiles] = useState([]);
  const [announcementBusy, setAnnouncementBusy] = useState(false);
  const [announcementError, setAnnouncementError] = useState('');
  const [showAnnouncementComposer, setShowAnnouncementComposer] = useState(false);
  const [showReplyComposer, setShowReplyComposer] = useState(false);
  const [newMessageRecipientId, setNewMessageRecipientId] = useState(query.userId ? Number(query.userId) : null);
  const [newMessageBody, setNewMessageBody] = useState('');
  const [newMessageFiles, setNewMessageFiles] = useState([]);
  const [replyBusy, setReplyBusy] = useState(false);
  const conversationDescription = isCommittee
    ? `${conversationCounts.all || conversations.length} Committee/Procurement conversation${(conversationCounts.all || conversations.length) === 1 ? '' : 's'}`
    : isFinance || isPettyCash || isApprover
      ? `${conversationCounts.all || conversations.length} approval conversation${(conversationCounts.all || conversations.length) === 1 ? '' : 's'}`
      : `${conversationCounts.all || conversations.length} ${isSupervisor ? 'Department' : 'Supervisor'} conversation${(conversationCounts.all || conversations.length) === 1 ? '' : 's'}`;

  const loadInbox = useCallback(async (requestedPage = 1, append = false) => {
    const requestId = ++inboxRequestRef.current;
    setLoading(true);
    if (!append) setError('');
    try {
      const response = await portalApi.getConversations({ filter, search, page: requestedPage, pageSize: PAGE_SIZE });
      if (requestId !== inboxRequestRef.current) return;
      const next = response.conversations || [];
      setConversations((current) => append ? [...current, ...next] : next);
      setConversationCounts(response.counts || { all: response.total || next.length, unread: 0, read: 0, sent: 0 });
      setPage(Number(response.page) || requestedPage);
      setHasMore((Number(response.page) || requestedPage) * (Number(response.pageSize) || PAGE_SIZE) < Number(response.total || 0));
    } catch (exception) {
      if (requestId !== inboxRequestRef.current) return;
      setError(exception.message || 'Conversations could not be loaded.');
    } finally {
      if (requestId === inboxRequestRef.current) setLoading(false);
    }
  }, [filter, portalApi, search]);

  useEffect(() => { loadInbox(1, false); }, [loadInbox]);

  useEffect(() => {
    if (!['supervisor', 'requester'].includes(portal)) {
      setRequestOptions([]);
      return undefined;
    }
    let active = true;
    const getter = isSupervisor ? portalApi.getSupervisorRequests : portalApi.getRequesterRequests;
    getter({ page: 1, limit: 100, status: '' })
      .then((response) => { if (active) setRequestOptions(response.requisitions || []); })
      .catch(() => { if (active) setRequestOptions([]); });
    return () => { active = false; };
  }, [portalApi, isSupervisor, portal]);

  useEffect(() => {
    if (query.userId && Number(query.userId) !== selectedId) {
      setSelectedId(Number(query.userId));
      setSelectedKind('private');
    }
  }, [query.userId]);

  useEffect(() => {
    if (query.announcementId && Number(query.announcementId) !== selectedId) {
      setSelectedId(Number(query.announcementId));
      setSelectedKind('announcement');
    }
  }, [query.announcementId]);

  useEffect(() => {
    if (!selectedId && !query.userId && !query.announcementId && conversations.length) {
      setSelectedId(Number(conversations[0].id));
      setSelectedKind(conversations[0].kind || 'private');
    }
  }, [conversations, selectedId, query.userId, query.announcementId]);

  useEffect(() => { if (query.request) setRelatedRequest(String(query.request)); }, [query.request]);

  const loadThread = useCallback(async () => {
    if (!selectedId) { setThread(null); return; }
    setThreadLoading(true); setThreadError('');
    try {
      const response = await portalApi.getThread(selectedKind === 'announcement'
        ? { announcementId: selectedId }
        : { userId: selectedId });
      const msgs = Array.isArray(response?.messages) ? [...response.messages].sort((a,b)=> (new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()) || (Number(a.id)-Number(b.id))) : [];
      setThread({ ...response, messages: msgs });
      await loadInbox();
    } catch (exception) {
      setThreadError(exception.message || 'Conversation could not be loaded.');
      setThread(null);
    } finally {
      setThreadLoading(false);
    }
  }, [portalApi, selectedId, selectedKind, loadInbox]);

  useEffect(() => { loadThread(); }, [loadThread]);
  useEffect(() => { if (selectedId) composerRef.current?.focus(); }, [selectedId, thread?.withUser?.id]);
  useEffect(() => { threadEndRef.current?.scrollIntoView({ block: 'end' }); }, [thread?.messages?.length, selectedId]);
  useEffect(() => () => {
    recordingCancelledRef.current = true;
    if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    if (mediaRecorderRef.current?.state !== 'inactive') mediaRecorderRef.current?.stop();
    if (attachmentPreviewUrl.current) URL.revokeObjectURL(attachmentPreviewUrl.current);
  }, []);

  const closeAttachmentPreview = useCallback(() => {
    attachmentPreviewSequence.current += 1;
    if (attachmentPreviewUrl.current) URL.revokeObjectURL(attachmentPreviewUrl.current);
    attachmentPreviewUrl.current = '';
    setAttachmentPreview(null);
  }, []);

  const previewAttachment = useCallback(async (attachment) => {
    const sequence = ++attachmentPreviewSequence.current;
    if (attachmentPreviewUrl.current) URL.revokeObjectURL(attachmentPreviewUrl.current);
    attachmentPreviewUrl.current = '';
    setAttachmentPreview({ attachment, loading: true, url: '', mimeType: '', text: '' });
    try {
      const fileName = String(attachment.name || '').toLowerCase();
      const mimeType = String(attachment.mimeType || '').split(';')[0].toLowerCase();
      let preview = { attachment, loading: false, url: '', mimeType, text: '', sheets: [], selectedSheetIndex: 0 };
      if (mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' || fileName.endsWith('.xlsx')) {
        const result = await portalApi.getMessageAttachmentSpreadsheetPreview(attachment.id);
        preview = { ...preview, kind: 'spreadsheet', sheets: result.sheets || [] };
      } else {
        const blob = await portalApi.getMessageAttachmentBlob(attachment.id);
        if (!blob?.size) throw new Error('This attachment is empty or could not be read.');
        const actualMimeType = String(blob.type || mimeType).split(';')[0].toLowerCase();
        preview = { ...preview, mimeType: actualMimeType };
        if (actualMimeType === 'application/pdf') {
          preview = { ...preview, kind: 'pdf', url: URL.createObjectURL(blob) };
        } else if (actualMimeType.startsWith('image/')) {
          preview = { ...preview, kind: 'image', url: URL.createObjectURL(blob) };
        } else if (actualMimeType === 'video/mp4') {
          preview = { ...preview, kind: 'video', url: URL.createObjectURL(blob) };
        } else if (actualMimeType.startsWith('audio/')) {
          preview = { ...preview, kind: 'audio', url: URL.createObjectURL(blob) };
        } else if (['text/plain', 'text/csv'].includes(actualMimeType)) {
          preview = { ...preview, kind: 'text', text: await blob.text() };
        } else {
          preview = { ...preview, kind: 'unsupported' };
        }
      }
      if (sequence !== attachmentPreviewSequence.current) {
        if (preview.url) URL.revokeObjectURL(preview.url);
        return;
      }
      if (preview.url) attachmentPreviewUrl.current = preview.url;
      setAttachmentPreview(preview);
    } catch (exception) {
      if (sequence === attachmentPreviewSequence.current) {
        setAttachmentPreview({ attachment, loading: false, url: '', mimeType: '', text: '', error: exception.message || 'Attachment could not be opened.' });
      }
    }
  }, [portalApi]);

  function selectPreviewSheet(index) {
    setAttachmentPreview((current) => current ? { ...current, selectedSheetIndex: index } : current);
  }

  async function startVoiceRecording() {
    if (files.length >= MAX_MESSAGE_ATTACHMENTS) {
      setError(`A maximum of ${MAX_MESSAGE_ATTACHMENTS} attachments is allowed.`);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof window.MediaRecorder === 'undefined') {
      setError('Voice recording is not supported by this browser.');
      return;
    }

    setError('');
    recordingCancelledRef.current = false;
    setRecordingStarting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (recordingCancelledRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      mediaStreamRef.current = stream;
      const supportedType = VOICE_RECORDING_MIME_TYPES.find((type) =>
        typeof window.MediaRecorder.isTypeSupported !== 'function' || window.MediaRecorder.isTypeSupported(type)
      );
      const recorder = new window.MediaRecorder(stream, supportedType ? { mimeType: supportedType } : undefined);
      mediaRecorderRef.current = recorder;
      recordedChunksRef.current = [];
      recordedSizeRef.current = 0;
      recordingStartedAtRef.current = Date.now();
      setRecordingSeconds(0);

      recorder.ondataavailable = (event) => {
        if (!event.data.size) return;
        recordedChunksRef.current.push(event.data);
        recordedSizeRef.current += event.data.size;
        if (recordedSizeRef.current > MAX_MESSAGE_ATTACHMENT_BYTES && recorder.state !== 'inactive') {
          recorder.stop();
        }
      };
      recorder.onstop = () => {
        mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;
        if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
        if (recordingCancelledRef.current) return;
        setIsRecording(false);
        if (recordedSizeRef.current > MAX_MESSAGE_ATTACHMENT_BYTES) {
          recordedChunksRef.current = [];
          setError('Voice note exceeds the 5 MB attachment limit. Please record a shorter note.');
          return;
        }

        const rawMimeType = recorder.mimeType || supportedType || 'audio/webm';
        const mimeType = rawMimeType.split(';')[0].toLowerCase();
        if (!['audio/webm', 'audio/ogg', 'audio/mp4'].includes(mimeType)) {
          recordedChunksRef.current = [];
          setError('This browser produced an unsupported audio format. Please try another browser.');
          return;
        }
        const extension = mimeType === 'audio/mp4' ? 'm4a' : mimeType === 'audio/ogg' ? 'ogg' : 'webm';
        const voiceNote = new File(recordedChunksRef.current, `voice-note-${Date.now()}.${extension}`, { type: mimeType });
        recordedChunksRef.current = [];
        if (voiceNote.size) setFiles((current) => [...current, voiceNote]);
        else setError('No audio was recorded. Please try again.');
      };
      recorder.onerror = () => {
        recordingCancelledRef.current = true;
        mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
        mediaRecorderRef.current = null;
        if (recordingTimerRef.current) window.clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
        recordedChunksRef.current = [];
        setIsRecording(false);
        setError('Voice note recording failed. Please try again.');
      };
      recorder.start(1000);
      setIsRecording(true);
      recordingTimerRef.current = window.setInterval(() => {
        setRecordingSeconds(Math.floor((Date.now() - recordingStartedAtRef.current) / 1000));
      }, 1000);
    } catch (exception) {
      mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
      mediaRecorderRef.current = null;
      if (!recordingCancelledRef.current) {
        setError(exception.message || 'Microphone access was denied. Check your browser permissions and try again.');
      }
    } finally {
      if (!recordingCancelledRef.current) setRecordingStarting(false);
    }
  }

  function stopVoiceRecording() {
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
  }

  const handleDeleteMessage = useCallback((message) => {
    if (!message?.id) return;
    setDeleteError('');
    setMessageToDelete(message);
  }, []);

  const confirmDeleteMessage = useCallback(async () => {
    if (!messageToDelete?.id || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await portalApi.deleteMessage(messageToDelete.id);
      setThread((current) => current ? {
        ...current,
        messages: (current.messages || []).filter((message) => Number(message.id) !== Number(messageToDelete.id))
      } : current);
      setMessageToDelete(null);
      await loadInbox();
    } catch (exception) {
      setDeleteError(exception.message || 'Message could not be deleted.');
    } finally {
      setDeleteBusy(false);
    }
  }, [deleteBusy, loadInbox, messageToDelete, portalApi]);

  const openMessage = useCallback(async (message) => {
    if (!message || Number(message.senderId) === Number(userId) || message.isRead || openingMessageId) return;
    setOpeningMessageId(message.id); setError('');
    try {
      await portalApi.markMessageRead(message.id);
      setThread((current) => current ? {
        ...current,
        messages: current.messages.map((item) => Number(item.id) === Number(message.id) ? { ...item, isRead: true } : item)
      } : current);
      await loadInbox();
    } catch (exception) {
      setError(exception.message || 'Could not open the message.');
    } finally {
      setOpeningMessageId(null);
    }
  }, [loadInbox, openingMessageId, portalApi, userId]);

  // A notification deep link opens exactly the message it points to. Merely
  // loading the conversation above never marks any message as read.
  useEffect(() => {
    const linkedId = Number(query.message);
    if (!linkedId || !thread?.messages?.length || openedFromQueryRef.current === linkedId) return;
    const linked = thread.messages.find((message) => Number(message.id) === linkedId);
    if (!linked) return;
    openedFromQueryRef.current = linkedId;
    void openMessage(linked);
  }, [openMessage, query.message, thread]);

  const activeConversation = useMemo(
    () => conversations.find((conversation) => Number(conversation.id) === selectedId
      && (conversation.kind || 'private') === selectedKind),
    [conversations, selectedId, selectedKind]
  );
  const privateConversations = useMemo(
    () => conversations.filter((conversation) => (conversation.kind || 'private') === 'private'),
    [conversations]
  );

  function selectConversation(conversation) {
    setSelectedId(Number(conversation.id));
    const kind = conversation.kind || 'private';
    setSelectedKind(kind);
    setMobileView('thread');
    const next = { ...query };
    if (kind === 'announcement') {
      next.announcementId = conversation.id;
      delete next.userId;
    } else {
      next.userId = conversation.id;
      delete next.announcementId;
    }
    delete next.request;
    navigate(inboxPage, next);
  }

  const groups = useMemo(() => {
    const grouped = [];
    for (const message of thread?.messages || []) {
      const date = new Date(message.createdAt).toLocaleDateString();
      const current = grouped[grouped.length - 1];
      if (!current || current.date !== date) grouped.push({ date, messages: [message] });
      else current.messages.push(message);
    }
    return grouped;
  }, [thread?.messages]);

  async function send(event) {
    event.preventDefault();
    if (!selectedId || recordingStarting || isRecording || (!body.trim() && !files.length)) return false;
    setSending(true); setError('');
    try {
      const attachments = files.length ? await filesToAttachments(files) : undefined;
      await portalApi.sendMessage({
        recipientId: selectedId,
        body: body.trim(),
        requisitionId: relatedRequest ? Number(relatedRequest) : undefined,
        referenceType: query.referenceType || undefined,
        referenceId: query.referenceId ? Number(query.referenceId) : undefined,
        referenceLabel: query.referenceLabel || undefined,
        attachments
      });
      setBody(''); setFiles([]);
      await loadThread();
      return true;
    } catch (exception) {
      setError(exception.message || 'Message could not be sent.');
      return false;
    } finally {
      setSending(false);
    }

    async function sendNewMessage(event) {
      event.preventDefault();
      if (!newMessageRecipientId || (!newMessageBody.trim() && !newMessageFiles.length)) return;
      setReplyBusy(true);
      setError('');
      try {
        const attachments = newMessageFiles.length ? await filesToAttachments(newMessageFiles) : undefined;
        const recipientId = Number(newMessageRecipientId);
        await portalApi.sendMessage({
          recipientId,
          body: newMessageBody.trim(),
          attachments
        });
        setShowReplyComposer(false);
        setNewMessageBody('');
        setNewMessageFiles([]);
        setSelectedId(recipientId);
        setSelectedKind('private');
        setMobileView('thread');
        const next = { ...query, userId: recipientId };
        delete next.announcementId;
        navigate(inboxPage, next);
        await loadInbox();
      } catch (exception) {
        setError(exception.message || 'Message could not be sent.');
      } finally {
        setReplyBusy(false);
      }
    }

    async function sendAnnouncement(event) {
      event.preventDefault();
      if (!announcementBody.trim() && !announcementFiles.length) return;
      setAnnouncementBusy(true);
      setAnnouncementError('');
      try {
        const attachments = announcementFiles.length ? await filesToAttachments(announcementFiles) : undefined;
        await portalApi.sendMessage({ announcement: true, body: announcementBody.trim(), attachments });
        setAnnouncementBody('');
        setAnnouncementFiles([]);
        setShowAnnouncementComposer(false);
        await loadInbox();
      } catch (exception) {
        setAnnouncementError(exception.message || 'Announcement could not be sent.');
      } finally {
        setAnnouncementBusy(false);
      }
    }
  }

  return <>
    <PageHeader
      eyebrow={isCommittee ? 'Committee communication' : isSupervisor ? 'Department communication' : isPettyCash ? 'Petty Cash communication' : isFinance ? 'Finance communication' : isApprover ? 'Approver communication' : 'Your communication'}
      title={isSupervisor ? 'Department messages' : 'Messages'}
      description={isCommittee
        ? 'Private conversations with active Procurement Committee members and Procurement staff.'
        : isFinance
          ? 'Approval conversations with Petty Cash and Procurement only.'
          : isPettyCash
            ? 'Approval conversations with Finance and Procurement only.'
            : isApprover
              ? 'Approval conversations with your Reviewer (Supervisor) and Procurement only.'
          : isSupervisor
          ? 'Private conversations with members of your Department, plus Department-wide announcements.'
          : 'Your direct line to the assigned Department Supervisor, plus Department announcements.'}
      actions={<div className="flex flex-wrap items-center gap-2">
        {isSupervisor && <button type="button" onClick={() => setShowAnnouncementComposer(true)} className={primaryButtonClass()}>
          <Megaphone size={14} />New announcement
        </button>}
        <button type="button" onClick={() => {
          setNewMessageRecipientId((selectedKind === 'private' ? selectedId : null) || Number(privateConversations[0]?.id) || null);
          setShowReplyComposer(true);
        }} className={secondaryButtonClass()}>
          <Send size={14} />New message
        </button>
      </div>}
    />

    <ErrorState message={error} onRetry={() => loadInbox(1, false)} />

    <div className="grid gap-3 xl:grid-cols-[320px_minmax(0,1fr)_250px]">
      <section aria-label="Conversations" className={mobileView === 'list' ? '' : 'hidden xl:block'}>
        <PageCard title="Conversations" description={conversationDescription}>
          <div className="space-y-3">
            <label className="block text-xs font-bold">
              Search
              <input type="search" value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }}
                placeholder="Search sender or message…" className="field" />
            </label>
            <div className="flex flex-wrap gap-1" role="group" aria-label="Conversation filters">
              {CONVERSATION_FILTERS.map(({ key, label }) => <button key={key} type="button"
                aria-pressed={filter === key} onClick={() => { setFilter(key); setPage(1); }}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-bold ${filter === key ? 'bg-brand text-black' : 'bg-white text-black hover:bg-hover'}`}>
                {label}{typeof conversationCounts[key] === 'number' ? ` (${conversationCounts[key]})` : ''}
              </button>)}
            </div>
            {loading && !conversations.length ? <LoadingState label="Loading conversations…" /> : conversations.length ?
              <div className="max-h-[560px] overflow-y-auto">
                {conversations.map((conversation) => <ConversationRow key={`${conversation.kind || 'private'}-${conversation.id}`}
                  conversation={conversation}
                  active={Number(conversation.id) === selectedId && (conversation.kind || 'private') === selectedKind}
                  onClick={() => selectConversation(conversation)} />)}
              </div> :
              <EmptyState title="No conversations found" description={isSupervisor
                ? 'Active members of your Department will appear here.'
                : isCommittee
                  ? 'Active Committee accounts and Procurement staff will appear here. Directory-only contacts need an active user account for in-app messaging.'
                  : isFinance
                    ? 'Active Petty Cash and Procurement accounts will appear here.'
                    : isPettyCash
                      ? 'Active Finance and Procurement accounts will appear here.'
                      : isApprover
                        ? 'Your Reviewer (Supervisor) and Procurement accounts will appear here.'
                        : 'Your assigned Department Supervisor will appear here.'} />}
            {hasMore && <button type="button" disabled={loading} onClick={() => loadInbox(page + 1, true)}
              className={secondaryButtonClass('w-full disabled:opacity-50')}>
              {loading ? 'Loading…' : 'Load more conversations'}
            </button>}
          </div>
        </PageCard>
      </section>

      <section aria-label="Conversation" className={mobileView === 'thread' ? '' : 'hidden xl:block'}>
        <PageCard title={activeConversation ? activeConversation.name : 'Select a conversation'}
          description={activeConversation ? `${activeConversation.email || 'Department contact'}${activeConversation.lastRequisitionDisplayReference ? ` · Re: ${activeConversation.lastRequisitionDisplayReference}` : ''}` : 'Choose a contact on the left to start chatting.'}>
          {threadLoading ? <LoadingState label="Opening conversation…" /> : threadError ? <ErrorState message={threadError} onRetry={loadThread} /> :
            !selectedId ? <EmptyState title="No conversation selected" description="Pick a person on the left, then type your message below." /> :
              <div className="flex min-h-[560px] flex-col overflow-hidden rounded-xl border border-subtle bg-white">
                <div className="flex items-center justify-between gap-2 border-b border-subtle bg-white px-3 py-3 sm:px-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <button type="button" onClick={() => setMobileView('list')} aria-label="Back to conversations"
                      className="rounded-lg border border-brand p-2 text-black xl:hidden"><ArrowLeft size={15} /></button>
                    <UserAvatar userId={activeConversation?.id} name={activeConversation?.name} photo={activeConversation?.photo} size="h-9 w-9" textSize="text-xs" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-bold">{activeConversation?.name || 'Conversation'}</p>
                      <p className="truncate text-[11px] text-black">{activeConversation?.email || (selectedKind === 'announcement' ? 'Department announcement' : 'Tap below to send a message')}</p>
                    </div>
                  </div>
                  <button type="button" onClick={() => setMobileView((view) => view === 'details' ? 'thread' : 'details')}
                    aria-label="Toggle conversation details" className="rounded-lg border border-brand px-2 py-1.5 text-[11px] font-bold text-black xl:hidden">
                    Details
                  </button>
                </div>
                <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
                  {groups.length ? groups.map((group) => <section key={group.date} className="space-y-3">
                    <p className="text-center text-[10px] font-bold text-black">{group.date}</p>
                    {group.messages.map((message) => <MessageBubble key={message.id} message={message} userId={userId}
                      onOpen={openMessage} opening={Number(openingMessageId) === Number(message.id)} onDelete={handleDeleteMessage}
                      onPreviewAttachment={previewAttachment} onDownloadAttachment={portalApi.downloadMessageAttachment}
                      onAttachmentError={setError} />)}
                  </section>) : <div className="flex h-full min-h-[220px] items-center justify-center"><p className="rounded-full bg-white px-4 py-2 text-xs text-black">No messages yet. Say hello.</p></div>}
                  <div ref={threadEndRef} />
                </div>
                {selectedKind === 'announcement'
                  ? <p className="border-t border-subtle bg-white p-3 text-center text-xs text-black">Department announcements are read-only. Start a new private message to reply.</p>
                  : <div className="border-t border-subtle bg-white p-3">
                    <ErrorState message={error} />
                    {(recordingStarting || isRecording) && <p role="status" className="mb-2 text-[11px] font-semibold text-black">
                      {recordingStarting ? 'Waiting for microphone access…' : `Recording voice note · ${Math.floor(recordingSeconds / 60)}:${String(recordingSeconds % 60).padStart(2, '0')}`}
                    </p>}
                    {filePreviews.length > 0 && <div className="mb-2 flex flex-wrap gap-3 text-[11px] text-black">
                      {filePreviews.map((item, index) => <div key={`${item.file.name}-${index}`} className="relative overflow-hidden rounded-lg border border-brand bg-white">
                        {item.isImage ? <button type="button" className="block w-28 text-left" onClick={() => window.open(item.url, '_blank', 'noopener,noreferrer')} title="Preview image">
                          <img src={item.url} alt={item.file.name} className="h-20 w-28 object-cover" />
                          <div className="truncate px-2 py-1 text-[10px]" title={item.file.name}>{item.file.name}</div>
                        </button> : item.isAudio ? <div className="space-y-2 p-2">
                          <div className="flex items-center gap-2 font-semibold"><Mic size={12} />{item.file.name}</div>
                          <audio controls preload="metadata" src={item.url} aria-label={`Listen to ${item.file.name}`} className="max-w-[240px]" />
                        </div> : <div className="flex items-center gap-2 px-2 py-2">
                          <Paperclip size={12} />
                          <span className="max-w-[180px] truncate">{item.file.name}</span>
                        </div>}
                        <button type="button" aria-label={`Remove ${item.file.name}`}
                          className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full border border-brand bg-white text-black"
                          onClick={() => setFiles((current) => current.filter((_, i) => i !== index))}>x</button>
                      </div>)}
                    </div>}
                    <form onSubmit={async (event) => { await send(event); }} className="flex items-end gap-2">
                      <label className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-black hover:bg-hover" title="Attach file">
                        <Paperclip size={20} />
                        <input type="file" multiple accept={MESSAGE_ATTACHMENT_ACCEPT} className="hidden"
                          disabled={recordingStarting || isRecording || sending}
                          onChange={(event) => {
                            const selectedFiles = Array.from(event.target.files || []);
                            if (files.length + selectedFiles.length > MAX_MESSAGE_ATTACHMENTS) {
                              setError(`A maximum of ${MAX_MESSAGE_ATTACHMENTS} attachments is allowed.`);
                            } else {
                              setFiles((current) => [...current, ...selectedFiles]);
                              setError('');
                            }
                            event.target.value = '';
                          }} />
                      </label>
                      <button type="button" disabled={sending || recordingStarting || (!isRecording && (!selectedId || files.length >= MAX_MESSAGE_ATTACHMENTS))}
                        onClick={() => { if (isRecording) stopVoiceRecording(); else void startVoiceRecording(); }}
                        className={`inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-focus disabled:opacity-50 ${isRecording ? 'bg-red-50 text-black' : 'bg-white text-black hover:bg-hover'}`}
                        aria-label={isRecording ? 'Stop voice recording' : 'Record voice note'}
                        title={isRecording ? 'Stop recording' : 'Record voice note'}>
                        {isRecording ? <Square size={17} /> : <Mic size={20} />}
                      </button>
                      <textarea
                        ref={composerRef}
                        rows="1"
                        value={body}
                        onChange={(event) => setBody(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && !event.shiftKey) {
                            event.preventDefault();
                            if (!sending && !recordingStarting && !isRecording && (body.trim() || files.length) && selectedId) {
                              event.currentTarget.form?.requestSubmit();
                            }
                          }
                        }}
                        placeholder="Type a message"
                        className="min-h-[44px] flex-1 resize-none rounded-2xl border border-subtle bg-white px-4 py-2.5 text-sm text-black outline-none"
                      />
                      <button type="submit" disabled={sending || recordingStarting || isRecording || (!body.trim() && !files.length) || !selectedId}
                        className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand text-black shadow-sm disabled:opacity-50"
                        aria-label="Send message" title="Send">
                        <Send size={18} />
                      </button>
                    </form>
                  </div>}
              </div>}
        </PageCard>
      </section>

      <aside aria-label="Conversation details" className={mobileView === 'details' ? '' : 'hidden xl:block'}>
        <PageCard title="Conversation details" description="Contact and message information">
          {activeConversation ? <div className="space-y-4 text-xs">
            <div className="flex items-center gap-3">
              <UserAvatar userId={activeConversation.id} name={activeConversation.name} photo={activeConversation.photo} size="h-10 w-10" textSize="text-xs" />
              <div className="min-w-0">
                <p className="truncate font-bold">{activeConversation.name}</p>
                <p className="truncate text-black">{activeConversation.role || 'Contact'}</p>
              </div>
            </div>
            <dl className="space-y-3">
              <div><dt className="font-bold">Email</dt><dd className="break-all text-black">{activeConversation.email || 'Not available'}</dd></div>
              <div><dt className="font-bold">Department</dt><dd className="text-black">{activeConversation.department || 'Not available'}</dd></div>
              <div><dt className="font-bold">Messages</dt><dd className="text-black">{activeConversation.messageCount || 0}</dd></div>
              <div><dt className="font-bold">Attachments</dt><dd className="text-black">{activeConversation.attachmentCount || 0}</dd></div>
              {activeConversation.lastRequisitionDisplayReference && <div>
                <dt className="font-bold">Related request</dt>
                <dd className="text-black">{activeConversation.lastRequisitionDisplayReference}</dd>
              </div>}
            </dl>
            <button type="button" onClick={() => setMobileView('thread')} className="rounded-lg border border-brand px-3 py-2 font-bold text-black xl:hidden">
              Back to conversation
            </button>
          </div> : <EmptyState title="No conversation selected" description="Choose a conversation to view its details." />}
        </PageCard>
      </aside>
    </div>

    <button type="button" onClick={() => navigate(isSupervisor ? 'Supervisor Dashboard' : 'Requester Dashboard')}
      className="mt-4 inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
      <ArrowLeft size={14} />Back to dashboard <ChevronRight size={12} className="hidden" />
    </button>
    {showReplyComposer && <Modal title={activeConversation
      ? `Reply to ${activeConversation.name || 'contact'}`
      : 'New message'} onClose={() => { if (!replyBusy) setShowReplyComposer(false); }} dismissible={!replyBusy}>
      <form onSubmit={sendNewMessage} className="space-y-4">
        <label className="block text-xs font-bold">Recipient
          <select required value={newMessageRecipientId || ''} onChange={(event) => setNewMessageRecipientId(Number(event.target.value) || null)}
            className="field">
            <option value="">Choose a contact</option>
            {privateConversations.map((conversation) => <option key={conversation.id} value={conversation.id}>
              {conversation.name}{conversation.department ? ` · ${conversation.department}` : ''}
            </option>)}
          </select>
        </label>
        <label className="block text-xs font-bold">Message
          <textarea required={newMessageFiles.length === 0} rows="5" value={newMessageBody}
            onChange={(event) => setNewMessageBody(event.target.value)}
            placeholder="Write your message…" className="field h-auto py-2" />
        </label>
        <label className="block text-xs font-bold">Attachments (optional)
          <input type="file" multiple accept={MESSAGE_ATTACHMENT_ACCEPT} className="field h-auto py-2"
            onChange={(event) => {
              const selectedFiles = Array.from(event.target.files || []);
              if (newMessageFiles.length + selectedFiles.length > MAX_MESSAGE_ATTACHMENTS) {
                setError(`A maximum of ${MAX_MESSAGE_ATTACHMENTS} attachments is allowed.`);
              } else {
                setNewMessageFiles((current) => [...current, ...selectedFiles]);
                setError('');
              }
              event.target.value = '';
            }} />
        </label>
        {newMessageFiles.length > 0 && <ul className="space-y-1 text-xs">
          {newMessageFiles.map((file, index) => <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-2">
            <span className="truncate">{file.name}</span>
            <button type="button" onClick={() => setNewMessageFiles((current) => current.filter((_, fileIndex) => fileIndex !== index))}
              className="rounded border border-brand px-2 py-1 font-bold text-black">Remove</button>
          </li>)}
        </ul>}
        <ErrorState message={error} />
        <div className="flex justify-end gap-2 border-t border-subtle pt-4">
          <button type="button" disabled={replyBusy} onClick={() => setShowReplyComposer(false)} className={secondaryButtonClass()}>Cancel</button>
          <button type="submit" disabled={replyBusy || !newMessageRecipientId || (!newMessageBody.trim() && !newMessageFiles.length)}
            className={primaryButtonClass('disabled:opacity-50')}>
            <Send size={14} />{replyBusy ? 'Sending…' : 'Send message'}
          </button>
        </div>
      </form>
    </Modal>}
    {showAnnouncementComposer && <Modal title="New department announcement" onClose={() => { if (!announcementBusy) setShowAnnouncementComposer(false); }} dismissible={!announcementBusy}>
      <form onSubmit={sendAnnouncement} className="space-y-4">
        <p className="text-xs text-black">This announcement will be visible to active users in your Department.</p>
        <label className="block text-xs font-bold">Announcement
          <textarea required={announcementFiles.length === 0} rows="5" value={announcementBody}
            onChange={(event) => setAnnouncementBody(event.target.value)}
            placeholder="Write an announcement for your Department…" className="field h-auto py-2" />
        </label>
        <label className="block text-xs font-bold">Attachments (optional)
          <input type="file" multiple accept={MESSAGE_ATTACHMENT_ACCEPT} className="field h-auto py-2"
            onChange={(event) => {
              const selectedFiles = Array.from(event.target.files || []);
              if (announcementFiles.length + selectedFiles.length > MAX_MESSAGE_ATTACHMENTS) {
                setAnnouncementError(`A maximum of ${MAX_MESSAGE_ATTACHMENTS} attachments is allowed.`);
              } else {
                setAnnouncementFiles((current) => [...current, ...selectedFiles]);
                setAnnouncementError('');
              }
              event.target.value = '';
            }} />
        </label>
        {announcementFiles.length > 0 && <ul className="space-y-1 text-xs">
          {announcementFiles.map((file, index) => <li key={`${file.name}-${index}`} className="flex items-center justify-between gap-2">
            <span className="truncate">{file.name}</span>
            <button type="button" onClick={() => setAnnouncementFiles((current) => current.filter((_, fileIndex) => fileIndex !== index))}
              className="rounded border border-brand px-2 py-1 font-bold text-black">Remove</button>
          </li>)}
        </ul>}
        <ErrorState message={announcementError} />
        <div className="flex justify-end gap-2 border-t border-subtle pt-4">
          <button type="button" disabled={announcementBusy} onClick={() => setShowAnnouncementComposer(false)} className={secondaryButtonClass()}>Cancel</button>
          <button type="submit" disabled={announcementBusy || (!announcementBody.trim() && !announcementFiles.length)}
            className={primaryButtonClass('disabled:opacity-50')}>
            <Megaphone size={14} />{announcementBusy ? 'Sending…' : 'Send announcement'}
          </button>
        </div>
      </form>
    </Modal>}
    {messageToDelete && <Modal title="Delete message?" onClose={() => setMessageToDelete(null)} dismissible={!deleteBusy}>
      <div role="alertdialog" aria-modal="true" aria-labelledby="delete-message-title" aria-describedby="delete-message-description"
        className="space-y-5">
        <div className="flex items-start gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-red-200 bg-red-50 text-black">
            <Trash2 size={18} />
          </span>
          <div>
            <h3 id="delete-message-title" className="text-sm font-extrabold text-black">Remove this message?</h3>
            <p id="delete-message-description" className="mt-1 text-xs leading-5 text-black">
              This message will be permanently removed from the conversation. This action cannot be undone.
            </p>
          </div>
        </div>
        {deleteError && <ErrorState message={deleteError} />}
        <div className="flex justify-end gap-2 border-t border-subtle pt-4">
          <button type="button" disabled={deleteBusy} onClick={() => setMessageToDelete(null)}
            className={secondaryButtonClass()}>
            Cancel
          </button>
          <button type="button" disabled={deleteBusy} onClick={confirmDeleteMessage}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3.5 py-2 text-xs font-bold text-black transition-colors hover:bg-red-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-600 disabled:opacity-50">
            <Trash2 size={14} />{deleteBusy ? 'Deleting…' : 'Delete message'}
          </button>
        </div>
      </div>
    </Modal>}
    {attachmentPreview && <Modal title={attachmentPreview.attachment.name} size="xl" onClose={closeAttachmentPreview}>
      <div className="min-h-64">
        {attachmentPreview.loading ? <LoadingState label="Opening attachment…" />
          : attachmentPreview.error ? <ErrorState message={attachmentPreview.error} />
            : attachmentPreview.kind === 'pdf' && attachmentPreview.url
              ? <iframe src={attachmentPreview.url} title={`Preview of ${attachmentPreview.attachment.name}`}
                className="h-[70vh] min-h-64 w-full rounded-lg border border-brand" />
              : attachmentPreview.kind === 'image' && attachmentPreview.url
                ? <img src={attachmentPreview.url} alt={attachmentPreview.attachment.name}
                  className="mx-auto max-h-[70vh] max-w-full object-contain" />
                : attachmentPreview.kind === 'video' && attachmentPreview.url
                  ? <video controls playsInline preload="metadata" src={attachmentPreview.url}
                    aria-label={`Video preview: ${attachmentPreview.attachment.name}`}
                    className="mx-auto max-h-[70vh] max-w-full rounded-lg bg-black" />
                  : attachmentPreview.kind === 'audio' && attachmentPreview.url
                    ? <audio controls preload="metadata" src={attachmentPreview.url}
                      aria-label={`Audio preview: ${attachmentPreview.attachment.name}`}
                      className="mx-auto w-full max-w-xl" />
                : attachmentPreview.kind === 'text'
                  ? <pre className="max-h-[70vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-brand bg-white p-4 text-xs">
                    {attachmentPreview.text}
                  </pre>
                  : attachmentPreview.kind === 'spreadsheet'
                    ? <div className="space-y-3">
                      <div className="flex flex-wrap gap-2 border-b border-subtle pb-2">
                        {attachmentPreview.sheets.map((sheet, index) => <button key={sheet.name} type="button"
                          onClick={() => selectPreviewSheet(index)}
                          className={`rounded-lg px-3 py-1.5 text-xs font-bold ${index === attachmentPreview.selectedSheetIndex ? 'bg-brand text-black' : 'bg-white text-black hover:bg-hover'}`}>
                          {sheet.name}
                        </button>)}
                      </div>
                      {attachmentPreview.sheets[attachmentPreview.selectedSheetIndex] ?
                        <div className="max-h-[65vh] overflow-auto rounded-lg border border-brand">
                          <table className="min-w-full border-collapse text-left text-xs">
                            <thead className="sticky top-0 bg-slate-50">
                              <tr>
                                <th className="sticky left-0 bg-slate-50 px-2 py-1" />
                                {attachmentPreview.sheets[attachmentPreview.selectedSheetIndex].columns.map((column) =>
                                  <th key={column} className="border-l border-subtle px-3 py-1 text-[10px] font-bold text-black">{column}</th>)}
                              </tr>
                            </thead>
                            <tbody>
                              {attachmentPreview.sheets[attachmentPreview.selectedSheetIndex].rows.map((row) =>
                                <tr key={row.number} className="border-b border-subtle last:border-0">
                                  <th className="sticky left-0 bg-slate-50 px-2 py-1 text-right text-[10px] text-black">{row.number}</th>
                                  {row.values.map((value, index) => <td key={index}
                                    className="min-w-24 max-w-64 border-l border-subtle px-3 py-2 align-top">
                                    <span className="whitespace-pre-wrap break-words">{value}</span>
                                  </td>)}
                                </tr>)}
                            </tbody>
                          </table>
                          {attachmentPreview.sheets[attachmentPreview.selectedSheetIndex].truncated
                            && <p className="border-t border-subtle bg-white px-3 py-2 text-[11px] text-black">
                              Preview is limited to the first 200 rows and 30 columns.
                            </p>}
                        </div>
                        : <EmptyState title="No worksheets found" description="This workbook does not contain any sheets to preview." />}
                    </div>
                    : <EmptyState title="Preview is not available"
                    description="Download this file to open it in a compatible application." />}
      </div>
      <div className="mt-4 flex justify-end gap-2 border-t border-subtle pt-4">
        <button type="button" onClick={async () => {
          try {
            await portalApi.downloadMessageAttachment(
              attachmentPreview.attachment.id, attachmentPreview.attachment.name
            );
          } catch (exception) {
            setError(exception.message || 'Attachment could not be downloaded.');
          }
        }} className={secondaryButtonClass()}>
          <Download size={14} />Download
        </button>
        <button type="button" onClick={closeAttachmentPreview} className={primaryButtonClass()}>Close</button>
      </div>
    </Modal>}
  </>;
}
