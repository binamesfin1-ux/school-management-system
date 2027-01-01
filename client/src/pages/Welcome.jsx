import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import BrandMark from '../components/BrandMark';
import Icon from '../components/Icon';
import './landing.css';
import './welcome.css';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

// Counts up once the number scrolls into view, so the stats land with a beat
// instead of sitting there already finished.
function CountUp({ to, suffix = '', prefix = '' }) {
  const [value, setValue] = useState(0);
  const ref = useRef(null);

  useEffect(() => {
    if (prefersReducedMotion()) { setValue(to); return; }
    const el = ref.current;
    if (!el) return;
    let frame = 0;
    const run = () => {
      const startedAt = performance.now();
      const duration = 1100;
      const tick = (now) => {
        const progress = Math.min(1, (now - startedAt) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        setValue(Math.round(to * eased));
        if (progress < 1) frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    };
    const obs = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) { run(); obs.unobserve(entry.target); }
      });
    }, { threshold: 0.4 });
    obs.observe(el);
    return () => { obs.disconnect(); cancelAnimationFrame(frame); };
  }, [to]);

  return <span ref={ref}>{prefix}{value}{suffix}</span>;
}

const navLinks = [
  { href: '#problem', label: 'Why EduOS' },
  { href: '#platform', label: 'Platform' },
  { href: '#workspaces', label: 'Workspaces' },
  { href: '#security', label: 'Access' },
  { href: '#faq', label: 'FAQ' },
  { href: '#contact', label: 'Contact' }
];

const heroProof = [
  { icon: 'layers', label: '7 role-specific workspaces' },
  { icon: 'lock', label: 'Server-enforced boundaries' },
  { icon: 'history', label: 'Every change audited' }
];

const stats = [
  { value: 7, suffix: '', label: 'Separate workspaces', note: 'Every role lands where its work lives' },
  { value: 6, suffix: '', label: 'Connected modules', note: 'Curriculum to report card, one system' },
  { value: 100, suffix: '%', label: 'Marks record their source', note: 'Entered by a teacher, or calculated' },
  { value: 24, suffix: '/7', label: 'Access from any device', note: 'The browser is the whole application' }
];

const problems = [
  {
    title: 'Marks that stop matching reality',
    body: 'A score is typed into one register, corrected in a spreadsheet, then recounted by hand at the end of term. By the time the report card is printed, nobody can say which number is the real one.',
    cause: 'Three copies of the same record, no single owner.'
  },
  {
    title: 'Paper that gets lost',
    body: 'Exam scripts, attendance sheets and result tallies live in cupboards. A fire, a flood or a misplaced bag erases a term of work, and there is no backup to restore it from.',
    cause: 'Records stored where they cannot be searched or recovered.'
  },
  {
    title: 'The same work done twice',
    body: 'A teacher enters marks, the academic office re-enters them into an annual report, and the director asks for them again in a different format. Nobody is adding value; everyone is retyping.',
    cause: 'No shared source of truth between departments.'
  },
  {
    title: 'A struggling student found out too late',
    body: 'By the time a parent is told their child is failing, the term is almost over. Without a running record of performance there is no early warning to act on.',
    cause: 'Results are reviewed once a term, not continuously.'
  },
  {
    title: 'Parents calling for results',
    body: 'Every result query is a phone call or a walk to the office. Staff spend hours answering questions that a student portal answers in seconds.',
    cause: 'Families have no direct, scoped view of their own children.'
  },
  {
    title: 'No record of who changed what',
    body: 'If a mark is disputed there is no history to check. Nothing shows which staff member entered a score, when, or what the value was before.',
    cause: 'Edits overwrite the previous value without a trail.'
  }
];

