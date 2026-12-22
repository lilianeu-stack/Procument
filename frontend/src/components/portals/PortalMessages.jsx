import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, Check, ChevronRight, Eye, Megaphone, Paperclip, Send
} from 'lucide-react';
import PageCard from '../ui/PageCard.jsx';
import UserAvatar from '../ui/UserAvatar.jsx';
import {
  EmptyState, ErrorState, LoadingState,
  PageHeader, PortalBadge, primaryButtonClass, secondaryButtonClass
} from './PortalUi.jsx';
import { dateLabel, dateTimeLabel } from '../../utils/format.js';
import { filesToAttachments } from '../../utils/attachments.js';
import { requisitionDisplayReference } from '../../utils/requisitionDisplay.js';

function ConversationRow({ conversation, active, onClick }) {
  return <button type="button" onClick={onClick}
    className={`flex w-full items-center gap-3 border-b border-subtle px-4 py-3 text-left transition ${active ? 'bg-white' : 'hover:bg-white'}`}>
    <UserAvatar userId={conversation.id} name={conversation.name} photo={conversation.photo}
      size="h-9 w-9" textSize="text-xs" className={active ? 'border border-brand' : 'border border-brand'} />
    <span className="min-w-0 flex-1">
      <span className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-bold text-black">{conversation.name}</span>
        {conversation.lastAt && <span className="shrink-0 text-[10px] text-black">{dateLabel(conversation.lastAt, { month: 'short', day: 'numeric' })}</span>}
      </span>
      <span className="mt-1 block truncate text-[11px] text-black">{conversation.lastBody || 'No messages yet'}</span>
      {conversation.lastRequisitionDisplayReference && <span className="mt-1 block text-[10px] font-semibold text-black">Re: {conversation.lastRequisitionDisplayReference}</span>}
    </span>
    {Number(conversation.unreadCount) > 0 && <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full border border-brand bg-white px-1 text-[10px] font-bold text-black">{conversation.unreadCount}</span>}
  </button>;
}

function MessageBubble({ message, userId, onOpen, opening = false, onDelete }) {
  const mine = Number(message.senderId) === Number(userId);
  const unread = !mine && !message.isRead;
  return <div className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
    <div
      onClick={() => { if (unread && !opening) onOpen(message); }}
      onKeyDown={(event) => { if ((event.key === 'Enter' || event.key === ' ') && unread && !opening) { event.preventDefault(); onOpen(message); } }}
      role={unread ? 'button' : undefined}
      tabIndex={unread ? 0 : undefined}
      className={`max-w-[85%] rounded-2xl border px-4 py-3 sm:max-w-[70%] ${mine ? 'rounded-br-sm border-brand bg-brand/10 text-black' : 'rounded-bl-sm border-subtle bg-white text-black'} ${unread ? 'cursor-pointer' : ''}`}
      title={unread ? 'Click to mark as read' : undefined}
    >
      <div className="mb-1 flex flex-wrap items-center gap-2 text-[10px] font-bold">
        <UserAvatar userId={message.senderId} name={message.senderName} photo={message.senderPhoto} size="h-5 w-5" textSize="text-[8px]" className="border border-brand" />
        <span>{mine ? 'You' : message.senderName || 'Other party'}</span>
        <span className="text-black">{dateTimeLabel(message.createdAt)}</span>
        {unread && <span className="rounded-full bg-brand px-2 py-0.5 text-[9px] font-bold text-black">New</span>}
        {mine && <Check size={11} className="text-black" />}
      </div>
      <p className="whitespace-pre-wrap break-words text-xs leading-5">{message.body || 'Document attached'}</p>
      {message.requisitionDisplayReference && <div className="mt-2 rounded bg-slate-50 px-2 py-1 text-[10px] font-bold">
        Related request: {message.requisitionDisplayReference}
      </div>}
      {Number(message.attachmentCount) > 0 && <div className="mt-2 flex items-center gap-1 text-[10px] font-semibold text-black">
        <Paperclip size={11} />{message.attachmentCount} attachment{message.attachmentCount > 1 ? 's' : ''}
      </div>}
      <div className="mt-2 flex items-center justify-between gap-3">
        <span className="text-[9px] text-black/60">{unread ? (opening ? 'Marking as read...' : 'Unread') : ''}</span>
        {mine && onDelete && <button type="button" onClick={(e) => { e.stopPropagation(); onDelete(message); }} className="text-[10px] font-semibold text-red-600 hover:underline">Delete</button>}
      </div>
    </div>
  </div>;
}

export default function PortalMessages({
  portal, portalApi, query = {}, navigate, initial = null, userId = null, userRole = ''
}) {
  const isSupervisor = portal === 'supervisor';
  const isCommittee = userRole === 'committee';
  const inboxPage = isSupervisor ? 'Department Messages' : 'Messages';
  const [conversations, setConversations] = useState(initial?.conversations || []);
  const [loading, setLoading] = useState(!initial);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState(query.userId ? Number(query.userId) : null);
  const [thread, setThread] = useState(null);
  const [threadLoading, setThreadLoading] = useState(false);
  const [threadError, setThreadError] = useState('');
  const [openingMessageId, setOpeningMessageId] = useState(null);
  const openedFromQueryRef = useRef(null);
  const composerRef = useRef(null);
  const threadEndRef = useRef(null);
  const [body, setBody] = useState('');
  const [relatedRequest, setRelatedRequest] = useState(query.request || '');
  const [files, setFiles] = useState([]);
  const [sending, setSending] = useState(false);
  const filePreviews = useMemo(() => files.map((file) => ({
    file,
    isImage: String(file.type || '').startsWith('image/'),
    url: String(file.type || '').startsWith('image/') ? URL.createObjectURL(file) : ''
  })), [files]);
  useEffect(() => () => { filePreviews.forEach((p) => { if (p.url) URL.revokeObjectURL(p.url); }); }, [filePreviews]);
  const [requestOptions, setRequestOptions] = useState([]);
  const [announcementBody, setAnnouncementBody] = useState('');
  const [announcementFiles, setAnnouncementFiles] = useState([]);
  const [announcementBusy, setAnnouncementBusy] = useState(false);
  const [announcementError, setAnnouncementError] = useState('');
  const [showAnnouncementComposer, setShowAnnouncementComposer] = useState(false);
  const [showReplyComposer, setShowReplyComposer] = useState(false);
  const conversationDescription = isCommittee
    ? `${conversations.length} Committee/Procurement contact${conversations.length === 1 ? '' : 's'}`
    : `${conversations.length} ${isSupervisor ? 'Department' : 'Supervisor'} member${conversations.length === 1 ? '' : 's'}`;

  const loadInbox = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const response = await portalApi.getConversations();
      setConversations(response.conversations || []);
    } catch (exception) {
      setError(exception.message || 'Conversations could not be loaded.');
    } finally {
      setLoading(false);
    }
  }, [portalApi]);

  useEffect(() => { loadInbox(); }, [loadInbox]);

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
    if (query.userId && Number(query.userId) !== selectedId) setSelectedId(Number(query.userId));
  }, [query.userId]);

  useEffect(() => {
    if (!selectedId && !query.userId && conversations.length) setSelectedId(Number(conversations[0].id));
  }, [conversations, selectedId, query.userId]);

  useEffect(() => { if (query.request) setRelatedRequest(String(query.request)); }, [query.request]);

  const loadThread = useCallback(async () => {
    if (!selectedId) { setThread(null); return; }
    setThreadLoading(true); setThreadError('');
    try {
      const response = await portalApi.getThread({ userId: selectedId });
      const msgs = Array.isArray(response?.messages) ? [...response.messages].sort((a,b)=> (new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()) || (Number(a.id)-Number(b.id))) : [];
      setThread({ ...response, messages: msgs });
      await loadInbox();
    } catch (exception) {
      setThreadError(exception.message || 'Conversation could not be loaded.');
      setThread(null);
    } finally {
      setThreadLoading(false);
    }
  }, [portalApi, selectedId, loadInbox]);

  useEffect(() => { loadThread(); }, [loadThread]);
  useEffect(() => { if (selectedId) composerRef.current?.focus(); }, [selectedId, thread?.withUser?.id]);
  useEffect(() => { threadEndRef.current?.scrollIntoView({ block: 'end' }); }, [thread?.messages?.length, selectedId]);

  const handleDeleteMessage = useCallback(async (message) => {
    if (!message?.id) return;
    if (!window.confirm('Delete this message?')) return;
    setError('');
    try {
      await portalApi.deleteMessage(message.id);
      setThread((current) => current ? { ...current, messages: (current.messages || []).filter((m) => Number(m.id) !== Number(message.id)) } : current);
      await loadInbox();
    } catch (exception) {
      setError(exception.message || 'Message could not be deleted.');
    }
  }, [portalApi, loadInbox]);

  const openMessage = useCallback(async (message) => {
    if (!message || message.senderId === userId || message.isRead || openingMessageId) return;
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
    () => conversations.find((conversation) => Number(conversation.id) === selectedId),
    [conversations, selectedId]
  );

  function selectConversation(conversation) {
    setSelectedId(Number(conversation.id));
    const next = { ...query, userId: conversation.id };
    delete next.request;
    navigate(inboxPage, next);
  }

  async function send(event) {
    event.preventDefault();
    if (!selectedId || (!body.trim() && !files.length)) return false;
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
  }

  return <>
    <PageHeader
      eyebrow={isCommittee ? 'Committee communication' : isSupervisor ? 'Department communication' : 'Your communication'}
      title={isSupervisor ? 'Department messages' : 'Messages'}
      description={isCommittee
        ? 'Private conversations with active Procurement Committee members and Procurement staff.'
        : isSupervisor
          ? 'Private conversations with members of your Department, plus Department-wide announcements.'
          : 'Your direct line to the assigned Department Supervisor, plus Department announcements.'}
      actions={<div className="flex flex-wrap items-center gap-2">
        {isSupervisor && <button type="button" onClick={() => setShowAnnouncementComposer(true)} className={primaryButtonClass()}>
          <Megaphone size={14} />New announcement
        </button>}
        <button type="button" disabled={!selectedId} onClick={() => setShowReplyComposer(true)}
          className={secondaryButtonClass('disabled:opacity-50')}>
          <Send size={14} />New message
        </button>
      </div>}
    />

    <ErrorState message={error} onRetry={loadInbox} />

    <div className="grid gap-5 lg:grid-cols-[340px_1fr]">
      <PageCard title="Conversations" description={conversationDescription}>
        {loading && !initial ? <LoadingState label="Loading conversations…" /> : conversations.length ?
          <div className="max-h-[560px] overflow-y-auto">
            {conversations.map((conversation) => <ConversationRow key={conversation.id} conversation={conversation}
              active={Number(conversation.id) === selectedId} onClick={() => selectConversation(conversation)} />)}
          </div> :
          <EmptyState title="No contacts available" description={isSupervisor
            ? 'Active members of your Department will appear here.'
            : isCommittee
              ? 'Active Committee accounts and Procurement staff will appear here. Directory-only contacts need an active user account for in-app messaging.'
              : 'Your assigned Department Supervisor will appear here.'} />}
      </PageCard>

      <PageCard
        title={activeConversation ? activeConversation.name : 'Select a conversation'}
        description={activeConversation ? `${activeConversation.email || 'Department contact'}${activeConversation.lastRequisitionDisplayReference ? ` · Re: ${activeConversation.lastRequisitionDisplayReference}` : ''}` : 'Choose a contact on the left to start chatting.'}>
        {threadLoading ? <LoadingState label="Opening conversation..." /> : threadError ? <ErrorState message={threadError} onRetry={loadThread} /> :
          !selectedId ? <EmptyState title="No conversation selected" description="Pick a person on the left, then type your message below." /> :
            <div className="flex min-h-[560px] flex-col overflow-hidden rounded-xl border border-subtle bg-white">
              <div className="border-b border-subtle bg-white px-4 py-3">
                <div className="flex items-center gap-3">
                  <UserAvatar userId={activeConversation?.id} name={activeConversation?.name} photo={activeConversation?.photo} size="h-9 w-9" textSize="text-xs" />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold">{activeConversation?.name || 'Conversation'}</p>
                    <p className="truncate text-[11px] text-black">{activeConversation?.email || 'Tap below to send a message'}</p>
                  </div>
                </div>
              </div>
              <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
                {thread?.messages?.length ? thread.messages.map((message) => <MessageBubble key={message.id} message={message} userId={userId}
                  onOpen={openMessage} opening={Number(openingMessageId) === Number(message.id)} onDelete={handleDeleteMessage} />)
                  : <div className="flex h-full min-h-[220px] items-center justify-center"><p className="rounded-full bg-slate-100 px-4 py-2 text-xs text-black">No messages yet. Say hello.</p></div>}
                <div ref={threadEndRef} />
              </div>
              <div className="border-t border-subtle bg-white p-3">
                <ErrorState message={error} />
                {filePreviews.length > 0 && <div className="mb-2 flex flex-wrap gap-3 text-[11px] text-black">
                  {filePreviews.map((item, index) => <div key={`${item.file.name}-${index}`} className="relative overflow-hidden rounded-lg border border-brand bg-white">
                      {item.isImage ? <button type="button" className="block w-28 text-left" onClick={() => window.open(item.url, '_blank', 'noopener,noreferrer')} title="Preview image">
                        <img src={item.url} alt={item.file.name} className="h-20 w-28 object-cover" />
                        <div className="truncate px-2 py-1 text-[10px]" title={item.file.name}>{item.file.name}</div>
                      </button> : <div className="flex items-center gap-2 px-2 py-2">
                        <Paperclip size={12} />
                        <span className="max-w-[180px] truncate">{item.file.name}</span>
                      </div>}
                      <button type="button" aria-label={`Remove ${item.file.name}`} className="absolute right-1 top-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-black/70 text-white" onClick={() => setFiles((current) => current.filter((_, i) => i !== index))}>x</button>
                    </div>)}
                </div>}
                <form onSubmit={async (event) => { await send(event); }} className="flex items-end gap-2">
                  <label className="inline-flex h-11 w-11 shrink-0 cursor-pointer items-center justify-center rounded-full text-black hover:bg-white" title="Attach file">
                    <Paperclip size={20} />
                    <input type="file" multiple className="hidden" onChange={(event) => { setFiles(Array.from(event.target.files || [])); event.target.value = ''; }} />
                  </label>
                  <textarea
                    ref={composerRef}
                    rows="1"
                    value={body}
                    onChange={(event) => setBody(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.shiftKey) {
                        event.preventDefault();
                        if (!sending && (body.trim() || files.length) && selectedId) {
                          event.currentTarget.form?.requestSubmit();
                        }
                      }
                    }}
                    placeholder="Type a message"
                    className="min-h-[44px] flex-1 resize-none rounded-2xl border border-subtle bg-white px-4 py-2.5 text-sm text-black outline-none"
                  />
                  <button type="submit" disabled={sending || (!body.trim() && !files.length) || !selectedId}
                    className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-brand text-black shadow-sm disabled:opacity-50"
                    aria-label="Send message" title="Send">
                    <Send size={18} />
                  </button>
                </form>
              </div>
            </div>}
      </PageCard>
    </div>

    <button type="button" onClick={() => navigate(isSupervisor ? 'Supervisor Dashboard' : 'Requester Dashboard')}
      className="mt-4 inline-flex items-center gap-1.5 text-xs font-bold text-black hover:underline">
      <ArrowLeft size={14} />Back to dashboard <ChevronRight size={12} className="hidden" />
    </button>
  </>;
}
