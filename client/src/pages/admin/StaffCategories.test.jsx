// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, within, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import StaffCategories from './StaffCategories';
import api from '../../api';

const mockAuth = vi.hoisted(() => ({ role: 'admin', adminId: 'me' }));

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn() }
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

vi.mock('../../utils/portal', () => ({
  useRoleFlags: () => ({
    role: mockAuth.role,
    isDirector: mockAuth.role === 'admin' || mockAuth.role === 'director',
    isAcademic: mockAuth.role === 'academics',
    isRegistrar: mockAuth.role === 'registrar',
    base: '/admin'
  })
}));

const catalog = {
  permissions: ['students.view', 'students.history', 'attendance.report', 'audit.view'],
  groups: [
    {
      key: 'students-records',
      label: 'Students & Records',
      icon: 'users',
      description: 'Student profiles and record history.',
      capabilities: [
        {
          key: 'students.view',
          label: 'View student records',
          description: 'Open student profiles, class lists and the student directory.',
          restricted: false,
          restrictedReason: ''
        },
        {
          key: 'students.history',
          label: 'View student history',
          description: 'Read the enrolment, academic and status history of a student.',
          restricted: false,
          restrictedReason: ''
        }
      ]
    },
    {
      key: 'attendance-meals',
      label: 'Attendance & Meals',
      icon: 'clipboard',
      description: 'Daily registers and attendance reporting.',
      capabilities: [
        {
          key: 'attendance.report',
          label: 'View attendance reports',
          description: 'Read monthly and class-level attendance summaries.',
          restricted: false,
          restrictedReason: ''
        }
      ]
    },
    {
      key: 'administration-security',
      label: 'Administration & Security',
      icon: 'shield',
      description: 'Audit history and platform operations.',
      capabilities: [
        {
          key: 'audit.view',
          label: 'View audit history',
          description: 'Read the school audit trail of staff and system actions.',
          restricted: true,
          restrictedReason: 'Audit history is restricted to director oversight.'
        }
      ]
    }
  ],
  presets: [
    {
      key: 'academic-read',
      name: 'Academic read-only',
      description: 'Adds read-only views across student records.',
      permissions: ['students.view']
    }
  ],
  icons: [{ key: 'grad', label: 'Teaching' }],
  colors: [{ key: 'teal', label: 'Teal' }],
  restricted: [
    { key: 'audit.view', label: 'View audit history', groupLabel: 'Administration & Security', reason: 'Audit history is restricted to director oversight.' }
  ]
};

const categories = [
  {
    _id: 'c1',
    name: 'Science Department',
    description: 'Teachers who share science planning and laboratory responsibilities.',
    icon: 'grad',
    color: 'teal',
    permissions: ['students.view'],
    memberCount: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z'
  },
  {
    _id: 'c2',
    name: 'Office Team',
    description: 'Front-office staff who keep school records moving.',
    icon: 'briefcase',
    color: 'blue',
    permissions: [],
    memberCount: 0,
    createdAt: '2026-01-01T00:00:00.000Z'
  }
];

const teachers = [
  {
    _id: 't1', fullName: 'Amina Bekele', username: 'amina', role: 'homeroom_teacher',
    department: 'Natural Science', categoryId: 'c1', isActive: true, isOnline: true
  },
  {
    _id: 't2', fullName: 'Bereket Tadesse', username: 'bereket', role: 'registrar',
    department: 'Administration', categoryId: null, isActive: true, isOnline: false
  }
];

