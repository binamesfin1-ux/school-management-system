require('dotenv').config();
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');
const {
  School, Admin, SuperAdmin, Student, Parent, Subject, Mark, PassRule,
  Exam, ExamQuestion, Notification, Room, RoomParticipant, Message,
  RatingCriteria
} = require('./models');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/srms';

const ACADEMIC_YEAR = '2026';

async function seed() {
  await mongoose.connect(MONGODB_URI);
  console.log('Connected. Clearing existing data...');
  await mongoose.connection.dropDatabase();
  console.log('Database cleared.');

  // 1. Single school (Nejo stays)
  const school = await School.create({
    name: 'Nejo Ifa Boru Secondary School'
  });
  console.log('School created:', school.name);

  // 2. One Director (admin)
  const director = await Admin.create({
    schoolId: school._id,
    username: 'director',
    fullName: 'Biniam Mesfin',
    passwordHash: await bcrypt.hash('director123', 10),
    role: 'admin'
  });
  console.log('Director created: director / director123');

  // 3. One Home-Room Teacher (single teacher account)
  await Admin.create({
    schoolId: school._id,
    username: 'hroom',
    fullName: 'Alem Tesfaye',
    passwordHash: await bcrypt.hash('teacher123', 10),
    role: 'homeroom_teacher',
    homeroomGrade: 11,
    homeroomSection: 'A'
  });
  console.log('Teacher created: hroom / teacher123');

  // 3b. One Cafeteria Manager (meal station). Owns the kitchen window and the
  // weekly menu; ID cards stay with the registrar.
  await Admin.create({
    schoolId: school._id,
    username: 'cafeteria',
    fullName: 'Tigist Worku',
    passwordHash: await bcrypt.hash('cafeteria123', 10),
    role: 'cafeteria_manager'
  });
  console.log('Cafeteria Manager created: cafeteria / cafeteria123');

  // 4. Subjects including EES
  const subjectsData = [
    { name: 'Mathematics', gradeLevel: 11, stream: 'Natural Science', isEes: true },
    { name: 'Physics', gradeLevel: 11, stream: 'Natural Science', isEes: true },
    { name: 'Chemistry', gradeLevel: 11, stream: 'Natural Science', isEes: true },
    { name: 'Biology', gradeLevel: 11, stream: 'Natural Science', isEes: false },
    { name: 'English', gradeLevel: 11, stream: null, isEes: false },
    { name: 'Mathematics', gradeLevel: 10, stream: null, isEes: false },
    { name: 'English', gradeLevel: 10, stream: null, isEes: false },
    { name: 'Physics', gradeLevel: 10, stream: null, isEes: false }
  ];
  const subjects = {};
  for (const s of subjectsData) {
    const subj = await Subject.create({ schoolId: school._id, ...s });
    subjects[`${s.name}_${s.gradeLevel}_${s.stream || ''}`] = subj;
  }
  console.log(`${subjectsData.length} subjects created.`);

  // 5. One student (single student account)
  const student = await Student.create({
    schoolId: school._id,
    studentId: 'STU1001',
    firstName: 'Abebe',
    lastName: 'Kebede',
    sex: 'M',
    age: 17,
    grade: 11,
    section: 'A',
    stream: 'Natural Science',
    academicYear: ACADEMIC_YEAR,
    isVerified: true,
    passwordHash: await bcrypt.hash('student123', 10),
    mustChangePassword: false
  });
  console.log('Student created: STU1001 / student123');

  // 5a. One family account linked to the first student, so the Family Portal is
  // usable immediately after seeding. Registration normally generates a random
  // guardian password and emails it; the demo account uses a fixed one instead.
  await Parent.create({
    schoolId: school._id,
    username: 'parent',
    fullName: 'Abebe Kebede Guardian',
    email: 'parent@example.com',
    phone: '0911000000',
    studentIds: [student.studentId],
    passwordHash: await bcrypt.hash('parent123', 10),
    mustChangePassword: false
  });
  console.log('Parent created: parent / parent123');

  // 5b. A second student (so chat / realtime features can be exercised)
  await Student.create({
    schoolId: school._id,
    studentId: 'STU1002',
    firstName: 'Chaltu',
    lastName: 'Bekele',
    sex: 'F',
    age: 17,
    grade: 11,
    section: 'A',
    stream: 'Natural Science',
    academicYear: ACADEMIC_YEAR,
    isVerified: true,
    passwordHash: await bcrypt.hash('student123', 10),
    mustChangePassword: false
  });

  // 5c. Seeded chat demo data (DM + public group) so realtime chat is testable out of the box
  const dmRoom = await Room.create({
    schoolId: school._id, type: 'direct', name: 'Abebe & Chaltu',
    creatorType: 'student', creatorId: 'STU1001'
  });
  await RoomParticipant.create({ roomId: dmRoom._id, userType: 'student', userIdentifier: 'STU1001', role: 'owner' });
  await RoomParticipant.create({ roomId: dmRoom._id, userType: 'student', userIdentifier: 'STU1002', role: 'member' });
  await Message.create({
    roomId: dmRoom._id, senderType: 'student', senderIdentifier: 'STU1001',
    content: 'Hi Chaltu! Did you finish the math worksheet?', createdAt: new Date(Date.now() - 3600000)
  });
  await Message.create({
    roomId: dmRoom._id, senderType: 'student', senderIdentifier: 'STU1002',
    content: 'Almost! The derivative questions were tricky. Let us study together.', createdAt: new Date(Date.now() - 1800000)
  });

  const grpRoom = await Room.create({
    schoolId: school._id, type: 'group', name: 'Grade 11 Study Group',
    description: 'All-round study help', isPublic: true, creatorType: 'student', creatorId: 'STU1001'
  });
  await RoomParticipant.create({ roomId: grpRoom._id, userType: 'student', userIdentifier: 'STU1001', role: 'owner' });
  await RoomParticipant.create({ roomId: grpRoom._id, userType: 'student', userIdentifier: 'STU1002', role: 'member' });
  await Message.create({ roomId: grpRoom._id, senderType: 'system', senderIdentifier: 'system', content: 'Welcome to the group!', createdAt: new Date() });
  console.log('Chat rooms + messages seeded (DM and study group).');

  // 6. Pass rules
  for (const [grade, pass] of [[1,50],[2,50],[3,50],[4,50],[5,50],[6,50],[7,50],[8,50],[9,80],[10,80],[11,75],[12,75]]) {
    await PassRule.create({ schoolId: school._id, grade, passMark: pass });
  }
  console.log('Pass rules created.');

  // 6b. Default rating criteria. Without these the student rating form renders
  // zero star rows and "Save Rating" silently does nothing, so every target
  // type needs a starter set or the feature looks broken out of the box.
  // Admin can rename/deactivate these from the Ratings Configuration page.
  const DEFAULT_CRITERIA = {
    teacher: ['Teaching skill', 'Subject knowledge', 'Clarity of explanation', 'Punctuality', 'Willingness to help'],
    subject: ['Difficulty level', 'Relevance to syllabus', 'Fairness of assessment', 'Usefulness'],
    exam: ['Difficulty level', 'Clear questions', 'Fair marking', 'Time allowed', 'Covers the syllabus'],
    service: ['Cleanliness', 'Responsiveness', 'Reliability', 'Accessibility']
  };
  let criteriaCount = 0;
  for (const [targetType, names] of Object.entries(DEFAULT_CRITERIA)) {
    for (let i = 0; i < names.length; i++) {
      await RatingCriteria.create({ schoolId: school._id, targetType, name: names[i], active: true, order: i });
      criteriaCount++;
    }
  }
  console.log(`${criteriaCount} rating criteria created (${Object.keys(DEFAULT_CRITERIA).join(', ')}).`);

  // 7. Marks for the single grade 11 student
  const grade11Subjects = subjectsData.filter(s => s.gradeLevel === 11 && (s.stream === null || s.stream === 'Natural Science'));
  const scoreSet = [[85,78],[92,88],[70,65],[74,80],[88,91]];
  grade11Subjects.forEach((sd, subjIdx) => {
    const subj = subjects[`${sd.name}_11_${sd.stream || ''}`];
    const base = scoreSet[subjIdx % scoreSet.length];
    // Provenance is written explicitly rather than left to the 001 repair
    // migration: a seed that creates 'none' marks and relies on a later boot to
    // fix them produces wrong demo data whenever the server is already running
    // when the seed executes.
    Mark.create({ schoolId: school._id, studentId: student.studentId, subjectId: subj._id, score: base[0], manualScore: base[0], scoreSource: 'manual', semester: 1, academicYear: ACADEMIC_YEAR });
    Mark.create({ schoolId: school._id, studentId: student.studentId, subjectId: subj._id, score: base[1], manualScore: base[1], scoreSource: 'manual', semester: 2, academicYear: ACADEMIC_YEAR });
  });
  console.log('Marks created for the grade 11 student.');

  // 8. One active exam with MCQ questions
  const activeExam = await Exam.create({
    schoolId: school._id,
    title: 'Grade 11 Mathematics Mid-Semester Quiz',
    gradeLevel: 11,
    durationMinutes: 15,
    status: 'active',
    createdBy: director._id,
    subjectId: subjects['Mathematics_11_Natural Science']._id,
    maxMarks: 10,
    semester: 1,
    academicYear: ACADEMIC_YEAR,
    startedAt: new Date()
  });
  const questions = [
    { q: 'What is the derivative of x^2?', opts: ['2x', 'x^2', '2', 'x'], ans: '2x' },
    { q: 'Solve for x: 2x + 4 = 12', opts: ['3', '4', '6', '8'], ans: '4' },
    { q: 'What is the value of sin(90°)?', opts: ['0', '1', '0.5', '-1'], ans: '1' },
    { q: 'What is the integral of 1/x?', opts: ['ln(x)', 'x', '1/x^2', 'e^x'], ans: 'ln(x)' },
    { q: 'What is (a+b)^2 expanded?', opts: ['a^2+b^2', 'a^2+2ab+b^2', 'a^2-2ab+b^2', 'a^2+b^2+2'], ans: 'a^2+2ab+b^2' }
  ];
  for (const q of questions) {
    await ExamQuestion.create({
      examId: activeExam._id, questionText: q.q, questionType: 'mcq',
      options: q.opts, correctAnswer: q.ans, points: 2
    });
  }
  console.log('Active exam with 5 MCQs created.');

  // 9. Welcome notification
  await Notification.create({
    schoolId: school._id, type: 'system', content: '📢 Welcome to EduOS! Check your exams and marks.', isRead: false
  });

  // 10. One super admin
  await SuperAdmin.create({
    username: 'superadmin',
    fullName: 'Platform Owner',
    passwordHash: await bcrypt.hash('SuperAdmin@123', 10),
    mustChangePassword: true
  });
  console.log('Super admin created: superadmin / SuperAdmin@123 (will be asked to change on first login)');

  console.log('\n=== SEED COMPLETE ===');
  console.log('School: Nejo Ifa Boru Secondary School');
  console.log('Director login: director / director123');
  console.log('Teacher login: hroom / teacher123');
  console.log('Student login: STU1001 / student123');
  console.log('Parent login: parent / parent123');
  console.log('Super admin: superadmin / SuperAdmin@123');

  await mongoose.disconnect();
  process.exit(0);
}

seed().catch(err => { console.error(err); process.exit(1); });
