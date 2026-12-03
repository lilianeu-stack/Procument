import { createMongoAbility, subject } from '@casl/ability';

export function abilityForUser(user) {
  const permissions = Array.isArray(user?.permissions) ? user.permissions : [];
  const rules = permissions.map((permission) => ({
    action: permission.action,
    subject: permission.subject,
    ...(permission.ownUserOnly ? { conditions: { id: Number(user.id) } } : {})
  }));
  return createMongoAbility(rules);
}

export function userCan(user, action, subjectName, record) {
  const ability = abilityForUser(user);
  return record
    ? ability.can(action, subject(subjectName, record))
    : ability.can(action, subjectName);
}
