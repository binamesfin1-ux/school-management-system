// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AbsenceManage from './AbsenceManage';
import api from '../../api';

const mockState = vi.hoisted(() => ({ role: 'admin', scope: null }));

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  assetUrl: (value) => value
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    session: { role: mockState.role, admin_id: 'admin-1', school_id: 'school-1' },
    loading: false
  })
}));

vi.mock('../../context/WorkspaceScope', () => ({
  useWorkspaceScope: () => mockState.scope
}));

vi.mock('./DirectorAbsenceManage', () => ({
  default: () => <div>Director workspace</div>
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockState.role = 'admin';
  mockState.scope = null;
  api.get.mockImplementation((url) => {
    if (url === '/absence/all') return Promise.resolve({ data: { requests: [] } });
    if (url === '/absence/my-requests') return Promise.resolve({ data: { requests: [] } });
    return Promise.resolve({ data: {} });
  });
});

afterEach(() => cleanup());

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin/absence']}>
      <AbsenceManage />
    </MemoryRouter>
  );
}

describe('AbsenceManage director entry', () => {
  it('uses the management workspace for the director in the admin workspace', () => {
    renderPage();
    expect(screen.getByText('Director workspace')).toBeTruthy();
  });

  it('keeps the existing staff page when a director is reviewing a specialist workspace', async () => {
    mockState.scope = 'academics';
    renderPage();

    await waitFor(() => expect(screen.getByText('Ask for leave or absence')).toBeTruthy());
    expect(screen.queryByText('Director workspace')).toBeNull();
  });

  it('keeps the existing staff page for non-director roles', async () => {
    mockState.role = 'academics';
    renderPage();

    await waitFor(() => expect(screen.getByText('Ask for leave or absence')).toBeTruthy());
    expect(screen.queryByText('Director workspace')).toBeNull();
  });
});
