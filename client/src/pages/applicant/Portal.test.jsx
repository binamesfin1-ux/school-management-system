// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ApplicantPortal from './Portal';
import api from '../../api';

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
  assetUrl: (path) => path || ''
}));

vi.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    session: { portal: 'applicant', school_logo: '' },
    logout: vi.fn()
  })
}));

function application(overrides = {}) {
  return {
    id: 'reg-1',
    applicationNumber: 'APP-1001',
    username: 'ApplicantMeron',
    status: 'pending',
    academicYear: '2026/2027',
    grade: 9,
    section: 'A',
    stream: '',
    submittedAt: '2026-12-26T08:00:00.000Z',
    createdAt: '2026-12-26T07:00:00.000Z',
    student: { fullName: 'Meron Test', email: 'meron@example.com', phone: '', age: 15, photoPath: '' },
    parent: { fullName: 'Abebe Test', email: 'abebe@example.com', phone: '' },
    payment: { required: false, paid: false, verified: false, hasReceipt: false },
    reportCard: {
      id: 'doc-1',
      originalFilename: 'previous-report.pdf',
      fileType: 'application/pdf',
      fileSize: 2048,
      uploadedAt: '2026-12-26T08:00:00.000Z',
      reviewStatus: 'pending'
    },
    message: '',
    messages: [],
    canMessageRegistrar: false,
    outstandingRequirements: [],
    rejectionReason: '',
    email: null,
    studentId: '',
    ...overrides
  };
}

const registrarMessages = [
  {
    id: 'm1', kind: 'message', body: 'Your application is in the admissions queue.',
    items: [], senderName: 'Test Registrar', senderRole: 'registrar', createdAt: '2026-12-26T09:00:00.000Z'
  },
  {
    id: 'm2', kind: 'request_info', body: 'Please confirm the guardian phone number.',
    items: ['Confirm guardian phone'], senderName: 'Test Registrar', senderRole: 'registrar',
    createdAt: '2026-12-26T10:00:00.000Z'
  }
];

beforeEach(() => {
  vi.resetAllMocks();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Applicant pending portal', () => {
  it('stays pending, shows registrar messages, and lets the applicant reply once the registrar starts', async () => {
    const pending = application({
      messages: registrarMessages,
      canMessageRegistrar: true
    });
    const replyBody = 'Thank you. The guardian phone number is 0912345678.';
    const withReply = application({
      messages: [
        ...registrarMessages,
        {
          id: 'm3', kind: 'message', body: replyBody, items: [],
          senderName: 'Meron Test', senderRole: 'applicant', createdAt: '2026-12-26T10:05:00.000Z'
        }
      ],
      canMessageRegistrar: true
    });
    api.get.mockResolvedValue({ data: { application: pending } });
    api.post.mockResolvedValueOnce({ data: { application: withReply } });

    render(
      <MemoryRouter initialEntries={['/applicant']}>
        <ApplicantPortal />
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Messages with the registrar' })).toBeTruthy();
    expect(screen.getByText('Submitted — waiting for review')).toBeTruthy();
    expect(screen.getByText('Your application is in the admissions queue.')).toBeTruthy();
    expect(screen.getByText('Please confirm the guardian phone number.')).toBeTruthy();
    expect(screen.getByText('Confirm guardian phone')).toBeTruthy();
    expect(screen.getByText(/cannot message the registrar first/i)).toBeTruthy();

    const replyBox = screen.getByLabelText('Reply to the admissions office');
    expect(replyBox).toBeTruthy();
    expect(api.post).not.toHaveBeenCalled();
    fireEvent.change(replyBox, { target: { value: replyBody } });
    fireEvent.click(screen.getByRole('button', { name: 'Send reply' }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/applicant/application/messages', { message: replyBody });
    });
    expect(await screen.findByText(replyBody)).toBeTruthy();
    expect(screen.getByText('Your reply')).toBeTruthy();
    expect(screen.getByText('Reply sent to the admissions office.')).toBeTruthy();
    expect(screen.getByText('Submitted — waiting for review')).toBeTruthy();
  });

  it('does not offer a composer before the registrar starts the conversation', async () => {
    const empty = application();
    api.get.mockResolvedValue({ data: { application: empty } });

    render(
      <MemoryRouter initialEntries={['/applicant']}>
        <ApplicantPortal />
      </MemoryRouter>
    );

    expect(await screen.findByText(/No messages from the registrar yet/i)).toBeTruthy();
    expect(screen.queryByLabelText('Reply to the admissions office')).toBeNull();
    expect(screen.queryByRole('button', { name: /send reply/i })).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });

  it('refreshes messages and unlocks the composer after the registrar writes first', async () => {
    const empty = application();
    const updated = application({
      messages: [{
        id: 'm1', kind: 'message', body: 'Admissions has started reviewing your file.',
        items: [], senderName: 'Registrar Office', senderRole: 'registrar',
        createdAt: '2026-12-26T11:00:00.000Z'
      }],
      canMessageRegistrar: true
    });
    api.get
      .mockResolvedValueOnce({ data: { application: empty } })
      .mockResolvedValue({ data: { application: updated } });

    render(
      <MemoryRouter initialEntries={['/applicant']}>
        <ApplicantPortal />
      </MemoryRouter>
    );

    expect(await screen.findByText(/No messages from the registrar yet/i)).toBeTruthy();
    expect(screen.queryByLabelText('Reply to the admissions office')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Check for updates' }));

    await waitFor(() => {
      expect(screen.getByText('Admissions has started reviewing your file.')).toBeTruthy();
    });
    expect(screen.getByLabelText('Reply to the admissions office')).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith('/applicant/application');
    expect(api.post).not.toHaveBeenCalled();
  });
});