const modules = [
  {
    num: '01',
    icon: 'grad',
    title: 'Academics & Curriculum',
    tag: 'Owned by the academic coordinator',
    body: 'The academic coordinator owns the structure of each school: subjects for every grade from 1 to 12, streams where they apply, Decisive weighting for grades 11–12, pass marks, grade scales, academic years, terms and semesters.',
    points: ['Subject catalogue per grade and stream', 'Pass rules and grade scales', 'Curriculum coverage per class', 'Academic years, terms and semesters']
  },
  {
    num: '02',
    icon: 'clipboardList',
    title: 'Assessment & Marks',
    tag: 'Owned by teachers and academics',
    body: 'Enter a whole class in one screen. Every stored mark records whether it was typed by a teacher or calculated from an exam, and the underlying exam result is never thrown away.',
    points: ['Excel-style whole-class grid', 'Manual entry that overrides exam results', 'Exam score kept as a visible fallback', 'Per-subject recalculation on demand', 'Semester and annual report cards']
  },
  {
    num: '03',
    icon: 'fileText',
    title: 'Online Exam Engine',
    tag: 'Owned by subject teachers',
    body: 'Teachers author timed multiple-choice papers. Students sit them in the browser, answers are graded the moment they submit, and the resulting score feeds straight into the mark.',
    points: ['Timed MCQ papers with auto-grading', 'Tab-switch and cheat-event tracking', 'Live session monitoring for staff', 'Per-exam weighting of the final mark']
  },
  {
    num: '04',
    icon: 'users',
    title: 'Families & Communication',
    tag: 'Owned by homeroom and family portal',
    body: 'Parents follow their own children only. Teachers and families talk in monitored rooms, and announcements reach the right grade or the whole school.',
    points: ['Family portal scoped to own children', 'Monitored chat between school and family', 'Grade-targeted announcements', 'Attachments on any notice']
  },
  {
    num: '05',
    icon: 'shield',
    title: 'Safety & Behaviour',
    tag: 'Overseen by supervisors',
    body: 'Chat is scanned continuously and risky messages are escalated to staff before they spread. Attendance, absence requests and behaviour warnings all land in the same record.',
    points: ['Automated chat risk classification', 'Behaviour warnings with severity levels', 'Attendance and absence approvals', 'Supervisor review of monitored chat']
  },
  {
    num: '06',
    icon: 'trend',
    title: 'Insight & Administration',
    tag: 'Read by directors and leadership',
    body: 'Directors see the whole school at a glance: who is passing and which subjects are dragging a class down. Staff accounts, roles and every change are logged.',
    points: ['Pass ratios and per-grade averages', 'Class and school-wide rankings', 'At-risk student reporting', 'Staff accounts with separate workspaces', 'A full audit log']
  }
];

const provenance = [
  { step: 'Capture', body: 'A mark arrives either from an auto-graded exam submission or from a teacher entering the whole-class grid.' },
  { step: 'Tag the source', body: 'The value is stored with its origin attached: calculated from exam, or entered manually by a named staff member.' },
  { step: 'Resolve by policy', body: 'The marks policy decides what prints. A manual override wins, while the exam score stays visible underneath as the fallback.' },
  { step: 'Publish once', body: 'Report cards, rankings, risk flags and family views all read the same resolved number, so nothing disagrees by the time it is seen.' }
];

const roles = [
  {
    icon: 'crown',
    title: 'Platform Owner',
    workspace: 'Platform console',
    body: 'Runs EduOS itself. Signs in without a school and manages every school and director on the platform.',
    can: ['Create and suspend schools', 'Approve director accounts', 'Read platform-wide activity'],
    boundary: 'Operates at platform level only. Never sees an individual school’s marks or family records.',
    hint: 'Platform owner username'
  },
  {
    icon: 'building',
    title: 'Director',
    workspace: 'School administration',
    body: 'Owns one school: staff accounts, enrollment oversight, discipline and school-wide settings. Can read the academic and admissions workspaces but cannot edit them.',
    can: ['Own staff accounts and school settings', 'Read academics and admissions', 'Oversee discipline and announcements'],
    boundary: 'Can read the academic workspaces but cannot edit marks, curriculum or pass rules.',
    hint: 'Director username'
  },
  {
    icon: 'bookOpen',
    title: 'Academic Coordinator',
    workspace: 'Academics',
    body: 'Owns curriculum, academic structure, exam authoring and the marks policy, and is the only role that can change the subject catalogue or pass rules.',
    can: ['Own the subject catalogue and pass rules', 'Author exams and set marks policy', 'Review coverage, terms and schedules'],
    boundary: 'Does not create student accounts and does not handle admissions or transfers.',
    hint: 'Academics username'
  },
  {
    icon: 'inbox',
    title: 'Registrar',
    workspace: 'Admissions',
    body: 'Handles enrollment and student records: creating accounts, correcting names, IDs and photos. Cannot see academic records or touch marks.',
    can: ['Create and correct student records', 'Manage admissions and transfers', 'Maintain photos, IDs and family links'],
    boundary: 'Cannot see academic records or edit marks, by design and by server rule.',
    hint: 'Registrar username'
  },
  {
    icon: 'briefcase',
    title: 'Teachers',
    workspace: 'Teaching',
    body: 'See their assigned subjects and their own homeroom class. Enter marks for what they teach, take attendance, and message families.',
    can: ['Enter marks for assigned subjects', 'Take homeroom attendance', 'Message families in monitored rooms'],
    boundary: 'Sees only the subjects and classes assigned to them, never the whole school.',
    hint: 'Teacher username'
  },
  {
    icon: 'grad',
    title: 'Students',
    workspace: 'Learning',
    body: 'Sit exams, see results and report cards, use study resources, and follow their own behaviour record.',
    can: ['Sit timed exams in the browser', 'Read results and report cards', 'Use study resources and the planner'],
    boundary: 'Sees their own record only. No other student is ever visible from a student account.',
    hint: 'Student ID'
  },
  {
    icon: 'heart',
    title: 'Parents & Guardians',
    workspace: 'Family',
    body: 'Follow their own children: attendance, marks, absence requests and report cards, in a private family thread.',
    can: ['Follow own children’s attendance and marks', 'Submit absence requests', 'Read report cards and message the school'],
    boundary: 'Scoped to their own children only, with no school-wide data or other families visible.',
    hint: 'Parent username'
  }
];

