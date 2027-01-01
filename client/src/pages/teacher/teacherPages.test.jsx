// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, within, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TeacherDashboard from './Dashboard';
import TeacherSchedule from './Schedule';
import TeacherAbsence from './Absence';
import TeacherExams from './Exams';
import TeacherAssignments from './Assignments';
import api from '../../api';

const mockAuth = vi.hoisted(() => ({
  session: {
    role: 'homeroom_teacher', admin_id: 'teacher-1', full_name: 'Aisha Bekele',
    school_id: 'school-1', homeroom_grade: 11
  }
}));

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  assetUrl: (path) => path || ''
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ session: mockAuth.session, loading: false })
}));

vi.mock('../../utils/portal', () => ({
  useRoleFlags: () => ({
    base: '/teacher',
    canAuthorExams: (count) => Number(count) > 0
  })
}));

const overview = {
  profile: {
    name: 'Aisha Bekele',
    role: 'homeroom_teacher',
    homeroom: { grade: 11, section: 'A', label: 'Grade 11 A' }
  },
  academicYear: '2026/2027',
  stats: {
    students: 32, subjects: 3, classes: 1, marks: 120, grading: 2, exams: 4,
    pendingApprovals: 1, myOpenLeave: 0, upcomingExams: 1, liveExams: 0, draftAssignments: 1
  },
  classes: [{ key: '11|A', label: 'Grade 11 A', studentCount: 32, isHomeroom: true }],
  today: { entries: [] },
  pendingAbsence: [{
    id: 'req-1', studentName: 'Sara Kebede', requestTypeLabel: 'Leave permission',
    fromDate: '2026-11-09', toDate: '2026-11-10'
  }],
  myLeave: [],
  gradingQueue: [{
    id: 'asg-1', title: 'Cell lab report', subjectName: 'Biology',
    gradeLevel: 11, pending: 2, dueDate: '2026-11-12'
  }],
  upcomingExams: [{
    id: 'exam-1', title: 'Biology Midterm', subjectName: 'Biology',
    gradeLevel: 11, scheduledStart: '2026-11-20T08:00:00.000Z'
  }],
  performance: {
    markCount: 120,
    subjectAverages: [{ name: 'Biology', average: 78.4, marks: 50 }],
    topStudents: [{ studentId: 'STU1001', name: 'Sara Kebede', classLabel: 'Grade 11 A', average: 91 }]
  }
};

const schedule = {
  context: { academicYearName: '2026/2027' },
  teacher: { name: 'Aisha Bekele' },
  config: {
    days: ['Monday', 'Tuesday'],
    periods: [{ kind: 'lesson', number: 1, label: 'Period 1', startTime: '08:00', endTime: '08:45' }]
  },
  entries: [{
    id: 'tt-1', day: 1, period: 1, startTime: '08:00', endTime: '08:45',
    subjectName: 'Biology', classLabel: 'Grade 11 A', room: 'R1'
  }],
  summary: { scheduledPeriods: 1, teachingHours: 1, classes: 1 },
  issues: []
};

