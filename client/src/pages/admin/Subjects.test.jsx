// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminSubjects from './Subjects';
import api from '../../api';

const mockState = vi.hoisted(() => ({
  flags: {
    isAcademic: false,
    canEditCurriculum: false,
    can: () => true
  }
}));

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }
}));

vi.mock('../../utils/portal', () => ({
  useRoleFlags: () => mockState.flags
}));

const usage = {
  teacherAssignments: 2,
  exams: 3,
  marks: 24,
  timetableEntries: 4,
  questionBank: 8,
  learningResources: 1,
  assignments: 2,
  total: 44
};

const subject = {
  _id: 'subject-1',
  name: 'Advanced Mathematics',
  gradeLevel: 11,
  gradeLabel: 'Grade 11',
  stream: 'Natural Science',
  streamLabel: 'Natural Science',
  isEes: true,
  used: true,
  usage,
  shared: true,
  configurationCount: 2,
  createdAt: '2026-09-01T08:00:00.000Z',
  updatedAt: '2026-10-01T10:00:00.000Z'
};

const generalSubject = {
  _id: 'subject-2',
  name: 'English',
  gradeLevel: 10,
  gradeLabel: 'Grade 10',
  stream: null,
  streamLabel: 'General / No stream',
  isEes: false,
  used: false,
  usage: {
    teacherAssignments: 0,
    exams: 0,
    marks: 0,
    timetableEntries: 0,
    questionBank: 0,
    learningResources: 0,
    assignments: 0,
    total: 0
  },
  shared: false,
  configurationCount: 1,
  createdAt: null,
  updatedAt: null
};

const listResponse = {
  subjects: [subject, generalSubject],
  summary: {
    totalConfigurations: 2,
    uniqueSubjects: 2,
    gradesCovered: 2,
    streamsCovered: 1,
    eesConfigurations: 1,
    configurationIssues: 1,
    usedConfigurations: 1,
    unassignedTeacherConfigurations: 0
  },
  facets: {
    grades: [10, 11],
    streams: [
      { value: 'general', label: 'General / No stream' },
      { value: 'Natural Science', label: 'Natural Science' }
    ]
  },
  context: {
    schoolName: 'Test High School',
    currentAcademicYear: '2026-2027',
    subjectYearScoped: false,
    canEdit: false,
    lastUpdated: '2026-10-01T10:00:00.000Z'
  },
  diagnostics: [
    {
      id: 'duplicate:subject-1',
      code: 'duplicate_configuration',
      severity: 'error',
      title: 'Duplicate subject configuration: Advanced Mathematics',
      detail: 'Advanced Mathematics is configured 2 times for Grade 11 · Natural Science.',
      action: 'Keep one configuration and remove or merge the duplicate records.',
      subjectId: 'subject-1',
      subjectName: 'Advanced Mathematics',
      gradeLevel: 11,
      stream: 'Natural Science'
    }
  ],
  diagnosticsTruncated: false,
  pagination: { page: 1, limit: 25, total: 2, pages: 1 }
};

const detailsResponse = {
  subject,
  siblings: [generalSubject],
  dependencies: usage,
  diagnostics: [],
  context: listResponse.context
};

const matrixResponse = {
  grades: [
    {
      gradeLevel: 11,
      gradeLabel: 'Grade 11',
      activeStudents: 12,
      generalLabel: 'General / No stream',
      generalSubjects: [{ _id: 'subject-3', name: 'English', isEes: false }],
      generalEesSubjects: [],
      streams: [
        {
          stream: 'Natural Science',
          streamLabel: 'Natural Science',
          activeStudents: 8,
          subjects: [{ _id: 'subject-1', name: 'Advanced Mathematics', isEes: true }],
          eesSubjects: [{ _id: 'subject-1', name: 'Advanced Mathematics', isEes: true }]
        }
      ]
    }
  ],
  context: listResponse.context,
  summary: { grades: 1, streams: 1, configurations: 2 }
};

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/subjects']}>
      <AdminSubjects />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockState.flags = {
    isAcademic: false,
    canEditCurriculum: false,
    can: () => true
  };
  api.get.mockImplementation((url) => {
    if (url === '/admin/subjects') return Promise.resolve({ data: listResponse });
    if (url === '/admin/subjects/matrix') return Promise.resolve({ data: matrixResponse });
    if (url === '/admin/subjects/subject-1') return Promise.resolve({ data: detailsResponse });
    return Promise.resolve({ data: {} });
  });
  api.post.mockResolvedValue({ data: { subject } });
  api.put.mockResolvedValue({ data: { subject } });
  api.delete.mockResolvedValue({ data: { ok: true } });
});