const permissions = {
  columns: ['Academics', 'Registrar', 'Teacher', 'Director', 'Family'],
  rows: [
    { label: 'Curriculum & pass rules', cells: ['Full', '—', 'Read', 'Read', '—'] },
    { label: 'Marks entry & exams', cells: ['Full', '—', 'Assigned', 'Read', 'Read own'] },
    { label: 'Student records', cells: ['Read', 'Full', 'Assigned', 'Read', 'Read own'] },
    { label: 'Behaviour & attendance', cells: ['Read', '—', 'Homeroom', 'Full', 'Read own'] },
    { label: 'Family messaging', cells: ['Monitor', '—', 'Assigned', 'Full', 'Write own'] },
    { label: 'School settings', cells: ['—', '—', '—', 'Full', '—'] }
  ]
};

const cellTone = (value) => {
  if (value === '—') return 'none';
  if (value === 'Full') return 'full';
  if (value === 'Monitor') return 'monitor';
  return 'partial';
};

const workflow = [
  { title: 'Register the school', body: 'A director account is created and the school profile, streams and grade levels are set up once.', owner: 'Platform owner' },
  { title: 'Build the curriculum', body: 'The academic coordinator adds the subjects for each grade, marks decisive subjects, and sets pass marks.', owner: 'Academics' },
  { title: 'Enroll students', body: 'The registrar creates student accounts with their ID, class and photo, and links each one to a family account.', owner: 'Registrar' },
  { title: 'Assign staff', body: 'Teachers are given subject assignments and homeroom classes, which is what scopes what they can see and edit.', owner: 'Director' },
  { title: 'Teach and assess', body: 'Papers are set, students sit them, and results are graded automatically or entered by hand on the marks grid.', owner: 'Teachers' },
  { title: 'Report and follow up', body: 'Report cards are generated, rankings and risk flags update, and the people responsible are notified automatically.', owner: 'Leadership' }
];

const advantages = [
  { icon: 'checkCircle', title: 'One number, one source of truth', body: 'A mark is entered once. Because every mark records its origin — typed or calculated — the value a report card prints is the value everyone sees.' },
  { icon: 'clock', title: 'Hours returned to staff', body: 'Bulk entry, automatic exam grading and generated report cards remove the retyping that used to fill a whole afternoon.' },
  { icon: 'bell', title: 'The right person is told, automatically', body: 'When a mark changes, the subject teacher and the homeroom teacher are notified with the old and new value, so nothing is discovered by accident.' },
  { icon: 'alert', title: 'Problems surface early', body: 'Running averages, subject-level weakness and risk flags mean a student in trouble is identified while there is still time to act.' },
  { icon: 'lock', title: 'Separation without confusion', body: 'A registrar cannot reach academic records and a director cannot quietly edit results. Access is enforced on the server, not hidden in the menu.' },
  { icon: 'zap', title: 'Works from any device', body: 'The browser is the whole application. Staff enter marks from a laptop in the office; students and parents read results from a phone.' },
  { icon: 'history', title: 'Nothing is trapped in a cupboard', body: 'Every record is stored centrally, with an audit log of who changed what and when, so a disputed mark is answered with evidence.' },
  { icon: 'heart', title: 'Families stop being a blind spot', body: 'Parents see their own children without asking, which removes the endless stream of result queries that used to land on office staff.' }
];

const faqs = [
  {
    q: 'Do we need new hardware or an installation on every computer?',
    a: 'No. EduOS runs in the browser. Staff, students and families sign in from a laptop, tablet or phone, and the same account works wherever they are. No per-machine installation and no client updates.'
  },
  {
    q: 'What happens to the exam score when a teacher overrides a mark?',
    a: 'The exam score is kept. The override becomes the value that prints, but the underlying calculated result remains visible as a fallback and as evidence. Nothing is silently thrown away.'
  },
  {
    q: 'Can a mark be changed after a report card is published?',
    a: 'The marks policy decides who may edit and when. If an edit is allowed, it is recorded in the audit log with the previous value, the new value and the staff member responsible.'
  },
  {
    q: 'Who can see a student’s records?',
    a: 'Only the roles whose work requires it. Teachers see their assigned subjects and homeroom, families see their own children, the registrar handles identity and enrollment, and leadership reads summaries. Boundaries are enforced on the server.'
  },
  {
    q: 'Are families able to contact the school directly?',
    a: 'Yes, through monitored family threads and absence requests. Conversations are scoped to the child and the relevant staff, and risky messages are escalated for review before they spread.'
  },
  {
    q: 'Is the data stored in one place?',
    a: 'Yes. Records live centrally rather than on individual machines, which is what makes the same number visible to every role and what makes backup and recovery possible.'
  },
  {
    q: 'Can EduOS run inside a school network?',
    a: 'Yes. EduOS can be deployed as a self-hosted web application: the server and database run on infrastructure the school controls, and staff devices connect over the local network or the internet.'
  }
];

