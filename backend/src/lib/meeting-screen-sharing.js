export function claimMeetingScreenShare(screenSharers, {
  meetingId, userId, sessionId, streamId
}) {
  const active = screenSharers.get(meetingId);
  if (active && active.sessionId !== sessionId) {
    return { success: false, presenterUserId: active.userId };
  }
  screenSharers.set(meetingId, { userId, sessionId, streamId });
  return { success: true };
}

export function releaseMeetingScreenShare(screenSharers, meetingId, sessionId) {
  const active = screenSharers.get(meetingId);
  if (!active || active.sessionId !== sessionId) return false;
  screenSharers.delete(meetingId);
  return true;
}
