// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import Register from './Register';
import api from '../../api';

const setSession = vi.hoisted(() => vi.fn());

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  assetUrl: (path) => path || ''
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ setSession, session: null, logout: vi.fn() })
}));

const SCHOOL = { _id: 'school-1', name: 'Test High School' };
const CONFIRMATION_KEY = 'eduos_registration_confirmation';

beforeEach(() => {
  vi.resetAllMocks();
  sessionStorage.clear();
  api.get.mockImplementation((url) => {
    if (url === '/auth/schools') return Promise.resolve({ data: { schools: [SCHOOL] } });
    if (url.startsWith('/registrar/settings/')) {
      return Promise.resolve({
        data: {
          registrationAvailable: true,
          registrationAcademicYear: { _id: 'year-1', name: '2026/2027' },
          settings: { mode: 'optional', amount: 0, currency: 'ETB' },
          registrationUnavailableMessage: ''
        }
      });
    }
    return Promise.reject(new Error(`Unexpected GET ${url}`));
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  sessionStorage.clear();
});

describe('Registration confirmation credentials', () => {
  it('shows issued credentials on the website and signs into the pending applicant page', async () => {
    sessionStorage.setItem(CONFIRMATION_KEY, JSON.stringify({
      success: {
        _id: 'reg-1',
        applicationNumber: 'APP-1001',
        status: 'pending'
      },
      credentials: {
        username: 'ApplicantMeron',
        password: 'issued-pass-123',
        applicationNumber: 'APP-1001'
      },
      parentCredentials: {
        username: 'ParentAbebe',
        password: 'family-pass-456'
      },
      submitEmail: { to: 'meron@example.com', sent: false, status: 'unknown' },
      parentSubmitEmail: { to: 'abebe@example.com', sent: false, status: 'unknown' },
      schoolId: SCHOOL._id
    }));
    api.post.mockResolvedValueOnce({
      data: {
        token: 'token-1',
        portal: 'applicant',
        applicant: {
          school_id: SCHOOL._id,
          registration_id: 'reg-1',
          username: 'ApplicantMeron',
          application_number: 'APP-1001',
          full_name: 'Meron Test',
          status: 'pending',
          school_logo: ''
        }
      }
    });

    render(
      <MemoryRouter initialEntries={['/register']}>
        <Routes>
          <Route path="/register" element={<Register />} />
          <Route path="/applicant" element={<div>Pending applicant page</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.getByText('ApplicantMeron')).toBeTruthy();
    expect(screen.getByText('issued-pass-123')).toBeTruthy();
    expect(screen.getByText('ParentAbebe')).toBeTruthy();
    expect(screen.getByText('family-pass-456')).toBeTruthy();
    expect(screen.getByText(/read messages from the registrar/i)).toBeTruthy();
    expect(screen.getByText(/once they message you, you can reply/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Open Applicant Portal' }));

    await waitFor(() => {
      expect(screen.getByText('Pending applicant page')).toBeTruthy();
    });
    expect(api.post).toHaveBeenCalledWith('/auth/login', {
      schoolId: SCHOOL._id,
      username: 'ApplicantMeron',
      password: 'issued-pass-123'
    });
    expect(setSession).toHaveBeenCalledWith(expect.objectContaining({
      portal: 'applicant',
      registration_id: 'reg-1',
      status: 'pending'
    }));
    expect(sessionStorage.getItem(CONFIRMATION_KEY)).toBeNull();
  });
});