function mockNetwork({ categoriesData = categories, categoryStatus = 200 } = {}) {
  api.get.mockImplementation((url) => {
    if (url === '/admin/staff-categories/permission-catalog') {
      return Promise.resolve({ data: catalog });
    }
    if (url === '/admin/staff-categories') {
      if (categoryStatus !== 200) {
        return Promise.reject({ response: { data: { error: 'Categories are offline.' } } });
      }
      return Promise.resolve({ data: { categories: categoriesData } });
    }
    if (url === '/admin/teachers') {
      return Promise.resolve({ data: { teachers } });
    }
    if (url === '/admin/staff-categories/c1') {
      return Promise.resolve({
        data: {
          category: { ...categories[0], memberCount: 1 },
          members: [teachers[0]],
          activity: [
            {
              _id: 'activity-1',
              action: 'staff_category_create',
              actorType: 'admin',
              actorName: 'Director',
              details: { name: 'Science Department', permissionCount: 1 },
              createdAt: '2026-01-01T00:00:00.000Z'
            },
            {
              _id: 'activity-2',
              action: 'staff_category_assign',
              actorType: 'admin',
              actorName: 'Director',
              details: {
                fullName: 'Amina Bekele',
                categoryId: 'c1',
                categoryName: 'Science Department',
                previousCategoryId: '',
                previousCategoryName: ''
              },
              createdAt: '2026-01-02T00:00:00.000Z'
            }
          ]
        }
      });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  api.post.mockResolvedValue({ data: { category: { ...categories[1], _id: 'new-category', name: 'New Category' } } });
  api.put.mockResolvedValue({ data: { category: categories[0], teacher: teachers[0] } });
  api.delete.mockResolvedValue({ data: { ok: true, unassigned: 1 } });
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/staff-categories']}>
      <StaffCategories />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuth.role = 'admin';
  mockAuth.adminId = 'me';
  mockNetwork();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Staff categories center', () => {
  it('renders real overview figures, category identities and access summaries', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Staff Categories' })).toBeTruthy();
    expect(await screen.findByText('Science Department')).toBeTruthy();
    expect(screen.getByText('Office Team')).toBeTruthy();
    expect(screen.getByText('1 additional capability')).toBeTruthy();
    expect(screen.getByText('Role access only', { selector: '.sc-card-access-head' })).toBeTruthy();
    expect(screen.getByText('No members yet')).toBeTruthy();

    const overview = screen.getByRole('region', { name: 'Staff category overview' });
    expect(within(overview).getByText('Total categories')).toBeTruthy();
    expect(within(overview).getByText('2')).toBeTruthy();
    expect(within(overview).getByText('Categorized staff')).toBeTruthy();
    expect(within(overview).getByText('Unassigned staff')).toBeTruthy();
    expect(within(overview).getByText('Additional capabilities')).toBeTruthy();
    expect(within(overview).queryByText('Review recommended')).toBeNull();
  });

  it('opens real category details with members and recorded activity', async () => {
    renderPage();
    await screen.findByText('Science Department');

    fireEvent.click(screen.getByRole('button', { name: 'View Science Department category details' }));

    expect(await screen.findByText('Category details')).toBeTruthy();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith('/admin/staff-categories/c1'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Science Department')).toBeTruthy();
    expect(within(dialog).getByText('Amina Bekele')).toBeTruthy();
    expect(within(dialog).getByText('Category created')).toBeTruthy();
    expect(within(dialog).getByText('Member added')).toBeTruthy();
    expect(within(dialog).getByText('View student records')).toBeTruthy();
  });

  it('filters category cards from the overview and search', async () => {
    renderPage();
    await screen.findByText('Science Department');

    const search = screen.getByLabelText('Search staff categories');
    fireEvent.change(search, { target: { value: 'Office' } });
    await waitFor(() => expect(screen.queryByText('Science Department')).toBeNull());
    expect(screen.getByText('Office Team')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Clear category search'));
    await screen.findByText('Science Department');

    const overview = screen.getByRole('region', { name: 'Staff category overview' });
    fireEvent.click(within(overview).getByRole('button', { name: /Additional capabilities/ }));
    await waitFor(() => expect(screen.queryByText('Office Team')).toBeNull());
    expect(screen.getByText('Science Department')).toBeTruthy();
    expect(screen.getByText('With additional access', { selector: 'strong' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    await screen.findByText('Office Team');
  });

  it('keeps capability editing searchable, restricted grants locked and unsaved changes guarded', async () => {
    renderPage();
    await screen.findByText('Science Department');

    fireEvent.click(screen.getByLabelText('More actions for Science Department'));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Manage access' }));

    expect(await screen.findByText('Manage additional access')).toBeTruthy();
    expect(screen.getByText('This category adds access. It never replaces a role.')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'View student records' }).checked).toBe(true);
    expect(screen.getByRole('checkbox', { name: 'Select all eligible capabilities in Students & Records' }).indeterminate).toBe(true);

    fireEvent.change(screen.getByLabelText('Search capabilities'), { target: { value: 'audit' } });
    const restricted = await screen.findByRole('checkbox', { name: 'View audit history' });
    expect(restricted.disabled).toBe(true);
    expect(screen.getByText('Audit history is restricted to director oversight.')).toBeTruthy();
    expect(screen.getAllByText(/Restricted/).length).toBeGreaterThan(0);

    fireEvent.change(screen.getByDisplayValue('Science Department'), { target: { value: 'Science Faculty' } });
    fireEvent.click(screen.getByLabelText('Close'));
    expect(await screen.findByText('Discard unsaved changes?')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByText('Discard unsaved changes?')).toBeNull();
    fireEvent.click(screen.getByLabelText('Close'));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() => expect(screen.queryByText('Manage additional access')).toBeNull());
  });

  it('offers safe templates in the empty state without granting access', async () => {
    mockNetwork({ categoriesData: [] });
    renderPage();

    expect(await screen.findByText('Organize your workforce around shared responsibilities')).toBeTruthy();
    expect(screen.getByText(/Templates never grant capabilities automatically/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Teaching Team/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Teaching Team/ }));
    expect(await screen.findByText('New staff category')).toBeTruthy();
    expect(screen.getByDisplayValue('Teaching Team')).toBeTruthy();
    expect(screen.getByDisplayValue(/Teachers who share planning/)).toBeTruthy();
    expect(screen.getAllByRole('checkbox').every((checkbox) => !checkbox.checked)).toBe(true);
  });

  it('flags restricted legacy access and blocks adding new members', async () => {
    mockNetwork({
      categoriesData: [
        ...categories,
        {
          _id: 'c3',
          name: 'Legacy Access',
          description: 'An old category that still carries a restricted grant.',
          icon: 'shield',
          color: 'rose',
          permissions: ['audit.view'],
          memberCount: 0,
          createdAt: '2025-01-01T00:00:00.000Z'
        }
      ]
    });
    renderPage();
    await screen.findByText('Legacy Access');

    const overview = screen.getByRole('region', { name: 'Staff category overview' });
    expect(within(overview).getByText('Review recommended')).toBeTruthy();

    fireEvent.click(within(overview).getByRole('button', { name: /Unassigned staff/ }));
    expect(await screen.findByText('Some categories are not listed')).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[1]);
    await waitFor(() => expect(screen.queryByText('Some categories are not listed')).toBeNull());

    fireEvent.click(screen.getByRole('button', { name: 'Manage Legacy Access members' }));
    expect(await screen.findByText('New members cannot be added yet')).toBeTruthy();
    expect(screen.queryByText('Add staff')).toBeNull();
    expect(screen.getByText(/restricted legacy grant/)).toBeTruthy();
  });

  it('hides director-only category controls from the academic coordinator', async () => {
    mockAuth.role = 'academics';
    renderPage();
    await screen.findByText('Science Department');

    expect(screen.queryByRole('button', { name: /New Category/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Permission guide/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Science Department members/ })).toBeTruthy();
  });

  it('shows a clear error state when categories cannot be loaded', async () => {
    mockNetwork({ categoryStatus: 500 });
    renderPage();

    expect(await screen.findByText('Staff categories unavailable')).toBeTruthy();
    expect(screen.getByText('Categories are offline.')).toBeTruthy();
  });
});
