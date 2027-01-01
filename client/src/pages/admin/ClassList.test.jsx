// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminClassList from './ClassList';
import api from '../../api';

const mockRole = vi.hoisted(() => ({ role: 'homeroom_teacher' }));

vi.mock('../../api', () => ({
  default: { get: vi.fn() },
  assetUrl: (path) => path || ''
}));

vi.mock('../../utils/portal', () => ({
  useRoleFlags: () => {
    const role = mockRole.role;
    return {
      role,
      base: role === 'homeroom_teacher' || role === 'subject_teacher'
        ? '/teacher'
        : role === 'academics' ? '/academics' : '/admin',
      isTeacher: role === 'homeroom_teacher' || role === 'subject_teacher',
      isRegistrar: role === 'registrar'
    };
  }
}));

const roster = {
  students: [
    {
      _id: 's1', studentId: 'STU1001', firstName: 'Merriam', lastName: 'Ejigu',
      grade: 11, section: 'A', stream: 'Natural Science', sex: 'F', status: 'active',
      isSuspended: false, riskLevel: 'Safe', academicYear: '2026', admissionDate: '2024-09-10'
    },
    {
      _id: 's2', studentId: 'STU1002', firstName: 'Abebe', lastName: 'Kebede',
      grade: 11, section: 'A', stream: 'Natural Science', sex: 'M', status: 'active',
      isSuspended: false, riskLevel: 'Watch', academicYear: '2026'
    },
    {
      _id: 's3', studentId: 'STU1003', firstName: 'Sara', lastName: 'Bekele',
      grade: 11, section: 'A', stream: 'Natural Science', sex: 'F', status: 'active',
      isSuspended: false, riskLevel: 'Safe', academicYear: '2026'
    },
    {
      _id: 's4', studentId: 'STU1004', firstName: 'Noor', lastName: 'Hassen',
      grade: 11, section: 'A', stream: 'Natural Science', sex: 'F', status: 'active',
      isSuspended: false, riskLevel: 'Safe', academicYear: '2026'
    },
    {
      _id: 's5', studentId: 'STU1005', firstName: 'Dawit', lastName: 'Alemu',
      grade: 10, section: 'B', stream: null, sex: 'M', status: 'suspended',
      isSuspended: true, riskLevel: 'High Risk', academicYear: '2026'
    },
    {
      _id: 's6', studentId: 'STU1006', firstName: 'Hana', lastName: 'Tadesse',
      grade: 10, section: 'B', stream: null, sex: 'F', status: 'active',
      isSuspended: false, riskLevel: 'Safe', academicYear: '2026'
    }
  ],
  metrics: {
    // Marked students: 92, 55, 78 (class avg 75); 48, 72 (class avg 60).
    // Overall mean of the five complete records is 69.00.
    '11|A': [
      { studentId: 'STU1001', avg: 92, rank: 1 },
      { studentId: 'STU1002', avg: 55, rank: 3 },
      { studentId: 'STU1003', avg: 78, rank: 2 },
      { studentId: 'STU1004', avg: null, rank: null }
    ],
    '10|B': [
      { studentId: 'STU1005', avg: 48, rank: 2 },
      { studentId: 'STU1006', avg: 72, rank: 1 }
    ]
  },
  sections: ['A', 'B']
};

function mockRoster(data = roster) {
  api.get.mockResolvedValue({ data });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/teacher/class-list']}>
      <AdminClassList />
    </MemoryRouter>
  );
}

async function waitForRoster() {
  return screen.findAllByText('Merriam Ejigu');
}

