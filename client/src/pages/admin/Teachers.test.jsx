// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AdminTeachers from './Teachers';
import api from '../../api';

const mockAuth = vi.hoisted(() => ({ role: 'admin', adminId: 'me' }));

vi.mock('../../api', () => ({
  default: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() },
  assetUrl: (path) => path || ''
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    session: {
      role: mockAuth.role,
      admin_id: mockAuth.adminId,
      school_id: 'school-1'
    },
    loading: false
  })
}));

const teachers = [
  {
    _id: 't1', fullName: 'Amina Bekele', username: 'amina', role: 'homeroom_teacher',
    department: 'Natural Science', categoryId: 'c1', isActive: true, isOnline: true,
    homeroomGrade: 9, homeroomSection: 'A', email: 'amina@example.com',
    createdAt: '2025-01-01T00:00:00.000Z', lastSeen: null
  },
  {
    _id: 't2', fullName: 'Bekele Tadesse', username: 'bekele', role: 'registrar',
    department: 'Administration', categoryId: 'c2', isActive: true, isOnline: false,
    email: 'bekele@example.com', createdAt: '2025-02-01T00:00:00.000Z',
    lastSeen: new Date(Date.now() - 3600000).toISOString()
  },
  {
    _id: 't3', fullName: 'Chaltu Desta', username: 'chaltu', role: 'academics',
    department: 'Academics', categoryId: null, isActive: false,
    inactiveReason: 'Left at the end of term', isOnline: false,
    createdAt: '2024-09-01T00:00:00.000Z'
  },
  {
    _id: 't4', fullName: 'Dawit Ayele', username: 'dawit', role: 'cafeteria_manager',
    department: 'Support', categoryId: null, isActive: true, isOnline: false,
    createdAt: '2024-09-02T00:00:00.000Z'
  }
];

const assignments = [
  { _id: 'a1', adminId: 't1', assignmentType: 'homeroom', gradeLevel: 9, section: 'A' },
  {
    _id: 'a2', adminId: 't1', assignmentType: 'subject',
    subjectId: { _id: 's1', name: 'Biology', gradeLevel: 9, stream: 'Natural Science' }
  }
];

const categories = [
  { _id: 'c1', name: 'Science', permissions: [] },
  { _id: 'c2', name: 'Office', permissions: ['students.view'] }
];

const directory = {
  teachers,
  assignments,
  categories,
  departments: ['Administration', 'Academics', 'Natural Science', 'Support']
};