function mockNetwork() {
  api.get.mockImplementation((url) => {
    if (url === '/admin/teacher-dashboard') return Promise.resolve({ data: overview });
    if (url.startsWith('/admin/timetable/teacher/')) return Promise.resolve({ data: schedule });
    if (url === '/absence/all') {
      return Promise.resolve({
        data: {
          requests: [{
            _id: 'req-1', studentName: 'Sara Kebede', studentId: 'STU1001', grade: 11, section: 'A',
            requestType: 'leave_permission', requestTypeLabel: 'Leave permission',
            status: 'pending_approval', fromDate: '2026-11-09', toDate: '2026-11-10',
            reason: 'Family trip', canDecide: true, createdAt: '2026-11-08T10:00:00.000Z'
          }]
        }
      });
    }
    if (url === '/absence/my-requests') {
      return Promise.resolve({
        data: {
          requests: [{
            _id: 'req-2', requestType: 'leave', requestTypeLabel: 'Leave', status: 'approved',
            fromDate: '2026-10-01', toDate: '2026-10-01', staffRemarks: 'Approved'
          }]
        }
      });
    }
    if (url === '/admin/exams') {
      return Promise.resolve({
        data: {
          exams: [{
            _id: 'exam-1', title: 'Biology Midterm', subjectId: 'subj-1', gradeLevel: 11,
            durationMinutes: 60, maxMarks: 100, semester: 1, includeInFinalMark: true,
            calculatorEnabled: false, status: 'pending', scheduledStart: '2026-11-20T08:00:00.000Z',
            createdBy: 'teacher-1', resultsReleasedAt: null
          }, {
            _id: 'exam-shared', title: 'Shared Mathematics Paper', subjectId: 'subj-1', gradeLevel: 11,
            durationMinutes: 60, maxMarks: 100, semester: 1, includeInFinalMark: true,
            calculatorEnabled: false, status: 'active', scheduledStart: null,
            createdBy: 'director-1', resultsReleasedAt: null
          }]
        }
      });
    }
    if (url === '/admin/my-subjects') {
      return Promise.resolve({ data: { subjects: [{ _id: 'subj-1', name: 'Biology', gradeLevel: 11 }] } });
    }
    if (url === '/features/assignments/admin') {
      return Promise.resolve({
        data: {
          assignments: [{
            _id: 'asg-1', title: 'Cell lab report', description: 'Write up the cell lab.',
            subjectName: 'Biology', gradeLevel: 11, section: 'A', stream: 'Natural',
            status: 'published', dueDate: '2026-11-12T15:00:00.000Z', maxScore: 20,
            assignedById: 'teacher-1', fileName: 'brief.pdf'
          }, {
            _id: 'asg-other', title: 'Another teacher task', assignedById: 'teacher-2'
          }]
        }
      });
    }
    if (url === '/features/assignments/asg-1/submissions') {
      return Promise.resolve({
        data: {
          submissions: [{
            _id: 'sub-1', studentName: 'Sara Kebede', studentId: 'STU1001',
            submittedAt: '2026-11-11T10:00:00.000Z', isLate: false,
            content: 'My answer', fileName: '', score: null, feedback: ''
          }]
        }
      });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function renderPage(node) {
  return render(<MemoryRouter initialEntries={['/teacher']}>{node}</MemoryRouter>);
}

beforeEach(() => {
  vi.clearAllMocks();
  mockNetwork();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Teacher-only workspace pages', () => {
  it('renders the scoped teacher dashboard instead of school-wide analysis', async () => {
    renderPage(<TeacherDashboard />);
    expect(await screen.findByText(/Welcome back, Aisha/)).toBeTruthy();
    expect(screen.getByText('Grading queue')).toBeTruthy();
    expect(screen.getByText('Leave decisions')).toBeTruthy();
    expect(screen.getByText('Cell lab report')).toBeTruthy();
    expect(screen.getAllByText('Sara Kebede').length).toBeGreaterThan(0);
    expect(screen.queryByText('School Analysis')).toBeNull();
    expect(api.get).toHaveBeenCalledWith('/admin/teacher-dashboard');
    expect(api.get).not.toHaveBeenCalledWith('/admin/dashboard');
  });

  it('renders the weekly timetable with rooms and free periods', async () => {
    renderPage(<TeacherSchedule />);
    expect(await screen.findByText('My schedule')).toBeTruthy();
    expect(screen.getByText('Weekly timetable')).toBeTruthy();
    expect(screen.getAllByText('Biology').length).toBeGreaterThan(0);
    expect(screen.getByText(/Teaching hours/)).toBeTruthy();
  });

  it('separates the teacher leave form from the homeroom decision queue', async () => {
    renderPage(<TeacherAbsence />);
    expect(await screen.findByText('Your leave, your class queue')).toBeTruthy();
    expect(screen.getByText('Ask for leave or absence')).toBeTruthy();
    expect(screen.getByText('Requests from my class')).toBeTruthy();
    expect(screen.getByText('Family trip')).toBeTruthy();
    expect(screen.getByRole('button', { name: /approve/i })).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/absence/all', { params: { scope: 'incoming' } });
  });

  it('renders exam cards with result and lifecycle controls', async () => {
    renderPage(<TeacherExams />);
    expect(await screen.findByRole('heading', { name: 'My exams' })).toBeTruthy();
    const card = screen.getByText('Biology Midterm').closest('article');
    expect(card).toBeTruthy();
    expect(within(card).getByText('Scheduled')).toBeTruthy();
    expect(within(card).queryByText('Open now')).toBeNull();
    expect(within(card).getByText('Results: Hidden')).toBeTruthy();
    expect(screen.getByRole('button', { name: /new exam/i })).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/admin/exams');
  });

  it('shows the full action menu on a shared exam for its subject teacher', async () => {
    renderPage(<TeacherExams />);
    expect(await screen.findByRole('heading', { name: 'My exams' })).toBeTruthy();

    const card = screen.getByText('Shared Mathematics Paper').closest('article');
    const trigger = within(card).getByRole('button', { name: 'More exam actions' });
    fireEvent.click(trigger);

    expect(await screen.findByRole('menuitem', { name: 'Release results now' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: /Schedule or hide results/ })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Close exam' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Edit exam' })).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: 'Delete exam' })).toBeTruthy();
  });

  it('shows only the teacher own assignments and opens grading', async () => {
    renderPage(<TeacherAssignments />);
    expect(await screen.findByRole('heading', { name: 'My assignments' })).toBeTruthy();
    expect(screen.getByText('Cell lab report')).toBeTruthy();
    expect(screen.queryByText('Another teacher task')).toBeNull();
    expect(screen.getByText('0 of 1 graded')).toBeTruthy();
    expect(screen.getByRole('button', { name: /grade 1/i })).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/features/assignments/asg-1/submissions');
    expect(api.get).not.toHaveBeenCalledWith('/features/assignments/asg-other/submissions');
  });
});