beforeEach(() => {
  vi.resetAllMocks();
  mockRole.role = 'homeroom_teacher';
  mockRoster();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Class list', () => {
  it('shows real averages, missing marks and room-scoped links without inventing zeros', async () => {
    renderPage();

    expect(await waitForRoster()).toBeTruthy();
    expect(screen.getByText('Homeroom workspace')).toBeTruthy();
    expect(screen.getByText(/Scoped to your assigned homeroom classes only/)).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/admin/class-list', { params: {} });

    // Class Pulse reports the mean of the five complete records only.
    expect(screen.getByRole('heading', { name: 'Class Pulse' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Class average 69.00 out of 100' })).toBeTruthy();
    expect(screen.getByText('5 of 6 students with complete marks')).toBeTruthy();

    // No marks must stay missing, not become zero.
    expect(screen.getByRole('button', { name: /No complete marks: 1 student/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Average below 50: 1 student/ })).toBeTruthy();
    expect(screen.getAllByText('No marks yet').length).toBeGreaterThan(0);

    // Distribution bands add up to the full roster.
    expect(screen.getByRole('button', { name: /Average 85 and above: 1 student/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Average 70 to under 85: 2 students/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Average 50 to under 70: 1 student/ })).toBeTruthy();

    // Top and below-average lists are derived from recorded averages.
    expect(screen.getByText('Top performers')).toBeTruthy();
    expect(screen.getByText('Below average')).toBeTruthy();
    expect(screen.getByText('2 below the mean')).toBeTruthy();

    // Homeroom links stay inside the teacher workspace.
    const marksLinks = screen.getAllByRole('link', { name: 'View marks for Merriam Ejigu' });
    expect(marksLinks[0].getAttribute('href')).toBe('/teacher/student-marks/s1');
  });

  it('opens Class Pulse on the single class without a redundant switcher', async () => {
    mockRoster({
      students: roster.students.filter((student) => student.grade === 11),
      metrics: { '11|A': roster.metrics['11|A'] },
      sections: ['A']
    });
    renderPage();

    await screen.findAllByText('Merriam Ejigu');
    expect(screen.queryByRole('button', { name: /^All classes/ })).toBeNull();
    expect(screen.queryByRole('group', { name: 'Choose a class for Class Pulse' })).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Grade 11 · Section A' })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Class average 75.00 out of 100' })).toBeTruthy();
    expect(screen.getByText('Top of class')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reset' }).disabled).toBe(true);
  });

  it('switches Class Pulse to one class and filters the roster by score band', async () => {
    renderPage();
    await waitForRoster();

    fireEvent.click(screen.getByRole('button', { name: /^Grade 11 · A/ }));

    expect(screen.getByRole('img', { name: 'Class average 75.00 out of 100' })).toBeTruthy();
    expect(screen.getByText('3 of 4 students with complete marks')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Grade 11 · Section A' })).toBeTruthy();
    expect(screen.getByText('Top of class')).toBeTruthy();
    expect(screen.getByText('Below class average')).toBeTruthy();
    expect(screen.queryByText('Dawit Alemu')).toBeNull();

    // Click a band to filter the actual roster table.
    fireEvent.click(screen.getByRole('button', { name: /Average 50 to under 70: 1 student/ }));
    const table = screen.getByRole('table');
    expect(within(table).getByText('Abebe Kebede')).toBeTruthy();
    expect(within(table).queryByText('Merriam Ejigu')).toBeNull();
    expect(screen.getByText('1 of 4 students shown')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove average band filter 50–69' })).toBeTruthy();

    // Return to all classes and clear the band.
    fireEvent.click(screen.getByRole('button', { name: /^All classes/ }));
    expect(screen.getByRole('img', { name: 'Class average 69.00 out of 100' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Average below 50: 1 student/ }));
    const filtered = screen.getByRole('table');
    expect(within(filtered).getByText('Dawit Alemu')).toBeTruthy();
    expect(within(filtered).queryByText('Merriam Ejigu')).toBeNull();
    expect(screen.getByText('1 of 6 students shown')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Remove average band filter Below 50' }));
    expect(screen.getAllByText('6 students').length).toBeGreaterThanOrEqual(1);
  });

  it('sends filters to the API, shows active chips, and resets cleanly', async () => {
    renderPage();
    await waitForRoster();

    fireEvent.change(screen.getByLabelText('Grade'), { target: { value: '11' } });
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/admin/class-list', { params: { grade: '11' } });
    });
    expect(screen.getByRole('button', { name: 'Remove filter Grade 11' })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'false' } });
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/admin/class-list', { params: { grade: '11', suspended: 'false' } });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Remove filter Grade 11' }));
    await waitFor(() => {
      expect(api.get).toHaveBeenLastCalledWith('/admin/class-list', { params: { suspended: 'false' } });
    });

    // Search debounces before hitting the API.
    const callsBeforeSearch = api.get.mock.calls.length;
    fireEvent.change(screen.getByPlaceholderText('Name or student ID…'), { target: { value: 'mer' } });
    expect(api.get.mock.calls.length).toBe(callsBeforeSearch);
    await waitFor(() => {
      expect(api.get).toHaveBeenLastCalledWith('/admin/class-list', { params: { suspended: 'false', search: 'mer' } });
    }, { timeout: 2000 });

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    await waitFor(() => {
      expect(api.get).toHaveBeenLastCalledWith('/admin/class-list', { params: {} });
    });
    expect(screen.queryByRole('button', { name: 'Remove filter Grade 11' })).toBeNull();
  });

  it('opens the student quick view and copies the student ID with feedback', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });

    renderPage();
    await waitForRoster();

    fireEvent.click(screen.getAllByRole('button', { name: 'Open quick profile for Merriam Ejigu' })[0]);
    const dialog = await screen.findByRole('dialog', { name: 'Student profile' });
    expect(within(dialog).getAllByText('Merriam Ejigu').length).toBeGreaterThan(0);
    expect(within(dialog).getByText('92.00')).toBeTruthy();
    expect(within(dialog).getByText('#1')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy student ID STU1001' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('STU1001'));
    expect(await screen.findByText('Student ID STU1001 copied.')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    expect(screen.queryByText('Student ID STU1001 copied.')).toBeNull();
  });

  it('falls back to the pulse list for opening a student and for average when no marks exist', async () => {
    mockRoster({
      ...roster,
      students: roster.students.map((student) => ({ ...student })),
      metrics: {
        '11|A': roster.metrics['11|A'].map((row) => ({ ...row, avg: null, rank: null })),
        '10|B': roster.metrics['10|B'].map((row) => ({ ...row, avg: null, rank: null }))
      }
    });
    renderPage();
    await waitForRoster();

    expect(screen.getByRole('img', { name: 'No class average yet — no complete marks in this view' })).toBeTruthy();
    expect(screen.getByText('No complete mark sets yet')).toBeTruthy();
    expect(screen.getByRole('button', { name: /No complete marks: 6 students/ })).toBeTruthy();
    expect(screen.getByText('No complete averages yet.')).toBeTruthy();
    expect(screen.getByText('Every student with complete marks is at or above the average.')).toBeTruthy();
    expect(screen.getAllByText('No marks yet').length).toBeGreaterThanOrEqual(6);
  });

  it('shows role-aware copy and admin-scoped links for a director', async () => {
    mockRole.role = 'admin';
    renderPage();
    await waitForRoster();

    expect(screen.getByText('School roster')).toBeTruthy();
    expect(screen.getByText(/School-wide view across every grade and section/)).toBeTruthy();
    const marksLinks = screen.getAllByRole('link', { name: 'View marks for Merriam Ejigu' });
    expect(marksLinks[0].getAttribute('href')).toBe('/admin/student-marks/s1');
  });

  it('renders the empty homeroom state when a teacher has no class assigned', async () => {
    api.get.mockResolvedValue({ data: { students: [], metrics: {}, sections: [] } });
    renderPage();

    expect(await screen.findByText('No homeroom class assigned yet')).toBeTruthy();
    expect(screen.getByText(/not assigned to a homeroom class/)).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Class Pulse' })).toBeNull();
  });

  it('shows a loading skeleton then a retryable error state', async () => {
    api.get.mockReturnValueOnce(new Promise(() => {}));
    renderPage();
    expect(screen.getByText('Loading class roster…')).toBeTruthy();
  });

  it('shows a retryable error state and recovers on retry', async () => {
    api.get.mockRejectedValueOnce({ response: { data: { error: 'Roster service unavailable' } } });
    renderPage();
    expect(await screen.findByText('Roster service unavailable')).toBeTruthy();
    expect(screen.getByText('Could not load the class list')).toBeTruthy();

    mockRoster();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await waitForRoster()).toBeTruthy();
  });

  it('calls window.print from the hero print action', async () => {
    const print = vi.spyOn(window, 'print').mockImplementation(() => {});
    renderPage();
    await waitForRoster();

    fireEvent.click(screen.getByRole('button', { name: 'Print roster' }));
    expect(print).toHaveBeenCalledTimes(1);
  });
});
