require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const m = require('./models');

const {
  School, Room, AcademicYear, Term, Semester, Subject, Class, Department, Classroom, _HomeroomAssignment,
  GradeScale, TeacherAssignment, Admin, _SuperAdmin, Student, Parent, Mark, PassRule, Exam,
  ExamQuestion, QuestionBank, ExamSession, ExamAnswer, ExamSchedule, TimetableEntry, TimetableConfig,
  TimetablePlan, Attendance, AttendanceNotice: _AttendanceNotice, AbsenceRequest: _AbsenceRequest, Assignment, AssignmentSubmission,
  AssignmentDraft, SchoolEvent, EventRegistration, Notification, NotificationPreference, StaffCategory,
  LearningResource, ResourceReaction, ResourceComment, StudyPlan, StudyItem, StudentGoal, PlannerTask,
  RecommendationState, PlannerReflection, PracticeQuiz, PracticeQuizAssignment, PracticeQuizAttempt,
  Rating: _Rating, RatingCriteria: _RatingCriteria, RatingRestriction: _RatingRestriction, DiscussionPost, DiscussionComment, Poll, PollVote,
  FamilyThread, FamilyMessage, FamilyReport, FamilyAttentionReport, ReportCard, TransferRequest,
  ReportCardPrintRequest, AuditLog, BehaviorEvent, StudentWarning, StaffWarning, ModerationCase,
  ModerationEvent, ChatRestriction, ChatModerationSetting, Report, Payment, SchoolPaymentSettings,
  PlatformSettings
} = m;

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/srms';
const ACADEMIC_YEAR = '2026';
const YEAR_START = new Date('2026-09-01T08:00:00.000Z');
const YEAR_END = new Date('2027-07-31T16:00:00.000Z');

const daysAgo = (n, hour = 10) => new Date(Date.now() - n * 86400000 + hour * 3600000);
const daysAhead = (n, hour = 8) => new Date(Date.now() + n * 86400000 + hour * 3600000);

