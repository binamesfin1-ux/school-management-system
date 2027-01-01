const WORKSPACE_BY_ROLE = Object.freeze({
  academics: '/academics',
  registrar: '/registrar',
  cafeteria_manager: '/cafeteria',
  homeroom_teacher: '/teacher',
  subject_teacher: '/teacher'
});

function staffWorkspaceBase(role) {
  return WORKSPACE_BY_ROLE[role] || '/admin';
}

function staffAbsencePath(role) {
  if (role === 'cafeteria_manager') return '/admin/absence';
  return `${staffWorkspaceBase(role)}/absence`;
}

module.exports = { staffWorkspaceBase, staffAbsencePath };
