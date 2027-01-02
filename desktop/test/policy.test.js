const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  START_PATH,
  EXAM_SESSION_PATH,
  SHELL_NAME,
  DEFAULT_SERVER_URL,
  DEFAULT_API_URL,
  normalizeServerUrl,
  originOf,
  isSameOrigin,
  apiOriginFor,
  buildStartUrl,
  buildExamResumeUrl,
  buildProbeUrl
} = require('../src/policy');

// The shell is only allowed to load the school's own origin. These tests keep
// that boundary honest: a typo in the setup screen or a redirect to another host
// must be rejected rather than silently opening a second site.

describe('server address normalisation', () => {
  test('keeps the origin and drops path, query, hash and trailing slash', () => {
    assert.equal(
      normalizeServerUrl(' https://Exams.School.edu.et/app/login?next=/x#top '),
      'https://exams.school.edu.et'
    );
    assert.equal(normalizeServerUrl('http://10.0.0.5:8080/'), 'http://10.0.0.5:8080');
    assert.equal(normalizeServerUrl('https://exams.school.edu.et:8443'), 'https://exams.school.edu.et:8443');
  });

  test('refuses anything that is not a plain http(s) address', () => {
    assert.equal(normalizeServerUrl(''), '');
    assert.equal(normalizeServerUrl('   '), '');
    assert.equal(normalizeServerUrl('not a url'), '');
    assert.equal(normalizeServerUrl('javascript:alert(1)'), '');
    assert.equal(normalizeServerUrl('file:///etc/passwd'), '');
    assert.equal(normalizeServerUrl('ftp://exams.school.edu.et'), '');
    assert.equal(normalizeServerUrl('https://user:pass@exams.school.edu.et'), '');
    assert.equal(normalizeServerUrl(null), '');
    assert.equal(normalizeServerUrl(42), '');
  });
});

describe('same-origin navigation', () => {
  test('accepts the school app on any path', () => {
    assert.equal(isSameOrigin('https://exams.school.edu.et/student/exams', 'https://exams.school.edu.et'), true);
    assert.equal(isSameOrigin('https://exams.school.edu.et/', 'https://exams.school.edu.et/app'), true);
  });

  test('refuses another host, scheme or port', () => {
    assert.equal(isSameOrigin('https://evil.example/login', 'https://exams.school.edu.et'), false);
    assert.equal(isSameOrigin('https://sub.exams.school.edu.et/login', 'https://exams.school.edu.et'), false);
    assert.equal(isSameOrigin('http://exams.school.edu.et/login', 'https://exams.school.edu.et'), false);
    assert.equal(isSameOrigin('https://exams.school.edu.et:8443/login', 'https://exams.school.edu.et:443'), false);
    assert.equal(isSameOrigin('javascript:alert(1)', 'https://exams.school.edu.et'), false);
  });
});

describe('entry points', () => {
  test('the shell starts on the login page and probes the health endpoint', () => {
    assert.equal(START_PATH, '/login');
    assert.equal(SHELL_NAME, 'Exam Center');
    assert.equal(buildStartUrl('https://exams.school.edu.et/'), 'https://exams.school.edu.et/login');
    assert.equal(buildProbeUrl('https://exams.school.edu.et'), 'https://exams.school.edu.et/api/health');
    assert.equal(buildStartUrl('nonsense'), '');
    assert.equal(buildProbeUrl(''), '');
  });

  test('the built-in hosted client keeps the Vercel page origin and Render API origin', () => {
    assert.equal(DEFAULT_SERVER_URL, 'https://school-management-system-beta-umber.vercel.app');
    assert.equal(DEFAULT_API_URL, 'https://srms-kwm7.onrender.com');
    assert.equal(apiOriginFor(DEFAULT_SERVER_URL), DEFAULT_API_URL);
    assert.equal(apiOriginFor(`${DEFAULT_SERVER_URL}/`), DEFAULT_API_URL);
    assert.equal(buildStartUrl(DEFAULT_SERVER_URL), `${DEFAULT_SERVER_URL}/login`);
    assert.equal(buildProbeUrl(DEFAULT_SERVER_URL), `${DEFAULT_API_URL}/api/health`);
    assert.equal(apiOriginFor('https://exams.school.edu.et'), 'https://exams.school.edu.et');
    assert.equal(apiOriginFor('nonsense'), '');
  });

  test('originOf only reports real web origins', () => {
    assert.equal(originOf('https://exams.school.edu.et/a/b'), 'https://exams.school.edu.et');
    assert.equal(originOf('about:blank'), '');
    assert.equal(originOf('not a url'), '');
  });
});

describe('resuming a power-failure sitting', () => {
  test('an exam id opens the sitting page instead of the login page', () => {
    assert.equal(EXAM_SESSION_PATH, '/student/exam-session');
    assert.equal(
      buildExamResumeUrl('https://exams.school.edu.et', '507f1f77bcf86cd799439011'),
      'https://exams.school.edu.et/student/exam-session/507f1f77bcf86cd799439011'
    );
  });

  test('a malformed id or address is refused rather than pasted into a URL', () => {
    assert.equal(buildExamResumeUrl('https://exams.school.edu.et', '../admin'), '');
    assert.equal(buildExamResumeUrl('https://exams.school.edu.et', 'abc/def'), '');
    assert.equal(buildExamResumeUrl('https://exams.school.edu.et', ''), '');
    assert.equal(buildExamResumeUrl('not a url', '507f1f77bcf86cd799439011'), '');
    assert.equal(buildExamResumeUrl('https://exams.school.edu.et', null), '');
  });
});