const contactCards = [
  {
    icon: 'mail',
    label: 'Email the team',
    value: 'binamesfin1@gmail.com',
    detail: 'Platform questions, access issues, feedback and partnership enquiries. Include your school name and the account involved so we can help faster.',
    href: 'mailto:binamesfin1@gmail.com',
    action: 'Send an email'
  },
  {
    icon: 'user',
    label: 'Meet the creator',
    value: 'Biniam Mesfin',
    detail: 'The developer behind EduOS and BnexusAI. Background, featured projects and the story of how the platform was built.',
    to: '/developer',
    action: 'Open developer profile'
  },
  {
    icon: 'building',
    label: 'Your school office',
    value: 'Every school, its own workspace',
    detail: 'Each school manages its own accounts, results and family access. Contact your school administrator first for account and result queries.',
    action: 'Managed by each school'
  },
  {
    icon: 'key',
    label: 'Accounts & onboarding',
    value: 'Sign in or register',
    detail: 'Already enrolled? Sign in with the username or student ID your school gave you. Starting a new school? Begin the registration process.',
    to: '/login',
    action: 'Go to sign in'
  }
];

const footerLinks = [
  {
    title: 'Platform',
    links: [
      { href: '#platform', label: 'What EduOS does' },
      { href: '#workspaces', label: 'Workspaces' },
      { href: '#security', label: 'Access & permissions' },
      { href: '#faq', label: 'Questions' }
    ]
  },
  {
    title: 'Get started',
    links: [
      { to: '/login', label: 'Sign in' },
      { to: '/register', label: 'Register a school' },
      { to: '/developer', label: 'Developer profile' },
      { href: '#contact', label: 'Contact' }
    ]
  }
];