async function seedDemo() {
  await mongoose.connect(MONGODB_URI);
  console.log('Connected. Clearing existing data...');
  await mongoose.connection.dropDatabase();
  console.log('Database cleared.');

  const school = await School.create({
    name: 'Nejo Ifa Boru Secondary School',
    code: 'NEJO2026',
    contactName: 'Director Office',
    contactEmail: 'office@nejo.example',
    contactPhone: '0911000000',
    region: 'Oromia',
    address: 'Nejo Ifa Boru'
  });

  const academicYear = await AcademicYear.create({
    schoolId: school._id, name: ACADEMIC_YEAR, startDate: YEAR_START, endDate: YEAR_END,
    status: 'current', isCurrent: true
  });
  const term = await Term.create({
    schoolId: school._id, academicYearId: academicYear._id, name: 'Term 1',
    startDate: YEAR_START, endDate: new Date('2026-12-20T23:59:59.000Z'), order: 1
  });
  const _semester = await Semester.create({
    schoolId: school._id, termId: term._id, name: 'Semester 1',
    startDate: YEAR_START, endDate: new Date('2027-01-15T23:59:59.000Z'), order: 1
  });

  const director = await Admin.create({ schoolId: school._id, username: 'director', fullName: 'Biniam Mesfin', passwordHash: await bcrypt.hash('director123', 10), role: 'admin' });
  const _academics = await Admin.create({ schoolId: school._id, username: 'academics', fullName: 'Amanuel Haile', passwordHash: await bcrypt.hash('teacher123', 10), role: 'academics' });
  const homeroomTeacher = await Admin.create({ schoolId: school._id, username: 'hroom', fullName: 'Alem Tesfaye', passwordHash: await bcrypt.hash('teacher123', 10), role: 'homeroom_teacher', homeroomGrade: 11, homeroomSection: 'A' });
  const subjectTeacher = await Admin.create({ schoolId: school._id, username: 'subject', fullName: 'Selam Debe', passwordHash: await bcrypt.hash('teacher123', 10), role: 'subject_teacher', department: 'Natural Science', higherExamCreator: true });
  const _registrar = await Admin.create({ schoolId: school._id, username: 'registrar', fullName: 'Tigst Bekele', passwordHash: await bcrypt.hash('registrar123', 10), role: 'registrar' });
  const _cafeteria = await Admin.create({ schoolId: school._id, username: 'cafeteria', fullName: 'Tigist Worku', passwordHash: await bcrypt.hash('cafeteria123', 10), role: 'cafeteria_manager' });

  const _staffCategory = await StaffCategory.create({ schoolId: school._id, name: 'Natural Science', description: 'Science faculty', color: '#3b82f6', icon: 'flask', permissions: [] });

  const _teacherAssignment = await TeacherAssignment.create({ adminId: subjectTeacher._id, schoolId: school._id, assignmentType: 'subject', subjectId: null, gradeLevel: 11, section: 'A' });

  const _classroom = await Classroom.create({ schoolId: school._id, name: 'Room 101' });
  const _department = await Department.create({ schoolId: school._id, name: 'Science' });
  const _schoolClass = await Class.create({ schoolId: school._id, gradeLevel: 11, section: 'A', name: '11A' });

  const _gradeScale = await GradeScale.create({ schoolId: school._id, gradeLevel: 11, gradeLetter: 'A', minScore: 90, maxScore: 100, points: 4, isPass: true, order: 1 });

  const students = [];
  const studentDefs = [
    { studentId: 'STU2001', firstName: 'Abebe', lastName: 'Kebede', grade: 11, section: 'A', stream: 'Natural Science' },
    { studentId: 'STU2002', firstName: 'Chaltu', lastName: 'Bekele', grade: 11, section: 'A', stream: 'Natural Science' },
    { studentId: 'STU2003', firstName: 'Dawit', lastName: 'Mekonnen', grade: 11, section: 'A', stream: 'Natural Science' },
    { studentId: 'STU2004', firstName: 'Eleni', lastName: 'Tadesse', grade: 11, section: 'B', stream: 'Natural Science' },
    { studentId: 'STU2005', firstName: 'Fitsum', lastName: 'Haile', grade: 10, section: 'A', stream: 'Natural Science' },
    { studentId: 'STU2006', firstName: 'Gashaw', lastName: 'Belete', grade: 12, section: 'A', stream: null }
  ];
  for (const s of studentDefs) {
    const student = await Student.create({
      schoolId: school._id, studentId: s.studentId, firstName: s.firstName, lastName: s.lastName,
      sex: s.firstName === 'Eleni' ? 'F' : 'M', age: 17, grade: s.grade, section: s.section, stream: s.stream,
      academicYear: ACADEMIC_YEAR, isVerified: true, passwordHash: await bcrypt.hash('student123', 10), mustChangePassword: false
    });
    students.push(student);
  }

  const parents = [];
  for (const s of students.slice(0, 4)) {
    const parent = await Parent.create({
      schoolId: school._id, username: `parent_${s.studentId.toLowerCase()}`, fullName: `${s.firstName} ${s.lastName} Guardian`,
      email: `${s.studentId.toLowerCase()}@example.com`, phone: '0911000000',
      studentIds: [s.studentId], passwordHash: await bcrypt.hash('parent123', 10), mustChangePassword: false
    });
    parents.push(parent);
  }

  const subjects = [];
  const subjectDefs = [
    { name: 'Mathematics', gradeLevel: 11, stream: 'Natural Science', isEes: true },
    { name: 'Physics', gradeLevel: 11, stream: 'Natural Science', isEes: true },
    { name: 'Chemistry', gradeLevel: 11, stream: 'Natural Science', isEes: true },
    { name: 'Biology', gradeLevel: 11, stream: 'Natural Science', isEes: false },
    { name: 'English', gradeLevel: 11, stream: null, isEes: false },
    { name: 'Geography', gradeLevel: 11, stream: null, isEes: false },
    { name: 'Mathematics', gradeLevel: 10, stream: null, isEes: false },
    { name: 'English', gradeLevel: 10, stream: null, isEes: false }
  ];
  for (const s of subjectDefs) {
    const subj = await Subject.create({ schoolId: school._id, name: s.name, gradeLevel: s.gradeLevel, stream: s.stream, isEes: s.isEes });
    subjects.push(subj);
  }

  for (const [grade, passMark] of [[10, 50], [11, 75], [12, 75]]) {
    await PassRule.create({ schoolId: school._id, grade, passMark });
  }

  const marks = [];
  const markDefs = [
    { studentId: 'STU2001', subjectIdx: 0, score: 84, manualScore: 84, scoreSource: 'manual', semester: 1 },
    { studentId: 'STU2001', subjectIdx: 1, score: 90, examScore: 90, scoreSource: 'exam', semester: 2 },
    { studentId: 'STU2001', subjectIdx: 2, score: 72, examScore: 72, scoreSource: 'exam', semester: 2 },
    { studentId: 'STU2002', subjectIdx: 0, score: 95, manualScore: 95, scoreSource: 'manual', semester: 1 },
    { studentId: 'STU2002', subjectIdx: 3, score: 88, examScore: 88, scoreSource: 'exam', semester: 2 },
    { studentId: 'STU2003', subjectIdx: 4, score: 66, manualScore: 66, scoreSource: 'manual', semester: 1 },
    { studentId: 'STU2003', subjectIdx: 1, score: 79, examScore: 79, scoreSource: 'exam', semester: 2 },
    { studentId: 'STU2004', subjectIdx: 5, score: 91, examScore: 91, scoreSource: 'exam', semester: 2 },
    { studentId: 'STU2005', subjectIdx: 6, score: 70, manualScore: 70, scoreSource: 'manual', semester: 1 },
    { studentId: 'STU2006', subjectIdx: 7, score: 60, manualScore: 60, scoreSource: 'manual', semester: 2 }
  ];
  for (const def of markDefs) {
    const subject = subjects[def.subjectIdx];
    marks.push(await Mark.create({
      schoolId: school._id, studentId: def.studentId, subjectId: subject._id,
      score: def.score, manualScore: def.manualScore || def.score, examScore: def.examScore || null,
      examContributors: def.examScore ? [{ examId: null, title: 'Demo Exam', score: def.examScore, maxMarks: 100 }] : [],
      scoreSource: def.scoreSource, semester: def.semester, academicYear: ACADEMIC_YEAR
    }));
  }

  const timetables = [];
  for (let day = 1; day <= 5; day++) {
    for (let period = 1; period <= 8; period++) {
      if (period === 4) continue; // break
      const entry = await TimetableEntry.create({
        schoolId: school._id, academicYearId: academicYear._id, gradeLevel: 11, section: 'A',
        day, period, startTime: `08:00`, endTime: `08:45`, subjectId: subjects[0]._id, subjectName: subjects[0].name,
        teacherId: homeroomTeacher._id, teacherName: homeroomTeacher.fullName, room: 'Room 101'
      });
      timetables.push(entry);
    }
  }

  const _timetableConfig = await TimetableConfig.create({ schoolId: school._id, academicYearId: academicYear._id, name: 'Standard week', days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'], periods: [] });
  const _timetablePlan = await TimetablePlan.create({ schoolId: school._id, academicYearId: academicYear._id, gradeLevel: 11, section: 'A', stream: 'Natural Science', status: 'published', version: 1 });

  const exams = [];
  const exam = await Exam.create({
    schoolId: school._id, title: 'Grade 11 Mid-Term Mathematics', gradeLevel: 11, durationMinutes: 45,
    status: 'closed', createdBy: director._id, subjectId: subjects[0]._id, maxMarks: 60, weight: 30,
    semester: 1, academicYear: ACADEMIC_YEAR, includeInFinalMark: true, proctorEnabled: true,
    calculatorEnabled: false, examPasswordHash: '', resultsReleasedAt: daysAgo(20)
  });
  exams.push(exam);
  const questions = [];
  for (let i = 0; i < 5; i++) {
    const q = await ExamQuestion.create({ examId: exam._id, questionText: `Demo math question ${i + 1}`, questionType: 'mcq', options: ['A', 'B', 'C', 'D'], correctAnswer: 'A', points: 12 });
    questions.push(q);
  }
  const _bankQuestion = await QuestionBank.create({ schoolId: school._id, subjectId: subjects[0]._id, gradeLevel: 11, academicYear: ACADEMIC_YEAR, semester: 1, questionText: 'Demo bank question', questionType: 'mcq', options: ['A', 'B'], correctAnswer: 'A', points: 10, declaredDifficulty: 'easy' });

  const sessions = [];
  const answers = [];
  for (const studentId of ['STU2001', 'STU2002', 'STU2003', 'STU2004', 'STU2005', 'STU2006']) {
    const session = await ExamSession.create({
      examId: exam._id, studentId, schoolId: school._id, startTime: daysAgo(25, 8), endTime: daysAgo(25, 8) + 45 * 60000,
      status: 'submitted', cheatFlags: 0, cheatEvents: [], proctorExtensionSeen: false, calculatorUnlocked: false,
      calculatorUnlocks: 0, calculatorAttempts: 0, calculatorLockedOut: false, calculatorEvents: [],
      activeElapsedSeconds: 900, tempAnswers: null, score: 55
    });
    sessions.push(session);
    for (const q of questions) {
      const isCorrect = Math.random() > 0.5;
      answers.push(await ExamAnswer.create({ sessionId: session._id, questionId: q._id, studentAnswer: isCorrect ? q.correctAnswer : 'B', isCorrect: isCorrect, pointsEarned: isCorrect ? q.points : 0 }));
    }
    const examMarkFilter = { schoolId: school._id, studentId, subjectId: subjects[0]._id, semester: 1, academicYear: ACADEMIC_YEAR };
    await Mark.findOneAndUpdate(examMarkFilter, {
      $set: { score: 55, examScore: 55, examContributors: [{ examId: exam._id, title: exam.title, score: 55, maxMarks: exam.maxMarks }], scoreSource: 'exam', academicYear: ACADEMIC_YEAR }
    }, { upsert: true, returnDocument: 'after' });
  }

  const examSchedules = [];
  for (const [idx, def] of ['Midterm', 'Final', 'Quiz'].entries()) {
    examSchedules.push(await ExamSchedule.create({ schoolId: school._id, createdBy: director._id, title: `${def} Mathematics`, subject: 'Mathematics', gradeLevel: 11, date: daysAhead(idx === 0 ? 60 : 30, 8), startTime: '08:00', endTime: '09:30', room: 'Room 101' }));
  }

  const attendance = [];
  for (const s of students) {
    for (let d = 0; d < 5; d++) {
      attendance.push(await Attendance.create({ schoolId: school._id, studentId: s.studentId, date: daysAgo(d, 8).toISOString().slice(0, 10), status: d === 3 ? 'absent' : 'present', recordedByType: 'teacher', recordedById: homeroomTeacher._id, createdAt: daysAgo(d) }));
    }
  }

  const assignment = await Assignment.create({ schoolId: school._id, title: 'Mathematics worksheet 5', description: 'Complete exercises 1-20', subjectId: subjects[0]._id, subjectName: subjects[0].name, gradeLevel: 11, section: 'A', dueDate: daysAhead(7, 23), maxScore: 100, status: 'published', publishedAt: new Date() });
  const _submission = await AssignmentSubmission.create({ schoolId: school._id, assignmentId: assignment._id, studentId: 'STU2001', studentName: 'Abebe Kebede', content: 'Attached', status: 'graded', score: 85, feedback: 'Good work', submittedAt: daysAgo(2) });
  const _draft = await AssignmentDraft.create({ schoolId: school._id, assignmentId: assignment._id, studentId: 'STU2002', content: 'Draft', updatedAt: daysAgo(1) });

  const event = await SchoolEvent.create({ schoolId: school._id, title: 'Science Fair', summary: 'Annual science fair', date: daysAhead(14, 8), time: '09:00', location: 'Auditorium', locationType: 'auditorium', status: 'published', registrationEnabled: true, capacity: 40, registrationCount: 0 });
  const _registration = await EventRegistration.create({ schoolId: school._id, eventId: event._id, userType: 'student', userId: 'STU2001', userName: 'Abebe Kebede', userEmail: 'stu2001@example.com', status: 'registered', registeredAt: new Date() });

  const _notification = await Notification.create({ schoolId: school._id, type: 'exam', title: 'Mid-term exam', targetStudent: 'STU2001', content: 'Mathematics mid-term exam scheduled.', recipientType: 'student', recipientId: 'STU2001', isRead: false, createdAt: new Date() });
  const _notificationPreference = await NotificationPreference.create({ schoolId: school._id, userType: 'student', userId: 'STU2001', email: 'stu2001@example.com', emailEnabled: true, inAppEnabled: true, categories: {} });

  const learningResource = await LearningResource.create({ schoolId: school._id, title: 'Mathematics notes chapter 5', description: 'Chapter 5 notes', source: 'teacher', fileType: 'document', subjectId: subjects[0]._id, subjectName: subjects[0].name, gradeLevel: 11, uploadedByType: 'admin', uploadedById: director._id, uploaderName: 'Director', status: 'approved', createdAt: new Date() });
  const _resourceReaction = await ResourceReaction.create({ resourceId: learningResource._id, userType: 'student', userId: 'STU2001', emoji: '👍' });
  const _resourceComment = await ResourceComment.create({ resourceId: learningResource._id, userType: 'student', userId: 'STU2002', commenterName: 'Chaltu Bekele', commentText: 'Very helpful.', createdAt: new Date() });

  const _studyPlan = await StudyPlan.create({ schoolId: school._id, studentId: 'STU2001', title: 'Exam revision', subjects: ['Mathematics'], days: 7, difficulty: 'medium', html: '<p>Revision</p>', status: 'ready', items: [] });
  const _studyItem = await StudyItem.create({ schoolId: school._id, studentId: 'STU2001', kind: 'summary', title: 'Math summary', subject: 'Mathematics', topic: 'Algebra', body: 'Summaries', createdAt: new Date() });
  const _studentGoal = await StudentGoal.create({ schoolId: school._id, studentId: 'STU2001', type: 'subject_target', title: 'Improve math', targetValue: 90, baselineValue: 80, unit: 'score', subject: 'Mathematics', status: 'active' });
  const _plannerTask = await PlannerTask.create({ schoolId: school._id, studentId: 'STU2001', title: 'Review algebra', subject: 'Mathematics', dueDate: daysAhead(3, 17), status: 'todo' });
  const _recommendationState = await RecommendationState.create({ schoolId: school._id, studentId: 'STU2001', recKey: 'math_improve', status: 'dismissed', contextHash: 'abc' });
  const _plannerReflection = await PlannerReflection.create({ schoolId: school._id, studentId: 'STU2001', area: 'general', content: 'Keep going', createdAt: new Date() });
  const _practiceQuiz = await PracticeQuiz.create({ schoolId: school._id, studentId: 'STU2001', subject: 'Mathematics', topic: 'Algebra', difficulty: 'medium', questionCount: 5, instructions: 'Answer all', questionTypes: ['mcq'], status: 'ready', questions: [], answers: [], draftAnswers: [], markedQuestionIds: [], totalPoints: 5, percentage: null });
  const _practiceQuizAssignment = await PracticeQuizAssignment.create({ schoolId: school._id, createdBy: subjectTeacher._id, title: 'Algebra quiz', subject: 'Mathematics', topic: 'Algebra', difficulty: 'medium', gradeLevel: 11, section: 'A', questions: [], status: 'published', dueAt: daysAhead(10, 17) });
  const _practiceQuizAttempt = await PracticeQuizAttempt.create({ schoolId: school._id, assignmentId: _practiceQuizAssignment._id, studentId: 'STU2001', answers: [], draftAnswers: [], markedQuestionIds: [], status: 'completed', score: 80, totalPoints: 5, percentage: 80, startedAt: new Date(), completedAt: new Date() });

  const _rating = await _Rating.create({ schoolId: school._id, targetType: 'teacher', targetId: String(subjectTeacher._id), voterType: 'student', voterId: 'STU2001', criteria: [{ name: 'Teaching skill', score: 4 }], review: 'Great teacher', createdAt: new Date() });
  const _ratingCriteria = await _RatingCriteria.create({ schoolId: school._id, targetType: 'teacher', name: 'Teaching skill', active: true, order: 0 });

  const discussionPost = await DiscussionPost.create({ schoolId: school._id, authorType: 'student', authorId: 'STU2001', authorName: 'Abebe Kebede', title: 'Study group', body: 'Let us study together', status: 'active', createdAt: new Date() });
  const _discussionComment = await DiscussionComment.create({ schoolId: school._id, postId: discussionPost._id, authorType: 'student', authorId: 'STU2002', authorName: 'Chaltu Bekele', body: 'I am in.', status: 'active', createdAt: new Date() });

  const poll = await Poll.create({ schoolId: school._id, title: 'Best revision method', description: 'Vote', category: 'General', options: ['Group study', 'Solo', 'Past papers'], multiple: false, status: 'open', createdByType: 'admin', createdById: director._id, createdByName: 'Director', createdAt: new Date() });
  const _pollVote = await PollVote.create({ pollId: poll._id, schoolId: school._id, voterType: 'student', voterId: 'STU2001', choices: [0], createdAt: new Date() });

  const familyThread = await FamilyThread.create({ schoolId: school._id, studentId: 'STU2001', kind: 'staff', staffId: subjectTeacher._id, staffName: subjectTeacher.fullName, staffRole: subjectTeacher.role, lastMessageAt: new Date() });
  const _familyMessage = await FamilyMessage.create({ schoolId: school._id, threadId: familyThread._id, studentId: 'STU2001', senderType: 'parent', senderId: parents[0].username, senderRole: 'parent', senderName: parents[0].fullName, content: 'How is the revision going?', createdAt: new Date() });
  const _familyReport = await FamilyReport.create({ schoolId: school._id, studentId: 'STU2001', semester: 1, academicYear: ACADEMIC_YEAR, status: 'ready', html: '<p>Report</p>', createdAt: new Date() });
  const _familyAttentionReport = await FamilyAttentionReport.create({ schoolId: school._id, studentId: 'STU2001', semester: 1, academicYear: ACADEMIC_YEAR, type: 'low_marks', severity: 'watch', title: 'Low marks', body: 'Marks below pass mark', status: 'generated', createdAt: new Date() });

  const _reportCard = await ReportCard.create({ schoolId: school._id, studentId: 'STU2001', studentName: 'Abebe Kebede', grade: 11, section: 'A', stream: 'Natural Science', academicYear: ACADEMIC_YEAR, subjects: [], overallAverage: 80, status: 'published' });

  const _transfer = await TransferRequest.create({ sourceSchoolId: school._id, destinationSchoolId: school._id, studentId: 'STU2001', studentName: 'Abebe Kebede', status: 'pending' });
  const _printRequest = await ReportCardPrintRequest.create({ schoolId: school._id, requesterId: director._id, requesterName: 'Director', requesterRole: 'admin', scope: 'card', status: 'pending' });

  const _auditLog = await AuditLog.create({ schoolId: school._id, actorType: 'admin', actorId: director._id, action: 'demo_seed', targetType: 'school', targetId: String(school._id), details: {}, createdAt: new Date() });
  const _behaviorEvent = await BehaviorEvent.create({ schoolId: school._id, studentId: 'STU2001', eventType: 'system', impactScore: 0, description: 'Demo behavior event', createdAt: new Date() });
  const _studentWarning = await StudentWarning.create({ schoolId: school._id, studentId: 'STU2001', level: 'Soft', message: 'Demo warning', reason: 'Demo', issuedBy: 'AI', issuedByName: 'AI', sentAt: new Date() });
  const _staffWarning = await StaffWarning.create({ schoolId: school._id, recipientId: director._id, recipientRole: 'admin', level: 'Soft', message: 'Demo staff warning', reason: 'Demo', issuedBy: 'AI', issuedByName: 'AI', sentAt: new Date() });
  const moderationRoom = await Room.create({ schoolId: school._id, type: 'group', creatorType: 'admin', isPublic: true });
  const moderationCase = await ModerationCase.create({ schoolId: school._id, caseRef: 'CM-A1B2C3D4', roomId: moderationRoom._id, category: 'bullying', severity: 'medium', severityRank: 2, status: 'new', source: 'automated_rule', sources: ['automated_rule'], participantIds: ['STU2001', 'STU2002'], participantNames: ['Abebe Kebede', 'Chaltu Bekele'], reportedStudentIds: ['STU2002'], primaryMessageId: null, messageIds: [], reportCount: 0, occurrenceCount: 1, summary: 'Demo case', assignedTo: '', assignedToName: '', resolution: '', resolvedAt: null, resolvedBy: '', resolvedByName: '', lastActivityAt: new Date(), createdAt: new Date(), updatedAt: new Date() });
  const _moderationEvent = await ModerationEvent.create({ schoolId: school._id, caseId: moderationCase._id, actorType: 'system', actorId: 'system', actorName: 'system', action: 'case_created', from: '', to: '', note: 'Demo', reason: 'Demo', metadata: {}, createdAt: new Date() });
  const _chatRestriction = await ChatRestriction.create({ schoolId: school._id, studentId: 'STU2001', scope: 'messaging', reason: 'Demo restriction', startsAt: new Date(), expiresAt: new Date(Date.now() + 86400000) });
  const _chatModerationSetting = await ChatModerationSetting.create({ schoolId: school._id, spamWindowMinutes: 1, spamMessageLimit: 8, repeatAlertWindowHours: 24, rulesEnabled: true, aiEnabled: true, enabledCategories: ['bullying', 'threats', 'hate'] });
  const _report = await Report.create({ schoolId: school._id, type: 'chat_report', targetId: 'STU2002', details: {}, secureLinkToken: 'demo-token', createdAt: new Date() });
  const _payment = await Payment.create({ schoolId: school._id, amount: 50000, currency: 'ETB', method: 'Telebirr', reference: 'PAY-DEMO-1', status: 'verified', receivedAt: new Date() });
  const _schoolPaymentSettings = await SchoolPaymentSettings.create({ schoolId: school._id, mode: 'optional', amount: 50000, currency: 'ETB', receiptRequired: true });

  const _platformSettings = await PlatformSettings.findOneAndUpdate({ key: 'main' }, { key: 'main', siteName: 'EduOS', supportEmail: 'support@example.com', maintenance: { enabled: false, message: '' }, registrationOpen: { enabled: true, message: '' }, revenueSharePct: 10, deductionPct: 0, trial: { durationDays: 14, limits: '' } }, { upsert: true, returnDocument: 'after' });

  console.log('\n=== DEMO SEED COMPLETE ===');
  console.log('School: Nejo Ifa Boru Secondary School');
  console.log('Director login: director / director123');
  console.log('Teacher logins: hroom / teacher123, subject / teacher123');
  console.log('Student logins: STU2001-STU2006 / student123');
  console.log('Parent logins: parent_STU*.com / parent123');

  await mongoose.disconnect();
  process.exit(0);
}

seedDemo().catch(err => { console.error(err); process.exit(1); });