function mockNetwork() {
  api.get.mockImplementation((url) => {
    if (url === '/admin/teachers') return Promise.resolve({ data: directory });
    if (url === '/admin/teachers/t1') {
      return Promise.resolve({
        data: {
          teacher: teachers[0],
          assignments,
          category: categories[0],
          audit: [{
            _id: 'log-1',
            action: 'teacher_create',
            details: { role: 'homeroom_teacher', department: 'Natural Science' },
            createdAt: '2025-01-01T00:00:00.000Z'
          }],
          references: {
            exams: 0, questionBank: 0, practiceQuizzes: 0, examSchedules: 0,
            classes: 1, departments: 0, homeroomHistory: 1, total: 2
          }
        }
      });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  api.patch.mockResolvedValue({ data: { teacher: { ...teachers[0], isActive: false } } });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/teachers']}>
      <AdminTeachers />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
  mockAuth.role = 'admin';
  mockAuth.adminId = 'me';
  mockNetwork();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('School workforce directory', () => {
  it('renders real overview figures and every derived staff category', async () => {
    renderPage();

    expect(await screen.findByText('Amina Bekele')).toBeTruthy();
    expect(screen.getByText('Bekele Tadesse')).toBeTruthy();
    expect(screen.getByText('Chaltu Desta')).toBeTruthy();
    expect(screen.getByText('Dawit Ayele')).toBeTruthy();

    const overviewRegion = screen.getByRole('region', { name: 'Workforce overview' });
    const total = within(overviewRegion).getByRole('button', { name: /Total workers/ });
    expect(within(total).getByText('4')).toBeTruthy();
    expect(within(total).getByText('3 active')).toBeTruthy();
    expect(within(total).getByText('1 inactive')).toBeTruthy();

    const teaching = within(overviewRegion).getByRole('button', { name: /Teaching staff/ });
    expect(within(teaching).getByText('1')).toBeTruthy();
    const administration = within(overviewRegion).getByRole('button', { name: /Administration/ });
    expect(within(administration).getByText('1')).toBeTruthy();
    const leadership = within(overviewRegion).getByRole('button', { name: /Academic leadership/ });
    expect(within(leadership).getByText('1')).toBeTruthy();
    const support = within(overviewRegion).getByRole('button', { name: /Support staff/ });
    expect(within(support).getByText('1')).toBeTruthy();

    expect(screen.getByRole('button', { name: /Teaching Staff/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Other Staff/ })).toBeTruthy();
    expect(screen.getAllByText('Online').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('Grade 9-A')).toBeTruthy();
    expect(screen.getByText('Biology')).toBeTruthy();
    expect(screen.getByText('Office')).toBeTruthy();
  });

  it('filters by category, search, employment and clears filters', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    fireEvent.click(screen.getByRole('button', { name: /Academic Leadership/ }));
    expect(await screen.findByText('Chaltu Desta')).toBeTruthy();
    expect(screen.queryByText('Amina Bekele')).toBeNull();
    expect(screen.getByText(/Category:/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear all filters' }));
    await screen.findByText('Amina Bekele');

    fireEvent.change(
      screen.getByPlaceholderText('Search by name, username, role, or department...'),
      { target: { value: 'registrar' } }
    );
    await waitFor(() => {
      expect(screen.queryByText('Amina Bekele')).toBeNull();
    }, { timeout: 1000 });
    expect(screen.getByText('Bekele Tadesse')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Filter by employment status'), { target: { value: 'inactive' } });
    await waitFor(() => {
      expect(screen.queryByText('Bekele Tadesse')).toBeNull();
    });
    // The search and employment filters are combined, so nothing remains.
    expect(screen.getByText('No workers match these filters')).toBeTruthy();

    fireEvent.click(screen.getAllByRole('button', { name: 'Clear all filters' })[0]);
    await screen.findByText('Amina Bekele');
    fireEvent.change(screen.getByLabelText('Filter by employment status'), { target: { value: 'inactive' } });
    expect(await screen.findByText('Chaltu Desta')).toBeTruthy();
    expect(screen.queryByText('Amina Bekele')).toBeNull();
    expect(screen.getByText(/Left at the end of term/)).toBeTruthy();
  });

  it('opens the quick view with real responsibilities and hides credentials', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    fireEvent.click(screen.getByRole('button', { name: 'Quick view Amina Bekele' }));

    expect(await screen.findByText('Worker quick view')).toBeTruthy();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/admin/teachers/t1'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Science')).toBeTruthy();
    expect(within(dialog).getByText('Grade 9-A')).toBeTruthy();
    expect(within(dialog).getByText('Biology')).toBeTruthy();
    expect(within(dialog).getByText(/This account is named by 2 school records/)).toBeTruthy();
    expect(within(dialog).queryByText(/passwordHash|resetToken/i)).toBeNull();
    expect(within(dialog).getByRole('link', { name: /Open full profile/ })).toBeTruthy();
  });

  it('deactivates a worker through the guarded status endpoint', async () => {
    renderPage();
    await screen.findByText('Amina Bekele');

    fireEvent.click(screen.getByRole('button', { name: 'Actions for Amina Bekele' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Deactivate account/ }));

    expect(await screen.findByText('Change employment status')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Deactivate account' }));

    await waitFor(() => {
      expect(api.patch).toHaveBeenCalledWith('/admin/teachers/t1/status', {
        isActive: false,
        reason: ''
      });
    });
  });

  it('limits an academic coordinator to teacher accounts', async () => {
    mockAuth.role = 'academics';
    renderPage();
    await screen.findByText('Amina Bekele');

    expect(screen.queryByRole('button', { name: 'Export directory' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Select Amina Bekele' }).disabled).toBe(false);
    expect(screen.getByRole('checkbox', { name: 'Select Bekele Tadesse' }).disabled).toBe(true);
    expect(screen.getByRole('checkbox', { name: 'Select Chaltu Desta' }).disabled).toBe(true);
    expect(screen.getByRole('checkbox', { name: 'Select Dawit Ayele' }).disabled).toBe(true);
  });
});
