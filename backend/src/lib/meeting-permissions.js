function rolesFor(user) {
  return Array.isArray(user?.roles) && user.roles.length ? user.roles : [user?.role];
}

export function isMeetingAdministrator(user) {
  return user?.role === 'admin' || rolesFor(user).includes('admin');
}

export function canDeleteMeeting(user, meeting) {
  return isMeetingAdministrator(user)
    || Number(meeting?.organizer_id ?? meeting?.organizerId) === Number(user?.id);
}
