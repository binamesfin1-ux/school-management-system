// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminTimetable from './Timetable';
import api from '../../api';

const mockState = vi.hoisted(() => ({
  flags: { can: () => true }
}));

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  assetUrl: (value) => value || ''
}));

vi.mock('../../utils/portal', () => ({
  useRoleFlags: () => mockState.flags
}));

const config = {
  _id: 'config-1',
  academicYearId: 'year-1',
  name: 'Standard week',
  days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'],
  periods: [
    { number: 1, label: 'Period 1', startTime: '08:00', endTime: '08:45', kind: 'lesson' },
    { number: 2, label: 'Period 2', startTime: '08:45', endTime: '09:30', kind: 'lesson' },
    { number: null, label: 'Morning break', startTime: '09:30', endTime: '09:50', kind: 'break' },
    { number: 3, label: 'Period 3', startTime: '09:50', endTime: '10:35', kind: 'lesson' }
  ],
  roomRequired: false
};

const options = {
  school: { name: 'Test High School', logo: '' },
  academicYears: [{ _id: 'year-1', name: '2026-2027', isCurrent: true }],
  currentAcademicYearId: 'year-1',
  academicYearName: '2026-2027',
  classes: [{
    gradeLevel: 11,
    section: 'A',
    stream: '',
    label: 'Grade 11 / A',
    studentCount: 24,
    sources: ['students']
  }],
  subjects: [
    { _id: 'subject-1', name: 'Mathematics', gradeLevel: 11, stream: '', isEes: false },
    { _id: 'subject-2', name: 'English', gradeLevel: 11, stream: '', isEes: false }
  ],
  teachers: [
    { _id: 'teacher-1', name: 'Test Teacher', role: 'homeroom_teacher' },
    { _id: 'teacher-2', name: 'English Teacher', role: 'subject_teacher' }
  ],
  teacherAssignments: [
    { adminId: 'teacher-1', subjectId: 'subject-1', gradeLevel: 11, section: 'A' }
  ],
  rooms: [
    { _id: 'room-1', name: 'Room 101', code: 'R101', kind: 'classroom', capacity: 40 }
  ],
  config
};

const classData = {
  context: {
    schoolId: 'school-1',
    schoolName: 'Test High School',
    academicYearId: 'year-1',
    academicYearName: '2026-2027',
    gradeLevel: 11,
    section: 'A',
    stream: '',
    classLabel: 'Grade 11 / A',
    status: 'draft',
    version: 0,
    publishedAt: null,
    publishedByName: ''
  },
  config,
  entries: [
    {
      _id: 'entry-1',
      academicYearId: 'year-1',
      gradeLevel: 11,
      section: 'A',
      stream: '',
      day: 1,
      period: 1,
      startTime: '08:00',
      endTime: '08:45',
      subjectId: 'subject-1',
      subjectName: 'Mathematics',
      teacherId: 'teacher-1',
      teacherName: 'Test Teacher',
      roomId: 'room-1',
      room: 'Room 101',
      notes: 'Bring calculators',
      classLabel: 'Grade 11 / A',
      dayLabel: 'Monday'
    },
    {
      _id: 'entry-2',
      academicYearId: 'year-1',
      gradeLevel: 11,
      section: 'A',
      stream: '',
      day: 2,
      period: 2,
      startTime: '08:45',
      endTime: '09:30',
      subjectId: 'subject-2',
      subjectName: 'English',
      teacherId: 'teacher-2',
      teacherName: 'English Teacher',
      roomId: '',
      room: '',
      notes: '',
      classLabel: 'Grade 11 / A',
      dayLabel: 'Tuesday'
    }
  ],
  stats: {
    scheduledPeriods: 2,
    totalPeriods: 15,
    completionPercent: 13,
    teachingHours: 1.5,
    emptyPeriods: 13,
    teacherConflicts: 0,
    roomConflicts: 0,
    issueCounts: { error: 0, warning: 1, info: 0 }
  },
  issues: [{
    id: 'issue-1',
    type: 'empty_periods',
    severity: 'warning',
    title: 'Many empty periods',
    detail: '13 teaching periods have no lesson.',
    action: 'Fill the empty slots or confirm the class is intentionally part-time.',
    day: 1,
    period: 2
  }],
  issueCounts: { error: 0, warning: 1, info: 0 },
  duplicates: 0
};

const teacherData = {
  teacher: { _id: 'teacher-1', name: 'Test Teacher' },
  context: { academicYearId: 'year-1', academicYearName: '2026-2027' },
  config,
  entries: classData.entries.slice(0, 1),
  issues: [],
  summary: { scheduledPeriods: 1, teachingHours: 0.8, classes: 1, conflicts: 0 }
};

