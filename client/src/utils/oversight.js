// Which pages of a specialist workspace the director is allowed to open, keyed
// by nav segment. The specialist roles own this map: it lives per school on the
// server (School.directorOversight) behind each workspace's '/oversight'
// endpoints and is edited from that workspace's Overview page. These defaults
// mirror the server (routes/academics.js, routes/registrar.js) so the
// director's layout never flashes a page before the real answer arrives.
export const OVERSIGHT_DEFAULTS = {
  academics: { chat: false },
  registrar: { chat: false }
};

// Sub-routes fold back onto the nav entry that owns them, so hiding "Exams"
// also hides its question/results/analytics deep links.
const SEGMENT_ALIASES = {
  academics: {
    'student-marks': 'students',
    'student-edit': 'students',
    'teacher-add': 'teachers',
    'teacher-edit': 'teachers',
    'teacher': 'teachers',
    'exam-questions': 'exams',
    'exam-results': 'exams',
    'exam-live': 'exams',
    'exam-analytics': 'exams'
  },
  registrar: {
    'student-add': 'students',
    'student-edit': 'students'
  }
};

// First path segment after the workspace prefix:
// /academics/exam-results/123 → 'exam-results'.
export function workspaceSegment(pathname) {
  return pathname.split('/')[2] || 'dashboard';
}

// The oversight key a segment answers to ('dashboard' and unknown segments are
// not keys, so they are never hidden).
export function oversightKey(workspace, segment) {
  return SEGMENT_ALIASES[workspace]?.[segment] || segment;
}

// True when the director may open this segment under the given pages map.
export function oversightAllows(workspace, segment, pages) {
  return pages[oversightKey(workspace, segment)] !== false;
}

export function oversightEndpoint(workspace) {
  return workspace === 'academics' ? '/academics/oversight' : '/registrar/oversight';
}