afterEach(() => {
  cleanup();
});

describe('Subjects & Curriculum', () => {
  it('renders the director view as read-only and opens a subject drawer', async () => {
    renderPage();

    expect(await screen.findByText('Subjects & Curriculum')).toBeTruthy();
    expect(screen.getByText('Read-only oversight')).toBeTruthy();
    expect(screen.getByText('Advanced Mathematics')).toBeTruthy();
    expect(screen.getByText(/Test High School/)).toBeTruthy();
    expect(screen.getAllByText(/2026-2027/).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /add subject/i })).toBeNull();
    expect(screen.getByRole('button', { name: /export report/i })).toBeTruthy();
    expect(screen.getByText('Configuration issues')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Advanced Mathematics/i }));

    const dialog = await screen.findByRole('dialog', { name: 'Subject details' });
    expect(within(dialog).getByText('Advanced Mathematics')).toBeTruthy();
    expect(within(dialog).getByText('Dependencies')).toBeTruthy();
    expect(within(dialog).getByText('Teacher assignments')).toBeTruthy();
    expect(within(dialog).getByText('2 configurations')).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/admin/subjects/subject-1', expect.any(Object));
  });

  it('lets academic staff add a grade/stream configuration', async () => {
    mockState.flags = {
      isAcademic: true,
      canEditCurriculum: true,
      can: () => true
    };
    renderPage();

    await screen.findByText('Subjects & Curriculum');
    fireEvent.click(screen.getByRole('button', { name: /add subject/i }));

    const dialog = await screen.findByRole('dialog', { name: 'Add subject configuration' });
    fireEvent.change(within(dialog).getByLabelText(/Subject name/), { target: { value: 'Biology' } });
    fireEvent.change(within(dialog).getByLabelText(/^Grade/), { target: { value: '11' } });
    fireEvent.change(within(dialog).getByLabelText(/^Stream/), { target: { value: 'Natural Science' } });
    fireEvent.click(within(dialog).getByLabelText(/Decisive subject/));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add subject' }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/admin/subjects', {
        name: 'Biology',
        gradeLevel: 11,
        stream: 'Natural Science',
        isEes: true
      });
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'Add subject configuration' })).toBeNull();
    });
    expect(screen.getByText('Subject configuration added.')).toBeTruthy();
  });

  it('refreshes the curriculum matrix after a subject is added from that tab', async () => {
    mockState.flags = {
      isAcademic: true,
      canEditCurriculum: true,
      can: () => true
    };
    renderPage();
    await screen.findByText('Subjects & Curriculum');

    fireEvent.click(screen.getByRole('tab', { name: /grade & stream/i }));
    await screen.findByText('Natural Science');
    expect(api.get.mock.calls.filter(([url]) => url === '/admin/subjects/matrix')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: /add subject/i }));
    const dialog = await screen.findByRole('dialog', { name: 'Add subject configuration' });
    fireEvent.change(within(dialog).getByLabelText(/Subject name/), { target: { value: 'Biology' } });
    fireEvent.change(within(dialog).getByLabelText(/^Grade/), { target: { value: '11' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Add subject' }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/admin/subjects', expect.objectContaining({ name: 'Biology' }));
    });
    await waitFor(() => {
      expect(api.get.mock.calls.filter(([url]) => url === '/admin/subjects/matrix')).toHaveLength(2);
    });
  });

  it('shows the grade and stream matrix and curriculum health diagnostics', async () => {
    renderPage();
    await screen.findByText('Subjects & Curriculum');

    fireEvent.click(screen.getByRole('tab', { name: /grade & stream/i }));
    expect(await screen.findByText('Natural Science')).toBeTruthy();
    expect(screen.getByText('Advanced Mathematics')).toBeTruthy();
    expect(screen.getByText(/General subjects apply to every stream/i)).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/admin/subjects/matrix', expect.any(Object));

    fireEvent.click(screen.getByRole('tab', { name: /curriculum health/i }));
    expect(await screen.findByText('Duplicate subject configuration: Advanced Mathematics')).toBeTruthy();
    expect(screen.getAllByText('Critical').length).toBeGreaterThan(0);
    expect(screen.getByText(/Keep one configuration/i)).toBeTruthy();
  });
});
