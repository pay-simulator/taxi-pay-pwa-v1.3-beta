export const ROLE = Object.freeze({
  SYSTEM_ADMIN: 'system_admin',
  OPERATIONS_ADMIN: 'operations_admin',
  USER: 'user'
});

export const PERMISSION = Object.freeze({
  USE_APP: 'use_app',
  VIEW_USERS: 'view_users',
  MANAGE_USERS: 'manage_users',
  IMPORT_PREREGISTRATION: 'import_preregistration',
  EXPORT_USERS: 'export_users',
  VIEW_AUDIT_LOG: 'view_audit_log',
  EXPORT_AUDIT_LOG: 'export_audit_log',
  MANAGE_ADMIN_ROLES: 'manage_admin_roles',
  MANAGE_SYSTEM_SETTINGS: 'manage_system_settings'
});

const ROLE_PERMISSIONS = Object.freeze({
  [ROLE.SYSTEM_ADMIN]: new Set(Object.values(PERMISSION)),
  [ROLE.OPERATIONS_ADMIN]: new Set([
    PERMISSION.USE_APP,
    PERMISSION.VIEW_USERS,
    PERMISSION.MANAGE_USERS,
    PERMISSION.IMPORT_PREREGISTRATION,
    PERMISSION.EXPORT_USERS,
    PERMISSION.VIEW_AUDIT_LOG,
    PERMISSION.EXPORT_AUDIT_LOG
  ]),
  [ROLE.USER]: new Set([PERMISSION.USE_APP])
});

export function normalizeRoles(value) {
  const roles = Array.isArray(value) ? value : [];
  return [...new Set(roles.filter(role => Object.values(ROLE).includes(role)))];
}

export function hasRole(profile, role) {
  return normalizeRoles(profile?.roles).includes(role);
}

export function hasPermission(profile, permission) {
  return normalizeRoles(profile?.roles).some(role =>
    ROLE_PERMISSIONS[role]?.has(permission)
  );
}

export function assertPermission(profile, permission) {
  if (!hasPermission(profile, permission)) {
    throw new Error('この操作を行う権限がありません。');
  }
}

export function canApproveOwnAdminRemoval(profile, targetUid) {
  return Boolean(profile?.uid && profile.uid === targetUid);
}