const roomData = {
  room: { _id: 'room-1', name: 'Room 101', code: 'R101', kind: 'classroom', capacity: 40 },
  context: { academicYearId: 'year-1', academicYearName: '2026-2027' },
  config,
  entries: classData.entries.slice(0, 1),
  issues: [],
  summary: { scheduledPeriods: 1, classes: 1, conflicts: 0 }
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/timetable?year=year-1&grade=11&section=A']}>
      <AdminTimetable />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockState.flags = { can: () => true };
  api.get.mockImplementation((url) => {
    if (url === '/admin/timetable/options') return Promise.resolve({ data: options });
    if (url === '/admin/timetable/class') return Promise.resolve({ data: classData });
    if (url === '/admin/timetable/config') return Promise.resolve({ data: { config, context: classData.context } });
    if (url === '/admin/timetable/availability') {
      return Promise.resolve({ data: { teacherConflicts: [], roomConflicts: [], classConflicts: [] } });
    }
    if (url.startsWith('/admin/timetable/teacher/')) return Promise.resolve({ data: teacherData });
    if (url.startsWith('/admin/timetable/room/')) return Promise.resolve({ data: roomData });
    return Promise.resolve({ data: {} });
  });
  api.post.mockImplementation((url) => {
    if (url === '/admin/timetable/entries') return Promise.resolve({ data: { entry: { _id: 'entry-3' } } });
    if (url === '/admin/timetable/publish') return Promise.resolve({ data: { plan: { status: 'published' } } });
    return Promise.resolve({ data: {} });
  });
  api.put.mockResolvedValue({ data: {} });
  api.delete.mockResolvedValue({ data: {} });
});

afterEach(() => {
  cleanup();
});

describe('Director class timetable workspace', () => {
  it('loads the real class, overview stats and searchable weekly grid', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Class timetable' })).toBeTruthy();
    expect(screen.getAllByText('Grade 11 / A').length).toBeGreaterThan(0);
    expect(screen.getByText('Scheduled periods')).toBeTruthy();
    expect(screen.getByText('2/15')).toBeTruthy();
    expect(screen.getByText('Teaching hours')).toBeTruthy();
    expect(screen.getAllByText('Mathematics').length).toBeGreaterThan(0);
    expect(screen.getAllByText('English').length).toBeGreaterThan(0);
    expect(screen.getByRole('tab', { name: 'Weekly grid' })).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/admin/timetable/options', expect.any(Object));
    expect(api.get).toHaveBeenCalledWith('/admin/timetable/class', expect.objectContaining({
      params: expect.objectContaining({ gradeLevel: '11', section: 'A', academicYearId: 'year-1' })
    }));

    fireEvent.change(screen.getByLabelText('Search timetable'), { target: { value: 'English' } });
    expect(screen.queryByRole('button', { name: /Mathematics, Monday period 1/ })).toBeNull();
    expect(screen.getByRole('button', { name: /English, Tuesday period 2/ })).toBeTruthy();
    expect(screen.getByText(/Showing 1 of 2 lessons/)).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: /Issues/ }));
    expect(await screen.findByText('1 item needs review')).toBeTruthy();
    expect(screen.getByText('Many empty periods')).toBeTruthy();
  });

  it('schedules a lesson from an empty period through the real API', async () => {
    renderPage();
    await screen.findByRole('button', { name: /Mathematics, Monday period 1/ });

    fireEvent.click(screen.getByRole('button', { name: 'Add a lesson on Monday, Period 2' }));
    const dialog = await screen.findByRole('dialog', { name: 'Schedule a lesson' });

    fireEvent.change(within(dialog).getByLabelText('Subject'), { target: { value: 'subject-1' } });
    fireEvent.change(within(dialog).getByLabelText('Teacher'), { target: { value: 'teacher-1' } });
    fireEvent.change(within(dialog).getByLabelText('Room'), { target: { value: 'room-1' } });
    fireEvent.change(within(dialog).getByLabelText(/Notes/), { target: { value: 'Bring graph paper' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save lesson' }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/admin/timetable/entries', expect.objectContaining({
        academicYearId: 'year-1',
        gradeLevel: 11,
        section: 'A',
        day: 1,
        period: 2,
        subjectId: 'subject-1',
        teacherId: 'teacher-1',
        roomId: 'room-1',
        notes: 'Bring graph paper'
      }));
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Schedule a lesson' })).toBeNull();
    });
    expect(screen.getByText('Lesson scheduled.')).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/admin/timetable/class', expect.objectContaining({
      params: expect.objectContaining({ gradeLevel: 11, section: 'A' })
    }));
  });

  it('publishes the working version and refreshes the publication state', async () => {
    renderPage();
    await screen.findByRole('button', { name: /Mathematics, Monday period 1/ });

    fireEvent.click(screen.getByRole('button', { name: /Publish timetable/ }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/admin/timetable/publish', expect.objectContaining({
        academicYearId: 'year-1',
        gradeLevel: 11,
        section: 'A'
      }));
    });
    expect(await screen.findByText(/Timetable published/)).toBeTruthy();
  });

  it('opens the setup, copy, bulk and staff/room views without losing the class', async () => {
    renderPage();
    await screen.findByRole('button', { name: /Mathematics, Monday period 1/ });

    fireEvent.click(screen.getByRole('button', { name: 'Bulk schedule' }));
    expect(await screen.findByRole('dialog', { name: 'Bulk schedule lessons' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Bulk schedule lessons' })).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Copy timetable' }));
    expect(await screen.findByRole('dialog', { name: 'Copy a timetable' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Copy a timetable' })).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Timetable setup' }));
    expect(await screen.findByRole('dialog', { name: 'Timetable setup' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Timetable setup' })).getByRole('button', { name: 'Cancel' }));

    fireEvent.click(screen.getByRole('tab', { name: 'Teacher' }));
    expect(await screen.findByRole('heading', { name: 'Test Teacher' })).toBeTruthy();
    expect(screen.getAllByText('Teaching hours').length).toBeGreaterThan(1);

    fireEvent.click(screen.getByRole('tab', { name: 'Room' }));
    expect(await screen.findByRole('heading', { name: 'Room 101' })).toBeTruthy();
    expect(screen.getByText('Capacity')).toBeTruthy();
  });
});
