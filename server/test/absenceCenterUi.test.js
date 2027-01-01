const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');

const page = read('client/src/pages/student/NewLeave.jsx');
const utils = read('client/src/pages/student/leaveUtils.js');
const form = read('client/src/components/leave/LeaveRequestForm.jsx');
const card = read('client/src/components/leave/LeaveRequestCard.jsx');
const details = read('client/src/components/leave/LeaveDetailsModal.jsx');
const css = read('client/src/pages/student/leave.css');
const app = read('client/src/App.jsx');
const absenceRoute = read('server/src/routes/absence.js');
const absenceService = read('server/src/services/absenceAttendance.js');
const adminAbsence = read('client/src/pages/admin/AbsenceManage.jsx');
const studentsPage = read('client/src/pages/admin/Students.jsx');
const studentDrawer = read('client/src/components/students/StudentAbsenceDrawer.jsx');
const reportCard = read('client/src/components/report/ReportCardDocument.jsx');
const serverIndex = read('server/src/index.js');

describe('Absence & Leave Center UI contracts', () => {
  it('keeps the existing student route instead of adding a parallel page', () => {
    assert.match(app, /const StudentNewLeave = lazy\(\(\) => import\('\.\/pages\/student\/NewLeave'\)\)/);
    assert.match(app, /<Route path="leave" element=\{<StudentNewLeave \/>\}/);
  });

  it('renders the two workflows and the real request surfaces', () => {
    assert.match(page, /Leave &amp; Absence Center/);
    assert.match(page, /Explain an absence that already happened/);
    assert.match(page, /ask for permission before a planned/);
    assert.match(page, /My Requests/);
    assert.match(page, /Your request history starts here/);
    assert.match(page, /No requests found/);
    assert.match(page, /We couldn&apos;t load your requests/);
    assert.match(page, /How review works/);
    assert.match(page, /Upcoming approved leave/);
    assert.match(page, /Request limits/);
    assert.match(page, /lv-entry-grid/);
    assert.match(page, /import '\.\/leave\.css'/);
    assert.match(page, /import LeaveRequestForm/);
    assert.match(page, /import LeaveRequestCard/);
    assert.match(page, /import LeaveDetailsModal/);
  });

  it('uses only the two canonical student request types and real statuses', () => {
    assert.match(utils, /ABSENCE_EXPLANATION = 'absence_explanation'/);
    assert.match(utils, /LEAVE_PERMISSION = 'leave_permission'/);
    assert.match(utils, /value: ABSENCE_EXPLANATION/);
    assert.match(utils, /value: LEAVE_PERMISSION/);
    assert.doesNotMatch(utils, /value: 'sick_card'/);
    assert.match(utils, /workflowLabel: 'Explain an Absence'/);
    assert.match(utils, /workflowLabel: 'Request Leave Permission'/);
    assert.match(utils, /label: 'Pending review'/);
    assert.match(utils, /label: 'Awaiting parent'/);
    assert.match(utils, /label: 'Approved'/);
    assert.match(utils, /label: 'Declined'/);
    assert.match(utils, /label: 'Revoked'/);
    assert.doesNotMatch(utils, /cancelled/i);
    assert.doesNotMatch(page, /cancelled/i);
  });

  it('defines all six structured reason categories', () => {
    for (const category of ['sick_medical', 'family_emergency', 'personal_reasons', 'family_reasons', 'bereavement', 'other']) {
      assert.match(utils, new RegExp(`value: '${category}'`));
    }
    assert.match(utils, /label: 'Sick \/ Medical'/);
    assert.match(utils, /label: 'Family Emergency'/);
    assert.match(utils, /label: 'Personal Reasons'/);
    assert.match(utils, /label: 'Family Reasons'/);
    assert.match(utils, /label: 'Bereavement'/);
  });

  it('derives summaries, filters and next leave from the API response', () => {
    assert.match(page, /const summary = useMemo\(\(\) => buildSummary\(requests\)/);
    assert.match(page, /const counts = useMemo\(\(\) => filterCounts\(requests\)/);
    assert.match(page, /filterRequests\(requests, \{ filter, type: typeFilter, query, sort \}\)/);
    assert.match(page, /nextApprovedLeave\(requests\)/);
    assert.match(page, /summary\[item\.key\]/);
    assert.match(page, /TYPE_FILTERS/);
    assert.doesNotMatch(page, /setSummary|mock|fake/i);
  });

  it('has labelled controls, validation and accessible live regions', () => {
    assert.match(form, /<fieldset className="lv-type-fieldset">/);
    assert.match(form, /<legend>/);
    assert.match(form, /Reason category/);
    assert.match(form, /aria-invalid=\{Boolean\(errorFor\('fromDate'\)\)\}/);
    assert.match(form, /aria-invalid=\{Boolean\(errorFor\('toDate'\)\)\}/);
    assert.match(form, /aria-invalid=\{Boolean\(errorFor\('reasonCategory'\)\)\}/);
    assert.match(form, /aria-invalid=\{Boolean\(errorFor\('reason'\)\)\}/);
    assert.match(form, /aria-invalid=\{Boolean\(errorFor\('file'\)\)\}/);
    assert.match(form, /role="alert"/);
    assert.match(form, /maxLength=\{maxReasonLength\}/);
    assert.match(form, /validateDraft\(draft/);
    assert.match(form, /calendarDays\(fromDate, toDate\)/);
    assert.match(form, /min=\{fromDate \|\| bounds\.min \|\| undefined\}/);
    assert.match(form, /aria-live="polite"/);
    assert.match(page, /aria-live=\{toast\.type === 'error' \? 'assertive' : 'polite'\}/);
    assert.match(page, /aria-pressed=\{filter === item\.key\}/);
    assert.match(page, /aria-pressed=\{typeFilter === item\.key\}/);
    assert.match(page, /role=\{toast\.type === 'error' \? 'alert' : 'status'\}/);
    assert.doesNotMatch(page, /window\.(alert|confirm|prompt)/);
    assert.doesNotMatch(form, /window\.(alert|confirm|prompt)/);
  });

  it('enforces past explanations, future leave and honest calendar-day duration', () => {
    assert.match(form, /An absence explanation is for dates that have already happened/);
    assert.match(form, /Leave permission is for future dates/);
    assert.match(form, /dateBoundsFor\(type, today\)/);
    assert.match(utils, /An absence explanation can only cover dates that have already occurred/);
    assert.match(utils, /Leave permission must start today or later/);
    assert.match(utils, /Math\.floor\(\(end - start\) \/ 86400000\) \+ 1/);
    assert.match(utils, /calendar day/);
    assert.match(page, /Duration is counted in calendar days/);
    assert.match(page, /weekends and school holidays are skipped/);
  });

  it('submits both canonical workflows and preserves user input on failure', () => {
    assert.match(form, /new FormData\(\)/);
    assert.match(form, /form\.append\('requestType', type\)/);
    assert.match(form, /form\.append\('reasonCategory', reasonCategory\)/);
    assert.match(form, /form\.append\('document', file\)/);
    assert.match(form, /await api\.post\('\/absence', form\)/);
    assert.match(form, /Your answers are still here/);
    assert.match(form, /Only clear the form after the server confirms/);
    assert.match(form, /response\.data\?\.request/);
    assert.match(form, /setSubmitting\(false\)/);
    assert.doesNotMatch(form, /approved|declined/i);
  });

  it('accepts only PDF, JPG and PNG supporting documents', () => {
    assert.match(form, /accept="application\/pdf,image\/jpeg,image\/png,\.pdf,\.jpg,\.jpeg,\.png"/);
    assert.match(form, /isPdfFile/);
    assert.match(utils, /application\\\/pdf/);
    assert.match(utils, /Choose a PDF, JPG or PNG document/);
    assert.match(details, /isPdfFile/);
    assert.match(details, /lv-detail-pdf/);
  });

  it('uses the existing student socket for live refreshes, not a second connection', () => {
    assert.match(page, /import \{ useCall \} from '\.\.\/\.\.\/components\/CallSystem'/);
    assert.match(page, /const \{ subscribe \} = useCall\(\) \|\| \{\}/);
    assert.match(page, /message\.type !== 'absence_request'/);
    assert.match(page, /loadWorkspace\(\{ silent: true \}\)/);
    assert.match(read('client/src/components/CallSystem.jsx'), /const subscribe = useCallback/);
    assert.doesNotMatch(page, /new WebSocket/);
  });

  it('opens details in the shared accessible modal and links attachments through the API', () => {
    assert.match(details, /import Modal from '\.\.\/ui\/Modal'/);
    assert.match(details, /<Modal/);
    assert.match(details, /assetUrl\(request\.fileUrl\)/);
    assert.match(details, /timelineFor\(request\)/);
    assert.match(details, /Request activity/);
    assert.match(details, /reviewedAt \|\| request\.approvedAt/);
    assert.match(details, /statusDescription\(request\)/);
    assert.match(details, /noteFor\(request\)/);
    assert.match(details, /attendanceOutcome/);
    assert.match(details, /Reason category/);
    assert.match(details, /onError=\{\(\) => setFailed\(true\)\}/);
    assert.doesNotMatch(details, /fake|mock|estimated/i);
    assert.match(card, /View details/);
    assert.match(card, /noteFor\(request\)/);
    assert.match(card, /attendanceOutcome/);
    assert.match(card, /reasonCategoryLabel/);
    assert.match(card, /aria-label=\{`View details for this/);
  });

  it('defines responsive, themed, reduced-motion visual rules', () => {
    assert.match(css, /var\(--card-bg\)/);
    assert.match(css, /@media \(max-width: 1100px\)/);
    assert.match(css, /@media \(max-width: 920px\)/);
    assert.match(css, /@media \(max-width: 700px\)/);
    assert.match(css, /@media \(max-width: 520px\)/);
    assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
    assert.match(css, /min-width: 0/);
    assert.match(css, /overflow-wrap: anywhere/);
    assert.match(css, /\.lv-type-option:focus-within/);
    assert.match(css, /\.lv-skeleton/);
    assert.match(css, /\.lv-state/);
    assert.match(css, /\.lv-toast/);
    assert.match(css, /\.lv-detail-attachment-error/);
    assert.match(css, /\.lv-entry-grid/);
    assert.match(css, /\.lv-attendance-outcome/);
    assert.match(css, /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);
  });

  it('backs the page with server-side validation, routing and file checks', () => {
    assert.match(absenceRoute, /const MAX_REASON_LENGTH = 2000/);
    assert.match(absenceRoute, /const MAX_ABSENCE_DAYS = 366/);
    assert.match(absenceRoute, /const STUDENT_REQUEST_TYPES = \[ABSENCE_EXPLANATION, LEAVE_PERMISSION\]/);
    assert.match(absenceRoute, /const REASON_CATEGORY_VALUES/);
    assert.match(absenceRoute, /function parseDateOnly/);
    assert.match(absenceRoute, /findOverlappingRequest/);
    assert.match(absenceRoute, /status: \{ \$in: \['pending', 'pending_approval', 'approved'\] \}/);
    assert.match(absenceRoute, /homeroomTeachers/);
    assert.match(absenceRoute, /fileUrl: r\.filePath/);
    assert.match(absenceRoute, /router\.get\('\/:id\/file', requireAbsenceFileViewer/);
    assert.match(absenceRoute, /request\.studentId !== req\.session\.student_id/);
    assert.match(absenceRoute, /createStudentNotification/);
    assert.match(absenceRoute, /Decision must be approve or reject/);
    assert.match(absenceRoute, /applyApprovedLeave/);
    assert.match(absenceRoute, /applyApprovedExplanation/);
    assert.match(absenceRoute, /revokeAttendance/);
    assert.match(absenceRoute, /router\.post\('\/:id\/revoke'/);
    assert.match(absenceRoute, /attendanceSummary/);
    assert.match(absenceRoute, /DOCUMENT_SIGNATURES/);
    assert.match(absenceRoute, /\.pdf': \[0x25, 0x50, 0x44, 0x46\]/);
    assert.match(absenceRoute, /canStaffDecide/);
    assert.match(absenceRoute, /router\.get\('\/students'/);
    assert.match(absenceRoute, /router\.get\('\/student-requests'/);
    assert.match(absenceRoute, /router\.post\('\/student-request'/);
    assert.match(absenceService, /applyApprovedLeave/);
    assert.match(absenceService, /applyApprovedExplanation/);
    assert.match(absenceService, /revokeAttendance/);
    assert.match(absenceService, /granted_leave/);
    assert.match(absenceService, /statusHistory/);
    assert.match(absenceService, /holiday/i);
  });

  it('gives staff a real student entry point without a parallel subsystem', () => {
    assert.match(studentsPage, /import StudentAbsenceDrawer/);
    assert.match(studentsPage, /label: 'Absence & leave'/);
    assert.match(studentsPage, /<StudentAbsenceDrawer/);
    assert.match(studentDrawer, /api\.get\('\/absence\/student-requests'/);
    assert.match(studentDrawer, /api\.post\('\/absence\/student-request'/);
    assert.match(studentDrawer, /ABSENCE_EXPLANATION/);
    assert.match(studentDrawer, /LEAVE_PERMISSION/);
    assert.match(studentDrawer, /reasonCategory/);
    assert.match(studentDrawer, /attendanceOutcome/);
    assert.doesNotMatch(studentDrawer, /mock|fake|setRequests\(\[\s*\{/i);
  });

  it('filters the staff queue by workflow as well as status', () => {
    assert.match(adminAbsence, /const TYPE_FILTERS/);
    assert.match(adminAbsence, /leave_permission/);
    assert.match(adminAbsence, /absence_explanation/);
    assert.match(adminAbsence, /params\.requestType = typeFilter/);
    assert.match(adminAbsence, /CATEGORY_LABEL/);
    assert.match(adminAbsence, /attendanceLine/);
    assert.match(adminAbsence, /View attachment/);
    assert.match(adminAbsence, /isPdf/);
  });

  it('shows approved explanations without turning them into leave', () => {
    assert.match(reportCard, /Explained absences/);
    assert.match(reportCard, /approvedExplanations/);
  });

  it('keeps staff attachment previews on the authenticated endpoint', () => {
    assert.match(adminAbsence, /import api, \{ assetUrl \} from '\.\.\/\.\.\/api'/);
    assert.match(adminAbsence, /r\.fileUrl/);
    assert.match(adminAbsence, /assetUrl\(imgModal\.fileUrl\)/);
    assert.doesNotMatch(adminAbsence, /imgModal\.filePath/);
    assert.match(serverIndex, /OWNER_CHECKED_UPLOAD_DIRS/);
    assert.match(serverIndex, /'absence', 'assignments'/);
  });
});