export default function Welcome() {
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeRole, setActiveRole] = useState(0);
  const [openFaq, setOpenFaq] = useState(0);
  const [progress, setProgress] = useState(0);

  // Navbar gains a background once the page is scrolled, and the top rail
  // tracks reading progress through the page.
  useEffect(() => {
    const navbar = document.querySelector('.w-nav');
    const handleScroll = () => {
      if (navbar) navbar.classList.toggle('scrolled', window.scrollY > 50);
      const max = document.documentElement.scrollHeight - window.innerHeight;
      setProgress(max > 0 ? Math.min(1, window.scrollY / max) : 0);
    };
    handleScroll();
    window.addEventListener('scroll', handleScroll, { passive: true });
    return () => window.removeEventListener('scroll', handleScroll);
  }, []);

  // Sections fade up as they enter the viewport.
  useEffect(() => {
    const els = document.querySelectorAll('[data-reveal]');
    if (!els.length) return;
    if (prefersReducedMotion()) {
      els.forEach(el => el.classList.add('revealed'));
      return;
    }
    const obs = new IntersectionObserver((entries) => {
      entries.forEach(e => { if (e.isIntersecting) { e.target.classList.add('revealed'); obs.unobserve(e.target); } });
    }, { threshold: 0.1, rootMargin: '0px 0px -40px 0px' });
    els.forEach(el => obs.observe(el));
    return () => obs.disconnect();
  }, []);

  const closeMenu = () => setMenuOpen(false);
  const role = roles[activeRole];

  return (
    <div className="landing w-page">
      <div className="w-progress" style={{ transform: `scaleX(${progress})` }} aria-hidden="true" />

      <nav className="landing-nav w-nav">
        <div className="container w-nav-inner">
          <Link to="/welcome" className="nav-brand" onClick={closeMenu}>
            <BrandMark size={24} />
            <span className="brand-grad">EduOS</span>
          </Link>

          <div className="w-nav-links">
            {navLinks.map((l) => <a key={l.href} href={l.href}>{l.label}</a>)}
          </div>

          <div className="w-nav-actions">
            <Link to="/login" className="btn btn-ghost w-nav-signin">Sign in</Link>
            <Link to="/register" className="btn btn-primary">Get started</Link>
            <button
              type="button"
              className="w-nav-toggle"
              onClick={() => setMenuOpen(o => !o)}
              aria-expanded={menuOpen}
              aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            >
              <Icon name={menuOpen ? 'x' : 'menu'} size={20} />
            </button>
          </div>
        </div>

        {menuOpen && (
          <div className="w-mobile-drawer">
            {navLinks.map((l) => <a key={l.href} href={l.href} onClick={closeMenu}>{l.label}</a>)}
            <div className="w-mobile-actions">
              <Link to="/login" className="btn btn-outline btn-block" onClick={closeMenu}>Sign in</Link>
              <Link to="/register" className="btn btn-primary btn-block" onClick={closeMenu}>Get started</Link>
            </div>
          </div>
        )}
      </nav>

      <div className="w-aurora" aria-hidden="true">
        <span className="w-orb w-orb-a"></span>
        <span className="w-orb w-orb-b"></span>
        <span className="w-orb w-orb-c"></span>
        <span className="w-grid-glow"></span>
      </div>

      <header className="w-hero">
        <div className="container w-hero-grid">
          <div className="w-hero-copy fade-up delay-1">
            <span className="w-badge"><span className="w-badge-dot" /> Multi-school SaaS · Grades 1–12</span>
            <h1 className="w-hero-title">
              Every result. Every decision.<br />
              <span className="grad-hl">One accountable record.</span>
            </h1>
            <p className="w-hero-lead">
              EduOS is a multi-school operating system for every grade from 1 to 12. It runs
              the subject catalogue, the exam room, the marks grid, the report card and the
              conversation with families across every school on the platform — and it keeps a
              record of where every number came from, so a disputed mark is answered with
              evidence instead of an argument.
            </p>
            <p className="w-hero-sub">
              Each staff member gets a workspace built for their job, and nobody sees more than
              they are meant to. Exams are graded the moment they are submitted, manual marks
              are tagged as such, and the teacher who owns a subject and the homeroom teacher
              of a class are told automatically when a mark moves.
            </p>
            <div className="w-hero-actions">
              <Link to="/login" className="btn btn-primary btn-lg">
                Sign in to your workspace <Icon name="chevronRight" size={16} />
              </Link>
              <a href="#platform" className="btn btn-outline btn-lg">Explore the platform</a>
            </div>
            <ul className="w-hero-proof">
              {heroProof.map((p) => (
                <li key={p.label}><Icon name={p.icon} size={15} /> {p.label}</li>
              ))}
            </ul>
          </div>

          <div className="w-hero-visual fade-up delay-2">
            <div className="w-float w-float-a"><Icon name="shield" size={14} /> Access enforced on the server</div>
            <div className="w-float w-float-b"><Icon name="history" size={14} /> Every edit logged</div>

            <div
              className="w-ledger"
              role="img"
              aria-label="Illustrative mark ledger showing a grade 8 mathematics score of 87.5 calculated from an exam, with a correction from 82 and both teachers notified."
            >
              <div className="w-ledger-top">
                <span className="w-ledger-title"><Icon name="clipboardList" size={15} /> Mark ledger</span>
                <span className="w-live"><span className="w-live-dot" /> Live</span>
              </div>

              <div className="w-ledger-student">
                <span className="w-student-avatar">HT</span>
                <span className="w-student-meta">
                  <b>Hana Tesfaye</b>
                  <span>Grade 8 · Section A</span>
                </span>
                <span className="w-student-subject">Mathematics</span>
              </div>

              <div className="w-ledger-score">
                <span className="w-score">87.5</span>
                <span className="w-score-den">/ 100</span>
                <span className="w-origin"><Icon name="sparkles" size={12} /> Calculated from exam</span>
              </div>

              <div className="w-formula">
                <div className="w-formula-row">
                  <span>Exam paper</span><b>90</b><span className="w-weight">× 40%</span><b className="w-formula-total">36.0</b>
                </div>
                <div className="w-formula-row">
                  <span>Coursework</span><b>84</b><span className="w-weight">× 60%</span><b className="w-formula-total">50.4</b>
                </div>
              </div>

              <div className="w-ledger-change">
                <span className="w-change-mark"><Icon name="edit" size={12} /></span>
                <div>
                  <b>Mark corrected 82 → 87.5</b>
                  <span>Academic coordinator · 09:42 · reason recorded</span>
                </div>
              </div>

              <div className="w-ledger-notify">
                <span className="w-notify-label">Notified</span>
                <span className="w-notify-chip"><span className="w-avatar">AT</span> Subject teacher</span>
                <span className="w-notify-chip"><span className="w-avatar">HK</span> Homeroom</span>
              </div>

              <div className="w-ledger-foot">
                <span><Icon name="lock" size={12} /> Stored centrally</span>
                <span><Icon name="checkCircle" size={12} /> Source retained</span>
                <span><Icon name="history" size={12} /> Audited</span>
              </div>
            </div>
          </div>
        </div>

        <div className="container w-trust">
          <span className="w-trust-label">Built for schools of every size</span>
          <span className="w-trust-school"><BrandMark size={18} /> Multi-school SaaS · Grades 1–12</span>
          <span className="w-trust-sep">·</span>
          <span className="w-trust-item"><Icon name="zap" size={14} /> No installation on staff devices</span>
          <span className="w-trust-sep">·</span>
          <span className="w-trust-item"><Icon name="lock" size={14} /> Role-scoped by default</span>
        </div>
      </header>

      <section className="container w-stats" aria-label="Platform at a glance">
        {stats.map((s) => (
          <div className="w-stat" key={s.label}>
            <div className="w-stat-value"><CountUp to={s.value} suffix={s.suffix} /></div>
            <div className="w-stat-label">{s.label}</div>
            <div className="w-stat-note">{s.note}</div>
          </div>
        ))}
      </section>

      <section id="problem" className="w-section">
        <div className="container w-split">
          <div className="w-split-head">
            <span className="eyebrow">The problem</span>
            <h2 className="w-title">Most schools are not short of effort. They are short of a reliable record.</h2>
            <p className="w-lede">
              These are the failures that show up every term, what causes each of them, and
              why they keep coming back. Each one is a record problem before it is a
              people problem.
            </p>

            <div className="w-beforeafter">
              <div className="w-ba-col w-ba-before">
                <span className="w-ba-title"><Icon name="x" size={14} /> Before</span>
                <ul>
                  <li>Marks live in three places</li>
                  <li>Corrections happen by phone</li>
                  <li>Families queue for results</li>
                </ul>
              </div>
              <div className="w-ba-col w-ba-after">
                <span className="w-ba-title"><Icon name="check" size={14} /> With EduOS</span>
                <ul>
                  <li>One ledger, one number</li>
                  <li>The right people are notified</li>
                  <li>Families read results themselves</li>
                </ul>
              </div>
            </div>
          </div>

          <ol className="w-problem-list">
            {problems.map((p, i) => (
              <li className="w-problem" key={p.title} data-reveal style={{ transitionDelay: `${(i % 3) * 0.06}s` }}>
                <span className="w-problem-index">{String(i + 1).padStart(2, '0')}</span>
                <div className="w-problem-body">
                  <h3>{p.title}</h3>
                  <p>{p.body}</p>
                  <span className="w-cause"><Icon name="info" size={13} /> {p.cause}</span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section id="platform" className="w-section w-section-tint">
        <div className="container">
          <div className="w-head w-head-center">
            <span className="eyebrow">The platform</span>
            <h2 className="w-title">Six connected areas, each owning a part of the school year</h2>
            <p className="w-lede">
              Nothing here is a summary screen. It is the work itself — done on the system
              instead of on paper, and connected so a change in one area reaches the others.
            </p>
          </div>

          <div className="w-module-grid">
            {modules.map((m, i) => (
              <article className="w-module" key={m.title} data-reveal style={{ transitionDelay: `${(i % 3) * 0.06}s` }}>
                <div className="w-module-top">
                  <span className="w-module-icon"><Icon name={m.icon} size={20} /></span>
                  <span className="w-module-num">{m.num}</span>
                </div>
                <h3>{m.title}</h3>
                <span className="w-module-tag">{m.tag}</span>
                <p>{m.body}</p>
                <ul className="w-points">
                  {m.points.map((pt) => (
                    <li key={pt}><Icon name="check" size={13} /> {pt}</li>
                  ))}
                </ul>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="w-section">
        <div className="container">
          <div className="w-band" data-reveal>
            <div className="w-band-copy">
              <span className="eyebrow">The accountability layer</span>
              <h2 className="w-title">A mark is not just a number. It is a claim with a history.</h2>
              <p className="w-lede">
                Two students can both show 87.5 and mean very different things: one sat an
                exam that was auto-graded, the other was entered by a teacher and later
                corrected. EduOS keeps that difference, so a report card can always be
                explained rather than defended.
              </p>
              <div className="w-band-note">
                <Icon name="info" size={16} />
                <span>The chain below is the same for every mark: capture, tag, resolve, publish. No step can silently overwrite the one before it.</span>
              </div>
            </div>

            <ol className="w-pipeline">
              {provenance.map((p, i) => (
                <li className="w-pipe-step" key={p.step} data-reveal style={{ transitionDelay: `${i * 0.08}s` }}>
                  <span className="w-pipe-num">{i + 1}</span>
                  <div>
                    <b>{p.step}</b>
                    <p>{p.body}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </section>

      <section id="workspaces" className="w-section w-section-tint">
        <div className="container">
          <div className="w-head w-head-center">
            <span className="eyebrow">Workspaces</span>
            <h2 className="w-title">One platform. A different room for every job.</h2>
            <p className="w-lede">
              Everyone signs in on the same page with the identifier their school gave them.
              What they see afterwards is decided by their role — and that boundary is
              enforced by the server, not hidden in the menu.
            </p>
          </div>

          <div className="w-role-tabs" role="tablist" aria-label="Workspaces by role">
            {roles.map((r, i) => (
              <button
                key={r.title}
                type="button"
                role="tab"
                id={`role-tab-${i}`}
                aria-selected={activeRole === i}
                aria-controls="role-panel"
                tabIndex={activeRole === i ? 0 : -1}
                className={`w-role-tab${activeRole === i ? ' is-active' : ''}`}
                onClick={() => setActiveRole(i)}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowRight') { e.preventDefault(); setActiveRole((activeRole + 1) % roles.length); }
                  if (e.key === 'ArrowLeft') { e.preventDefault(); setActiveRole((activeRole - 1 + roles.length) % roles.length); }
                }}
              >
                <Icon name={r.icon} size={16} />
                <span>{r.title}</span>
              </button>
            ))}
          </div>

          <div
            className="w-role-panel"
            id="role-panel"
            role="tabpanel"
            aria-labelledby={`role-tab-${activeRole}`}
            key={role.title}
          >
            <div className="w-role-main">
              <div className="w-role-heading">
                <span className="w-role-icon"><Icon name={role.icon} size={24} /></span>
                <div>
                  <span className="w-role-workspace">{role.workspace} workspace</span>
                  <h3>{role.title}</h3>
                </div>
              </div>
              <p className="w-role-body">{role.body}</p>

              <div className="w-role-can">
                <span className="w-role-can-label">What this workspace owns</span>
                <ul>
                  {role.can.map((c) => <li key={c}><Icon name="check" size={13} /> {c}</li>)}
                </ul>
              </div>
            </div>

            <aside className="w-role-side">
              <div className="w-boundary">
                <span className="w-boundary-label"><Icon name="lock" size={14} /> Boundary</span>
                <p>{role.boundary}</p>
              </div>
              <div className="w-role-hint">
                <Icon name="key" size={14} />
                <span>Sign in with your <b>{role.hint}</b>.</span>
              </div>
              <Link to="/login" className="btn btn-outline btn-block">
                Open the {role.workspace.toLowerCase()} workspace
              </Link>
            </aside>
          </div>
        </div>
      </section>

      <section id="security" className="w-section">
        <div className="container">
          <div className="w-head">
            <span className="eyebrow">Access &amp; permissions</span>
            <h2 className="w-title">The menu never decides who can see what. The server does.</h2>
            <p className="w-lede">
              Hiding a button is not security. Every request is checked against the role and
              the record it targets, so a role that should not reach a record cannot reach it
              — even if it knows the address.
            </p>
          </div>

          <div className="w-matrix-wrap" data-reveal>
            <table className="w-matrix">
              <caption className="w-sr-only">Permission summary by workspace</caption>
              <thead>
                <tr>
                  <th scope="col">Area</th>
                  {permissions.columns.map((c) => <th scope="col" key={c}>{c}</th>)}
                </tr>
              </thead>
              <tbody>
                {permissions.rows.map((row) => (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    {row.cells.map((cell, i) => (
                      <td key={`${row.label}-${permissions.columns[i]}`}>
                        <span className={`w-pill w-pill-${cellTone(cell)}`}>{cell}</span>
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="w-matrix-note">
            <Icon name="info" size={14} /> “Assigned” means only the subjects, classes or children
            attached to that account. “Read” is view-only. “Full” includes editing and, where the
            policy allows, approving.
          </p>
        </div>
      </section>

      <section className="w-section w-section-tint">
        <div className="container">
          <div className="w-head w-head-center">
            <span className="eyebrow">How it works</span>
            <h2 className="w-title">From an empty school to a published report card</h2>
            <p className="w-lede">
              The same order every time, with a clear owner at each step. Nothing waits for a
              spreadsheet to be passed around.
            </p>
          </div>

          <ol className="w-timeline">
            {workflow.map((s, i) => (
              <li className="w-timeline-item" key={s.title} data-reveal style={{ transitionDelay: `${i * 0.05}s` }}>
                <span className="w-timeline-num">{String(i + 1).padStart(2, '0')}</span>
                <div className="w-timeline-body">
                  <div className="w-timeline-top">
                    <h3>{s.title}</h3>
                    <span className="w-timeline-owner">{s.owner}</span>
                  </div>
                  <p>{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="w-section">
        <div className="container">
          <div className="w-head w-head-center">
            <span className="eyebrow">What a school gets</span>
            <h2 className="w-title">The advantages are practical, not theoretical</h2>
            <p className="w-lede">
              Fewer retyped numbers, faster reporting, earlier intervention, and a record that
              can be trusted when it matters.
            </p>
          </div>

          <div className="w-adv-grid">
            {advantages.map((a, i) => (
              <article className="w-adv" key={a.title} data-reveal style={{ transitionDelay: `${(i % 4) * 0.05}s` }}>
                <span className="w-adv-icon"><Icon name={a.icon} size={19} /></span>
                <h3>{a.title}</h3>
                <p>{a.body}</p>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section id="faq" className="w-section w-section-tint">
        <div className="container w-faq-layout">
          <div className="w-faq-head">
            <span className="eyebrow">Questions</span>
            <h2 className="w-title">The answers a school actually asks for</h2>
            <p className="w-lede">
              If your question is not here, email the team directly — the contact section
              below reaches a person, not a ticket queue.
            </p>
            <a href="#contact" className="w-text-link">Go to contact <Icon name="chevronRight" size={14} /></a>
          </div>

          <div className="w-faq">
            {faqs.map((f, i) => {
              const open = openFaq === i;
              return (
                <div className={`w-faq-item${open ? ' is-open' : ''}`} key={f.q}>
                  <button
                    type="button"
                    className="w-faq-q"
                    aria-expanded={open}
                    aria-controls={`faq-a-${i}`}
                    onClick={() => setOpenFaq(open ? -1 : i)}
                  >
                    <span>{f.q}</span>
                    <Icon name="chevronDown" size={18} className="w-chev" />
                  </button>
                  <div className="w-faq-a" id={`faq-a-${i}`} aria-hidden={!open}>
                    <div><p>{f.a}</p></div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <section id="contact" className="w-section">
        <div className="container">
          <div className="w-contact-band" data-reveal>
            <div className="w-contact-intro">
              <span className="eyebrow">Contact</span>
              <h2 className="w-title">A real person is on the other end.</h2>
              <p className="w-lede">
                Whether you are setting up a school, stuck at sign-in, or want to understand
                how EduOS would fit your timetable, the fastest route is a short, specific
                email.
              </p>

              <ul className="w-check-list">
                <li><Icon name="check" size={14} /> Your school’s name and the role you hold</li>
                <li><Icon name="check" size={14} /> The username or student ID involved</li>
                <li><Icon name="check" size={14} /> The page you were on, and what you expected</li>
                <li><Icon name="check" size={14} /> A screenshot when something looks wrong</li>
              </ul>

              <div className="w-contact-direct">
                <span className="w-contact-direct-label">Prefer to write directly?</span>
                <a href="mailto:binamesfin1@gmail.com">binamesfin1@gmail.com <Icon name="chevronRight" size={14} /></a>
              </div>
            </div>

            <div className="w-contact-grid">
              {contactCards.map((c) => {
                const inner = (
                  <>
                    <span className="w-contact-icon"><Icon name={c.icon} size={20} /></span>
                    <span className="w-contact-label">{c.label}</span>
                    <span className="w-contact-value">{c.value}</span>
                    <span className="w-contact-detail">{c.detail}</span>
                    <span className="w-contact-action">
                      {c.action} {c.href || c.to ? <Icon name="chevronRight" size={14} /> : null}
                    </span>
                  </>
                );
                if (c.href) {
                  return <a className="w-contact-card" href={c.href} key={c.label}>{inner}</a>;
                }
                if (c.to) {
                  return <Link className="w-contact-card" to={c.to} key={c.label}>{inner}</Link>;
                }
                return <div className="w-contact-card is-static" key={c.label}>{inner}</div>;
              })}
            </div>
          </div>
        </div>
      </section>

      <section className="w-section w-cta-section">
        <div className="container">
          <div className="w-cta" data-reveal>
            <div className="w-cta-copy">
              <span className="eyebrow">Ready when you are</span>
              <h2 className="w-title">Run your next term on EduOS</h2>
              <p className="w-lede">
                Sign in with the username or student ID your school gave you, and you will land
                in the workspace built for your role. Starting a new school? Registration is
                the first step.
              </p>
            </div>
            <div className="w-cta-actions">
              <Link to="/login" className="btn btn-primary btn-lg">Get started</Link>
              <Link to="/register" className="btn btn-outline btn-lg">Register your school</Link>
              <span className="w-cta-note">Questions first? <a href="#contact">Talk to the team</a>.</span>
            </div>
          </div>
        </div>
      </section>

      <footer className="w-footer">
        <div className="container w-footer-grid">
          <div className="w-footer-brand">
            <Link to="/welcome" className="nav-brand">
              <BrandMark size={24} />
              <span className="brand-grad">EduOS</span>
            </Link>
            <p>
              A multi-school SaaS platform for every grade from 1 to 12 — curriculum, exams,
              marks, report cards, families and the audit trail that connects them.
            </p>
            <span className="w-footer-by">
              Created by <Link to="/developer">Biniam Mesfin</Link>, a student at Nejo Ifa Boru.
            </span>
          </div>

          {footerLinks.map((col) => (
            <div className="w-footer-col" key={col.title}>
              <h4>{col.title}</h4>
              <ul>
                {col.links.map((l) => (
                  <li key={l.label}>
                    {l.to ? <Link to={l.to}>{l.label}</Link> : <a href={l.href}>{l.label}</a>}
                  </li>
                ))}
              </ul>
            </div>
          ))}

          <div className="w-footer-col">
            <h4>Contact</h4>
            <ul>
              <li><a href="mailto:binamesfin1@gmail.com">binamesfin1@gmail.com</a></li>
              <li><a href="#contact">Support &amp; school onboarding</a></li>
              <li><span className="w-footer-muted">Based in Nejo, Oromia, Ethiopia</span></li>
            </ul>
          </div>
        </div>

        <div className="container w-footer-bottom">
          <span>© {new Date().getFullYear()} EduOS · Multi-School Management Platform</span>
          <span>Built with React, Node.js and MongoDB · Cloud or school-network deployment</span>
        </div>
      </footer>
    </div>
  );
}
