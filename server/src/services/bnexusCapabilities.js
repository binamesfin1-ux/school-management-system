// ---------------------------------------------------------------------------
// BnexusAI capability registry.
//
// This is the single, declarative catalogue of every operation the assistant can
// discover for a role. It is metadata only: it never grants access. The tool
// layer (bnexusTools.js) still performs the authoritative permission and
// data-scope checks with the verified session context.
//
// Keeping the catalogue in one place means:
//   * the agent can only plan with tools the role actually has,
//   * the UI quick actions and capability discovery cannot drift from the tools,
//   * risk/confirmation metadata is consistent for every operation,
//   * adding a module/tool is one entry, not a rewrite of a giant prompt.
// ---------------------------------------------------------------------------

const CAPABILITIES = [
  // ---- Student self-service -------------------------------------------------
  {
    tool: 'self_profile',
    module: 'Student records',
    label: 'My profile',
    prompt: 'Show me my profile.',
    roles: ['student'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "The signed-in student's own profile, class placement and 90-day attendance summary.",
    scope: 'Own student record only.',
    inputs: [],
    result: 'Profile summary and attendance figures.',
    href: '/student/profile'
  },
  {
    tool: 'self_marks',
    module: 'Academics',
    label: 'My results',
    prompt: 'How am I doing this semester?',
    roles: ['student'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "The signed-in student's own marks, subject averages, pass mark and standing.",
    scope: 'Own marks only.',
    inputs: [],
    result: 'Subject averages and pass/fail standing.',
    href: '/student/report-card'
  },
  {
    tool: 'self_attendance',
    module: 'Attendance',
    label: 'My attendance',
    prompt: 'Show my attendance and absences.',
    roles: ['student'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "The signed-in student's own attendance rate, absences, lateness and recent records.",
    scope: 'Own attendance only.',
    inputs: [],
    result: 'Attendance rate and recent absence records.',
    href: '/student/attendance'
  },
  {
    tool: 'self_performance',
    module: 'Academics',
    label: 'Explain my performance',
    prompt: 'How has my performance changed?',
    roles: ['student'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "The signed-in student's own semester-to-semester performance trend and practice-quiz history.",
    scope: 'Own records only.',
    inputs: [],
    result: 'Performance trend and recent practice scores.',
    href: '/student/analytics'
  },
  {
    tool: 'self_subjects',
    module: 'Academic structure',
    label: 'My subjects',
    prompt: 'What subjects am I taking?',
    roles: ['student'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "The subjects configured for the signed-in student's grade and which have marks recorded.",
    scope: 'Own grade configuration only.',
    inputs: [],
    result: 'Subject list with decisive/non-decisive classification.',
    href: '/student/subjects'
  },
  {
    tool: 'self_history',
    module: 'Student records',
    label: 'My academic history',
    prompt: 'Explain my academic history.',
    roles: ['student'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "The signed-in student's own academic and status history, plus published report-card count.",
    scope: 'Own history only.',
    inputs: [],
    result: 'Academic and status timeline.',
    href: '/student/analytics'
  },
  {
    tool: 'self_practice',
    module: 'Learning',
    label: 'My practice scores',
    prompt: 'How are my practice quizzes going?',
    roles: ['student'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "The signed-in student's completed practice quizzes and scores.",
    scope: 'Own practice records only.',
    inputs: [],
    result: 'Recent practice-quiz results.',
    href: '/student/practice-quiz'
  },
  {
    tool: 'self_timetable',
    module: 'Timetable',
    label: 'My timetable',
    prompt: 'Show my timetable.',
    roles: ['student'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "The published timetable for the signed-in student's grade, section and stream.",
    scope: 'Own class timetable only.',
    inputs: [],
    result: 'Weekly schedule with subjects, teachers and rooms.',
    href: '/student/timetable'
  },
  {
    tool: 'self_assignments',
    module: 'Assignments',
    label: 'My assignments',
    prompt: 'What assignments do I still need to do?',
    roles: ['student'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "Published assignments for the signed-in student's class with submission and grading status.",
    scope: 'Own class assignments and own submissions only.',
    inputs: [],
    result: 'Assignment list with pending/overdue/submitted state.',
    href: '/student/assignments'
  },
  {
    tool: 'self_report_card',
    module: 'Report cards',
    label: 'My report card',
    prompt: 'Show my published report card.',
    roles: ['student'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "The signed-in student's published report cards and official subject results.",
    scope: 'Own published report cards only.',
    inputs: [],
    result: 'Published report-card averages, result and subject table.',
    href: '/student/report-card'
  },
  {
    tool: 'leave_requests',
    module: 'Leave & absence',
    label: 'Leave requests',
    prompt: 'Show my leave requests and what still needs approval.',
    roles: ['student', 'homeroom_teacher', 'academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Leave/absence requests: the student\'s own, the staff member\'s own, and the approval queue the role may decide.',
    scope: 'Own requests plus the approver queue for the role.',
    inputs: [],
    result: 'Request counts and approval queue.',
    href: '/student/leave'
  },
  {
    tool: 'upcoming_events',
    module: 'Events',
    label: 'Upcoming events',
    prompt: 'What events are coming up at school?',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'cafeteria_manager', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Published school events in the next 60 days, filtered to the user\'s audience.',
    scope: 'Published events visible to the signed-in user.',
    inputs: [],
    result: 'Event calendar table.',
    href: '/student/calendar'
  },

  // ---- Teaching -------------------------------------------------------------
  {
    tool: 'my_class',
    module: 'Teaching',
    label: 'My class',
    prompt: 'Give me an overview of my class.',
    roles: ['homeroom_teacher', 'subject_teacher'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "A teacher's own assigned class roster and attendance overview.",
    scope: 'Only the teacher\'s assigned grade/section or subject classes.',
    inputs: [],
    result: 'Class roster and attendance risks.',
    href: '/teacher/dashboard'
  },
  {
    tool: 'my_subject_marks',
    module: 'Academics',
    label: 'My subject performance',
    prompt: 'How are my students doing in my subject?',
    roles: ['homeroom_teacher', 'subject_teacher'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "Performance for the teacher's assigned subject classes, including missing marks and students below the pass mark.",
    scope: 'Only the teacher\'s assigned classes/subjects.',
    inputs: [],
    result: 'Subject performance table.',
    href: '/teacher/exams'
  },
  {
    tool: 'at_risk',
    module: 'Teaching',
    label: 'Students needing attention',
    prompt: 'Which of my students need academic attention?',
    roles: ['homeroom_teacher', 'subject_teacher'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "Students in the teacher's own classes who are below the pass mark or below 80% attendance.",
    scope: 'Only the teacher\'s assigned classes.',
    inputs: [],
    result: 'At-risk student table with the evidence.',
    href: '/teacher/dashboard'
  },
  {
    tool: 'my_timetable',
    module: 'Timetable',
    label: 'My schedule',
    prompt: 'Show my teaching timetable.',
    roles: ['homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "The signed-in staff member's published teaching timetable.",
    scope: 'Own timetable only.',
    inputs: [],
    result: 'Weekly teaching schedule.',
    href: '/teacher/my-schedule'
  },
  {
    tool: 'my_assignments',
    module: 'Assignments',
    label: 'Assignments to grade',
    prompt: 'Which of my assignments still need grading?',
    roles: ['homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: "Published assignments in the user's scope and submissions still needing grading.",
    scope: 'Teacher: own assignments/subjects. Leadership: school scope.',
    inputs: [],
    result: 'Assignment grading table.',
    href: '/teacher/assignments'
  },
  {
    tool: 'exams_awaiting_marks',
    module: 'Exams',
    label: 'Exams awaiting marks',
    prompt: 'Which exams are still awaiting marks?',
    roles: ['homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Active or closed exams with missing marks or no subject assignment, using the real mark records.',
    scope: 'Teacher: own exams/subjects. Leadership: school scope.',
    inputs: [],
    result: 'Mark-entry gap table.',
    href: '/teacher/exams'
  },

  // ---- Registrar ------------------------------------------------------------
  {
    tool: 'admissions',
    module: 'Admissions',
    label: 'Admissions',
    prompt: 'Summarize admission requests.',
    roles: ['registrar'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Admission/registration request counts and the latest applications.',
    scope: 'Registrar workspace, own school only.',
    inputs: [],
    result: 'Admissions summary and application table.',
    href: '/registrar/admissions'
  },
  {
    tool: 'pending_applications',
    module: 'Admissions',
    label: 'Applications to review',
    prompt: 'Show the applications waiting for review and their missing documents.',
    roles: ['registrar', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Applications awaiting review with the real missing-document checklist.',
    scope: 'Registrar/director, own school only.',
    inputs: [],
    result: 'Application queue with missing requirements.',
    href: '/registrar/admissions'
  },
  {
    tool: 'transfers',
    module: 'Transfers',
    label: 'Transfers',
    prompt: 'List transfer records.',
    roles: ['registrar'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Transfer requests involving the school and their workflow status.',
    scope: 'Registrar workspace, own school only.',
    inputs: [],
    result: 'Transfer records table.',
    href: '/registrar/transfers'
  },

  // ---- Academics ------------------------------------------------------------
  {
    tool: 'academic_year_status',
    module: 'Academic structure',
    label: 'Academic year status',
    prompt: 'What is the status of the current academic year?',
    roles: ['academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'The current academic year lifecycle, dates and a configuration readiness checklist.',
    scope: 'Academic configuration for the school.',
    inputs: [],
    result: 'Academic-year readiness table.',
    href: '/academics/structure'
  },
  {
    tool: 'promotion_readiness',
    module: 'Promotion',
    label: 'Promotion readiness',
    prompt: 'Are we ready to promote students this year?',
    roles: ['academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Year-end promotion preview computed by the authoritative promotion service, including blockers and Grade 10 stream choices.',
    scope: 'School cohort, academic leadership only.',
    inputs: [],
    result: 'Promotion counts, blockers and stream-selection gaps.',
    href: '/academics/structure'
  },
  {
    tool: 'school_health_check',
    module: 'Diagnostics',
    label: 'Run school health check',
    prompt: 'Run a school health check and tell me what needs attention.',
    roles: ['academics', 'registrar', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Cross-module diagnostic scan of academic configuration, exams, marks, report cards, registration and data integrity, with evidence-backed findings.',
    scope: 'Role-appropriate modules only: registrar sees registration/data quality, academics sees academic configuration, director sees the whole school.',
    inputs: [],
    result: 'Readiness checks, classified findings and recommended next steps.',
    href: '/academics/structure'
  },
  {
    tool: 'school_performance',
    module: 'Analytics',
    label: 'Performance analysis',
    prompt: 'Summarize school performance.',
    roles: ['academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'School-wide performance, pass rate, top performers and subjects below half pass.',
    scope: 'School-wide, academic leadership only.',
    inputs: [],
    result: 'Performance summary and tables.',
    href: '/admin/analytics-report'
  },

  // ---- Whole-school / director ---------------------------------------------
  {
    tool: 'search_students',
    module: 'Student records',
    label: 'Search students',
    prompt: 'Find students in Grade 10 section A.',
    roles: ['registrar', 'academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Find or list students by grade, section, name, ID or status, with a bounded result set.',
    scope: 'School-scoped student records; registrar/academics/director only.',
    inputs: [
      { name: 'grade', type: 'number', required: false, description: 'Grade 0-12' },
      { name: 'section', type: 'string', required: false, description: 'Single section letter' },
      { name: 'q', type: 'string', required: false, description: 'Name or student ID' },
      { name: 'status', type: 'string', required: false, description: 'active, transferred, graduated, withdrawn, suspended or inactive' }
    ],
    result: 'Student table (first 20 matches).',
    href: '/admin/students'
  },
  {
    tool: 'get_student',
    module: 'Student records',
    label: 'Student record',
    prompt: 'Summarize a student record.',
    roles: ['registrar', 'academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'One student\'s record summary with average and attendance.',
    scope: 'School-scoped; requires student view permission.',
    inputs: [
      { name: 'studentId', type: 'string', required: false, description: 'Student ID' },
      { name: 'q', type: 'string', required: false, description: 'Name or ID search' }
    ],
    result: 'Student profile summary.',
    href: '/admin/students'
  },
  {
    tool: 'get_student_history',
    module: 'Student records',
    label: 'Student history',
    prompt: 'Show the academic history of this student.',
    roles: ['registrar', 'academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'One student\'s academic and status timeline.',
    scope: 'School-scoped; requires student history permission.',
    inputs: [
      { name: 'studentId', type: 'string', required: false, description: 'Student ID' },
      { name: 'q', type: 'string', required: false, description: 'Name or ID search' }
    ],
    result: 'Academic and status history tables.',
    href: '/admin/students'
  },
  {
    tool: 'data_quality',
    module: 'Data quality',
    label: 'Data quality',
    prompt: 'Find incomplete student records and data issues.',
    roles: ['registrar', 'academics', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Duplicate, incomplete, missing-mark and attendance problems computed from live records.',
    scope: 'School data; role-appropriate leadership only.',
    inputs: [],
    result: 'Data-quality issue counts and evidence tables.',
    href: '/admin/students'
  },
  {
    tool: 'attendance_analysis',
    module: 'Attendance',
    label: 'Attendance analysis',
    prompt: 'Analyze attendance trends.',
    roles: ['academics', 'admin', 'director', 'registrar'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'School attendance rate and attendance by grade over the analytics window.',
    scope: 'School-wide attendance summary.',
    inputs: [],
    result: 'Attendance rate and grade table.',
    href: '/admin/attendance'
  },
  {
    tool: 'enrollment_analysis',
    module: 'Enrollment',
    label: 'Enrollment analysis',
    prompt: 'Compare enrollment and admissions.',
    roles: ['academics', 'admin', 'director', 'registrar'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Enrollment counts by grade and status, plus admissions in the current calendar year.',
    scope: 'School enrollment summary.',
    inputs: [],
    result: 'Enrollment totals and grade table.',
    href: '/admin/students'
  },
  {
    tool: 'school_overview',
    module: 'Analytics',
    label: 'School overview',
    prompt: 'Give me an overview of the school.',
    roles: ['admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Director-level school totals, pass rate and school average.',
    scope: 'Whole school, director only.',
    inputs: [],
    result: 'School overview statistics.',
    href: '/admin/dashboard'
  },
  {
    tool: 'staff_directory',
    module: 'Staff',
    label: 'Staff directory',
    prompt: 'Show me the staff directory.',
    roles: ['academics', 'registrar', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Active staff, roles, departments and teaching assignments; contact details only for academic leadership.',
    scope: 'School staff directory; contact fields gated by role.',
    inputs: [],
    result: 'Staff directory table.',
    href: '/admin/teachers'
  },
  {
    tool: 'school_report',
    module: 'Reports',
    label: 'Complete school report',
    prompt: 'Give me a complete school performance and operations report.',
    roles: ['admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Director report combining performance, attendance, admissions, leave, transfers and upcoming events.',
    scope: 'Whole school, director only.',
    inputs: [],
    result: 'Multi-section operational report.',
    href: '/admin/analytics-report'
  },
  {
    tool: 'report_preview',
    module: 'Reports',
    label: 'Preview a report',
    prompt: 'Generate a report preview from live school data.',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Builds a printable report preview from real authorized module data for the current role. No data is invented and nothing is published.',
    scope: 'Exactly the modules and records the role can already read.',
    inputs: [],
    result: 'Report preview card plus the underlying real tables and figures.',
    href: '/admin/analytics-report'
  },

  // ---- Actions: navigation and confirmed writes ----------------------------
  {
    tool: 'navigate',
    module: 'Navigation',
    label: 'Open a page',
    prompt: 'Open the marks page.',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'cafeteria_manager', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Opens a real page in the signed-in user\'s own workspace. Only whitelisted pages the role already has are available; the link is a safe client action, never an arbitrary URL.',
    scope: 'Role-appropriate pages only.',
    inputs: [
      { name: 'page', type: 'string', required: true, description: 'dashboard, profile, notifications, marks, attendance, timetable, assignments, report_cards, exams, students, admissions, transfers, leave, events, subjects, staff, analytics, export or ai_tools' }
    ],
    result: 'A safe "open page" button resolved from the role\'s real route.',
    href: '/'
  },
  {
    tool: 'request_leave',
    module: 'Leave & absence',
    label: 'Request leave',
    prompt: 'Request leave from 2026-12-10 to 2026-12-11 because of a medical appointment.',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'admin', 'director'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Submits a student absence explanation, a future leave permission, or a staff leave request through the same workflow and approver routing as the Leave page.',
    scope: 'Student: own request only. Staff: own leave request only.',
    inputs: [
      { name: 'requestType', type: 'string', required: false, description: 'absence_explanation or leave_permission (students)' },
      { name: 'fromDate', type: 'string', required: true, description: 'First date YYYY-MM-DD' },
      { name: 'toDate', type: 'string', required: false, description: 'Last date YYYY-MM-DD' },
      { name: 'reason', type: 'string', required: true, description: 'Why leave is needed' },
      { name: 'reasonCategory', type: 'string', required: false, description: 'Student category: sick_medical, family_emergency, personal_reasons, bereavement or other' }
    ],
    result: 'Submitted request with its real approval route; nothing is written until confirmed.',
    href: '/student/leave',
    reversible: false,
    consequences: 'Creates a leave/absence request that the stamped approver roles can decide. The requester cannot approve their own request.'
  },
  {
    tool: 'decide_leave',
    module: 'Leave & absence',
    label: 'Decide a leave request',
    prompt: 'Approve leave request <id>.',
    roles: ['homeroom_teacher', 'academics', 'admin', 'director'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Approves or rejects a pending leave/absence request that the signed-in role is actually allowed to decide, then reconciles attendance through the existing workflow.',
    scope: 'Only requests whose server-stamped approver roles include the actor; never the actor\'s own request.',
    inputs: [
      { name: 'requestId', type: 'string', required: true, description: 'Pending request id' },
      { name: 'decision', type: 'string', required: true, description: 'approve or reject' },
      { name: 'remarks', type: 'string', required: false, description: 'Decision remarks' }
    ],
    result: 'Recorded decision plus any attendance reconciliation; nothing is written until confirmed.',
    href: '/admin/absence',
    reversible: false,
    consequences: 'Changes a request\'s status and may mark approved leave days in the attendance register. Audited with the real request id.'
  },
  {
    tool: 'record_attendance',
    module: 'Attendance',
    label: 'Mark attendance',
    prompt: 'Mark Test Student absent today because of illness.',
    roles: ['homeroom_teacher'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Marks one student present, absent, late or excused in the homeroom teacher\'s own class, keeping the family notice in step with the register.',
    scope: 'Only the homeroom teacher\'s own assigned class.',
    inputs: [
      { name: 'q', type: 'string', required: true, description: 'Student name or student ID' },
      { name: 'date', type: 'string', required: true, description: 'Date YYYY-MM-DD, not in the future' },
      { name: 'status', type: 'string', required: true, description: 'present, absent, late or excused' },
      { name: 'reason', type: 'string', required: false, description: 'Optional reason' }
    ],
    result: 'Attendance row with its correction history and family-notice state; nothing is written until confirmed.',
    href: '/teacher/attendance',
    reversible: true,
    consequences: 'Writes the daily register for one student and may notify the family. Audited with the student and date.'
  },
  {
    tool: 'enter_mark',
    module: 'Marks',
    label: 'Enter a mark',
    prompt: 'Enter a mark of 85 for Test Student in Mathematics, semester 1.',
    roles: ['homeroom_teacher', 'subject_teacher', 'academics'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Saves a manual mark for one student, subject and semester using the same responsible-teacher scope and mark notifications as the marks grid.',
    scope: 'Homeroom: own class. Subject teacher: own subject. Academics: school scope. Directors and the registrar cannot write marks.',
    inputs: [
      { name: 'q', type: 'string', required: true, description: 'Student name or student ID' },
      { name: 'subjectName', type: 'string', required: true, description: 'Subject name' },
      { name: 'score', type: 'number', required: true, description: 'Mark 0-100' },
      { name: 'semester', type: 'number', required: false, description: '1 or 2' },
      { name: 'academicYear', type: 'string', required: false, description: 'Academic year label' }
    ],
    result: 'Saved mark and any responsible-teacher notification; nothing is written until confirmed.',
    href: '/teacher/marks-entry',
    reversible: true,
    consequences: 'Overwrites the manual mark for that student, subject and semester and may notify the responsible teacher.'
  },
  {
    tool: 'create_assignment',
    module: 'Assignments',
    label: 'Create an assignment',
    prompt: 'Create a published assignment titled "Fractions practice" for Grade 11 A, due 2026-12-15.',
    roles: ['homeroom_teacher', 'subject_teacher', 'admin', 'director'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Creates a draft or published assignment for the actor\'s own class or subject, with the same ownership rules as the Assignments page.',
    scope: 'Teacher: own homeroom class or assigned subject. Director: school scope.',
    inputs: [
      { name: 'title', type: 'string', required: true, description: 'Assignment title' },
      { name: 'description', type: 'string', required: false, description: 'Instructions' },
      { name: 'gradeLevel', type: 'number', required: false, description: 'Grade 1-12' },
      { name: 'section', type: 'string', required: false, description: 'Section letter' },
      { name: 'subjectName', type: 'string', required: false, description: 'Subject name' },
      { name: 'dueDate', type: 'string', required: false, description: 'Due date YYYY-MM-DD' },
      { name: 'maxScore', type: 'number', required: false, description: 'Maximum score (default 100)' },
      { name: 'status', type: 'string', required: false, description: 'draft or published' }
    ],
    result: 'Created assignment; publishing notifies the class. Nothing is written until confirmed.',
    href: '/teacher/assignments',
    reversible: true,
    consequences: 'Creates an assignment students may see immediately when published.'
  },
  {
    tool: 'grade_submission',
    module: 'Assignments',
    label: 'Grade a submission',
    prompt: 'Grade submission <id> at 18 out of 20 with useful feedback.',
    roles: ['homeroom_teacher', 'subject_teacher', 'admin', 'director'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Grades one real submission for an assignment the actor authored, using the assignment\'s own maximum score.',
    scope: 'Only the author of the assignment (or a director/academic overseer).',
    inputs: [
      { name: 'submissionId', type: 'string', required: false, description: 'Submission id' },
      { name: 'assignmentId', type: 'string', required: false, description: 'Assignment id when locating by student' },
      { name: 'studentId', type: 'string', required: false, description: 'Student id when locating by assignment' },
      { name: 'score', type: 'number', required: false, description: 'Score within the assignment maximum' },
      { name: 'feedback', type: 'string', required: false, description: 'Feedback text' }
    ],
    result: 'Graded submission and its status; nothing is written until confirmed.',
    href: '/teacher/assignments',
    reversible: true,
    consequences: 'Changes the submission score, feedback and grading status.'
  },
  {
    tool: 'submit_assignment',
    module: 'Assignments',
    label: 'Submit my assignment',
    prompt: 'Submit my response to assignment <id>.',
    roles: ['student'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Hands in the signed-in student\'s own written response to an assignment available to their class. File uploads are not supported from chat.',
    scope: 'Own submission only; one submission per assignment.',
    inputs: [
      { name: 'assignmentId', type: 'string', required: true, description: 'Assignment id' },
      { name: 'content', type: 'string', required: true, description: 'Written response' }
    ],
    result: 'Submitted work with late/on-time state; nothing is submitted until confirmed.',
    href: '/student/assignments',
    reversible: false,
    consequences: 'Hands in work that cannot be edited from chat afterwards.'
  },
  {
    tool: 'create_subject',
    module: 'Academic structure',
    label: 'Create a subject',
    prompt: 'Create a subject called "Civics" for Grade 11.',
    roles: ['academics'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Creates a curriculum subject through the existing Subject Center, which enforces duplicate, stream and grade rules.',
    scope: 'Academic coordinator only; the director can read but not edit curriculum.',
    inputs: [
      { name: 'name', type: 'string', required: true, description: 'Subject name' },
      { name: 'gradeLevel', type: 'number', required: true, description: 'Grade 0-13' },
      { name: 'stream', type: 'string', required: false, description: 'Natural Science, Social Science or empty' },
      { name: 'isEes', type: 'boolean', required: false, description: 'Decisive subject' }
    ],
    result: 'Created subject configuration; nothing is written until confirmed.',
    href: '/academics/subjects',
    reversible: true,
    consequences: 'Adds a subject to the school curriculum for a grade and stream.'
  },
  {
    tool: 'generate_report_cards',
    module: 'Report cards',
    label: 'Generate report cards',
    prompt: 'Generate report cards for Grade 11 A.',
    roles: ['academics', 'admin', 'director'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Freezes a class\'s current numbers into draft report cards using the existing report-card service, preserving published cards.',
    scope: 'Academic coordinator or director, own school.',
    inputs: [
      { name: 'grade', type: 'number', required: true, description: 'Grade 1-12' },
      { name: 'section', type: 'string', required: false, description: 'Section letter; empty means all sections' },
      { name: 'academicYear', type: 'string', required: false, description: 'Academic year label' }
    ],
    result: 'Created/updated/unchanged counters and review flags; nothing is generated until confirmed.',
    href: '/academics/report-cards',
    reversible: true,
    consequences: 'Creates or updates draft report cards for the class; published cards are protected.'
  },
  {
    tool: 'save_timetable_slot',
    module: 'Timetable',
    label: 'Schedule a lesson',
    prompt: 'Schedule Mathematics for Grade 11 A on day 1, period 2.',
    roles: ['academics'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Saves one timetable lesson through the existing timetable service, which still checks teacher, room and period conflicts.',
    scope: 'Academic coordinator only.',
    inputs: [
      { name: 'grade', type: 'number', required: true, description: 'Grade 1-12' },
      { name: 'section', type: 'string', required: false, description: 'Section letter' },
      { name: 'day', type: 'number', required: true, description: 'Day 1-7 (Monday-Sunday)' },
      { name: 'period', type: 'number', required: true, description: 'Period 1-20' },
      { name: 'subjectName', type: 'string', required: true, description: 'Subject name' },
      { name: 'teacherId', type: 'string', required: false, description: 'Teacher id' },
      { name: 'room', type: 'string', required: false, description: 'Room' }
    ],
    result: 'Saved lesson entry plus any timetable warnings; nothing is written until confirmed.',
    href: '/academics/timetable',
    reversible: true,
    consequences: 'Adds or replaces a lesson in the class timetable.'
  },
  {
    tool: 'create_event',
    module: 'Events',
    label: 'Create a school event',
    prompt: 'Create a school event titled "Science Fair" on 2026-12-20.',
    roles: ['homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Creates a draft or published school event with the same validation and announcement workflow as the Events page.',
    scope: 'Roles with event management only.',
    inputs: [
      { name: 'title', type: 'string', required: true, description: 'Event title' },
      { name: 'date', type: 'string', required: true, description: 'Start date YYYY-MM-DD' },
      { name: 'time', type: 'string', required: false, description: 'Start time HH:MM' },
      { name: 'location', type: 'string', required: false, description: 'Location' },
      { name: 'category', type: 'string', required: false, description: 'academic, exam, sport, cultural, meeting, ceremony, parent, competition, training, holiday, trip, general or other' },
      { name: 'description', type: 'string', required: false, description: 'Details' },
      { name: 'publish', type: 'boolean', required: false, description: 'Publish immediately' }
    ],
    result: 'Created event and its status; publishing announces it. Nothing is written until confirmed.',
    href: '/admin/events',
    reversible: true,
    consequences: 'Creates an event; publishing may notify the selected audience.'
  },
  {
    tool: 'update_my_profile',
    module: 'Profile',
    label: 'Update my profile',
    prompt: 'Update my profile name and phone number.',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'cafeteria_manager', 'admin', 'director'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Updates the signed-in user\'s own profile: a student\'s name, or a staff member\'s display name, email and phone.',
    scope: 'Own profile only.',
    inputs: [
      { name: 'firstName', type: 'string', required: false, description: 'Student first name' },
      { name: 'lastName', type: 'string', required: false, description: 'Student last name' },
      { name: 'fullName', type: 'string', required: false, description: 'Staff display name' },
      { name: 'email', type: 'string', required: false, description: 'Staff email' },
      { name: 'phone', type: 'string', required: false, description: 'Staff phone' }
    ],
    result: 'Updated own profile; nothing is written until confirmed.',
    href: '/admin/profile',
    reversible: true,
    consequences: 'Changes the signed-in user\'s own display/contact details.'
  },
  {
    tool: 'list_notifications',
    module: 'Notifications',
    label: 'My notifications',
    prompt: 'Show my notifications.',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'cafeteria_manager', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Reads the signed-in user\'s own notification feed and unread warnings, using the same audience and recipient rules as the Notification Center.',
    scope: 'Own notifications and warnings only; never another user\'s inbox or audience.',
    inputs: [
      { name: 'limit', type: 'number', required: false, description: 'Items to show (1-20)' },
      { name: 'offset', type: 'number', required: false, description: 'Skip earlier items' },
      { name: 'unreadOnly', type: 'boolean', required: false, description: 'Show only unread notifications' }
    ],
    result: 'Unread count, recent notifications and unread warnings.',
    href: '/admin/notifications'
  },
  {
    tool: 'mark_notifications_read',
    module: 'Notifications',
    label: 'Mark notifications read',
    prompt: 'Mark all my notifications as read.',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'cafeteria_manager', 'admin', 'director'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Marks one notification, warning or platform notice as read, or all visible items in the signed-in user\'s own feed, after confirmation.',
    scope: 'Only items already visible to the signed-in user; mark-read is recorded on that recipient only.',
    inputs: [
      { name: 'notificationId', type: 'string', required: false, description: 'Notification id (or platform_ann_ id)' },
      { name: 'warningId', type: 'string', required: false, description: 'Student warning id (students only)' },
      { name: 'all', type: 'boolean', required: false, description: 'Mark every visible item read' }
    ],
    result: 'Updated read state for the recipient; nothing changes until confirmed.',
    href: '/admin/notifications',
    reversible: true,
    consequences: 'Changes read/unread state in the signed-in user\'s own notification feed and is audited.'
  },
  {
    tool: 'update_student_contact',
    module: 'Student records',
    label: 'Update student contact',
    prompt: 'Update the email for Test Student to their new address.',
    roles: ['registrar'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Updates a student\'s email or phone using the same validation as the registrar\'s student record.',
    scope: 'Registrar only, own school.',
    inputs: [
      { name: 'q', type: 'string', required: true, description: 'Student name or student ID' },
      { name: 'email', type: 'string', required: false, description: 'New email' },
      { name: 'phone', type: 'string', required: false, description: 'New phone' }
    ],
    result: 'Updated contact details; nothing is written until confirmed.',
    href: '/registrar/students',
    reversible: true,
    consequences: 'Changes the student\'s contact details used by the school and family portal.'
  },
  {
    tool: 'update_student_record',
    module: 'Student records',
    label: 'Edit student record',
    prompt: 'Update the phone for Test Student to +251911234567.',
    roles: ['registrar'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Edits a student\'s biographical, contact, health and address fields with the same validation as the registrar\'s student record.',
    scope: 'Registrar only, own school; placement changes use the separate placement tool.',
    inputs: [
      { name: 'q', type: 'string', required: false, description: 'Student name or student ID' },
      { name: 'studentId', type: 'string', required: false, description: 'Student ID' },
      { name: 'firstName', type: 'string', required: false, description: 'First name' },
      { name: 'lastName', type: 'string', required: false, description: 'Last name' },
      { name: 'email', type: 'string', required: false, description: 'Email address' },
      { name: 'phone', type: 'string', required: false, description: 'Phone number' },
      { name: 'sex', type: 'string', required: false, description: 'M or F' },
      { name: 'age', type: 'number', required: false, description: 'Age 4-100' },
      { name: 'faydaId', type: 'string', required: false, description: 'Fayda ID' },
      { name: 'allergies', type: 'string', required: false, description: 'Comma-separated allergies or a list' },
      { name: 'diet', type: 'string', required: false, description: 'regular, vegetarian, vegan, halal, no-beef, no-pork, gluten-free, diabetic or other' },
      { name: 'dietNote', type: 'string', required: false, description: 'Dietary note' },
      { name: 'address', type: 'object', required: false, description: 'Home address fields (country, region, city, subCity, woreda, kebele, houseNumber, street, postal)' },
      { name: 'emergencyContacts', type: 'array', required: false, description: 'List of emergency contacts with name, relation, phone, altPhone, email, address' },
      { name: 'medicalInfo', type: 'object', required: false, description: 'allergies, medications, conditions, bloodType' }
    ],
    result: 'Updated student fields and labels; nothing is written until confirmed.',
    href: '/registrar/students',
    reversible: true,
    consequences: 'Changes the student\'s biographical, contact, health or address record. Placement is unchanged.'
  },
  {
    tool: 'update_student_placement',
    module: 'Student lifecycle',
    label: 'Change student placement',
    prompt: 'Move STU1001 to Grade 11 Section B, Natural Science.',
    roles: ['registrar', 'academics'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Changes a student\'s grade, section and stream using the same stream and placement rules as the registrar/academic student edit screen.',
    scope: 'Registrar or academic coordinator, own school only.',
    inputs: [
      { name: 'q', type: 'string', required: false, description: 'Student name or student ID' },
      { name: 'studentId', type: 'string', required: false, description: 'Student ID' },
      { name: 'grade', type: 'number', required: false, description: 'Grade 0-12' },
      { name: 'section', type: 'string', required: false, description: 'Section' },
      { name: 'stream', type: 'string', required: false, description: 'Social Science or Natural Science (required above Grade 10)' }
    ],
    result: 'Updated grade/section/stream and before/after summary; nothing is written until confirmed.',
    href: '/admin/students',
    reversible: true,
    consequences: 'Moves the student between classes, changing teachers and cohort; audited with before/after placement.'
  },
  {
    tool: 'reject_application',
    module: 'Admissions',
    label: 'Reject an application',
    prompt: 'Reject application <number> because documents are missing.',
    roles: ['registrar'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Rejects a pending admission application with a reason, using the same rules as the registrar\'s admissions screen. Approved applications cannot be rejected.',
    scope: 'Registrar only, own school.',
    inputs: [
      { name: 'registrationId', type: 'string', required: false, description: 'Application id' },
      { name: 'applicationNumber', type: 'string', required: false, description: 'Application number or applicant name' },
      { name: 'reason', type: 'string', required: true, description: 'Rejection reason' }
    ],
    result: 'Rejected application and its reason; nothing is written until confirmed.',
    href: '/registrar/admissions',
    reversible: false,
    consequences: 'Ends the application with a recorded reason and notifies the applicant and guardian.'
  },
  {
    tool: 'set_student_status',
    module: 'Student lifecycle',
    label: 'Suspend or restore a student',
    prompt: 'Suspend Test Student because of a serious disciplinary case.',
    roles: ['admin', 'director'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Suspends or restores a student\'s account, the director\'s existing lifecycle authority, with a reason in the status history.',
    scope: 'Director only, own school.',
    inputs: [
      { name: 'action', type: 'string', required: true, description: 'suspend or restore' },
      { name: 'q', type: 'string', required: true, description: 'Student name or student ID' },
      { name: 'reason', type: 'string', required: false, description: 'Reason for the status change' }
    ],
    result: 'Updated student status and history; nothing is written until confirmed.',
    href: '/admin/students',
    reversible: true,
    consequences: 'A suspended student cannot sign in until restored; the change is recorded in the student\'s status history.'
  },

  // ---- Consequential / confirmed operations --------------------------------
  {
    tool: 'export_preview',
    module: 'Data export',
    label: 'Export data',
    prompt: 'Prepare an export of Grade 10 attendance and marks.',
    roles: ['admin', 'director'],
    risk: 'consequential',
    level: 2,
    confirmation: true,
    description: 'Prepares and then, only after explicit confirmation, generates a real CSV file through the school Export Center using the same dataset definitions, field allowlist and school isolation as the Export page.',
    scope: 'Director only, own school, bounded row count.',
    inputs: [
      { name: 'grade', type: 'number', required: false, description: 'Optional grade filter' },
      { name: 'section', type: 'string', required: false, description: 'Optional section filter' },
      { name: 'dataset', type: 'string', required: false, description: 'students (default) or marks' }
    ],
    result: 'Downloadable CSV token, filename and row count; action is audited.',
    href: '/admin/export',
    reversible: false,
    consequences: 'Creates a one-time download link containing school student or marks data. The download is logged in the AI audit trail.'
  },

  // ---- Knowledge / help -----------------------------------------------------
  {
    tool: 'feature_help',
    module: 'Knowledge',
    label: 'How to use EduOS',
    prompt: 'How do I use the study planner and practice quiz?',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'admin', 'director'],
    risk: 'read',
    level: 1,
    confirmation: false,
    description: 'Explains an EduProject feature, its location and purpose for the signed-in role.',
    scope: 'Descriptive knowledge only; never authorizes data access.',
    inputs: [
      { name: 'term', type: 'string', required: true, description: 'Feature or workflow to explain' }
    ],
    result: 'Feature guide card.',
    href: '/'
  }
];

const BY_TOOL = new Map(CAPABILITIES.map((capability) => [capability.tool, capability]));

function capability(tool) {
  return BY_TOOL.get(String(tool || '')) || null;
}

function capabilitiesForRole(role, { quickOnly = false } = {}) {
  return CAPABILITIES.filter((capability) => {
    if (!capability.roles.includes(role)) return false;
    if (quickOnly && capability.quick === false) return false;
    return true;
  });
}

// Public shape sent to the browser and to the agent. It deliberately omits
// internal implementation detail; it describes what the user may do, not how the
// backend does it.
function publicCapability(capability) {
  return {
    tool: capability.tool,
    module: capability.module,
    label: capability.label,
    prompt: capability.prompt,
    description: capability.description,
    risk: capability.risk,
    level: capability.level,
    confirmation: !!capability.confirmation,
    reversible: capability.reversible !== false,
    inputs: capability.inputs || [],
    result: capability.result,
    href: capability.href
  };
}

function capabilityCatalog(role) {
  return capabilitiesForRole(role).map(publicCapability);
}

// Agent-facing line. This is intentionally short: the model needs to know what
// each tool is for and whether it is confirmation-gated, not the whole manifest.
function capabilityPromptLine(capability) {
  const gate = capability.confirmation ? ' [requires confirmation]' : '';
  return `- ${capability.tool}: ${capability.description}${gate}`;
}

module.exports = {
  CAPABILITIES,
  capability,
  capabilitiesForRole,
  capabilityCatalog,
  publicCapability,
  capabilityPromptLine
};
