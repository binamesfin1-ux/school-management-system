// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import FamilyChat from './FamilyChat';
import api from '../../api';

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  WS_URL: 'ws://localhost/ws',
  assetUrl: (value) => value
}));

vi.mock('../../components/VoiceMessage', () => ({
  VoiceRecorder: () => <button type="button">Voice note</button>,
  VoicePlayer: () => <span>Voice message</span>
}));

const thread = {
  threadId: 'thread-1',
  kind: 'staff',
  studentId: 'STU1001',
  fullName: 'Sara Kebede',
  grade: 11,
  section: 'A',
  staffId: 'staff-1',
  staffName: 'Test Teacher',
  staffRole: 'homeroom_teacher',
  staffRoleLabel: 'Homeroom teacher',
  unread: 2,
  last: { content: 'Good afternoon', createdAt: '2026-11-08T10:00:00.000Z' }
};

const legacyThread = {
  studentId: 'STU1002',
  fullName: 'Legacy Family',
  grade: 10,
  section: 'B',
  unread: 0,
  last: { content: 'Older conversation', createdAt: '2026-10-01T09:00:00.000Z' }
};

function mockNetwork() {
  api.get.mockImplementation((url) => {
    if (url === '/family/staff/threads') return Promise.resolve({ data: { threads: [thread, legacyThread] } });
    if (url === '/family/staff/messages/STU1002') {
      return Promise.resolve({
        data: {
          messages: [{
            _id: 'msg-legacy', senderType: 'admin', senderName: 'Test Teacher',
            content: 'Older conversation', createdAt: '2026-10-01T09:00:00.000Z'
          }]
        }
      });
    }
    if (url === '/family/staff/messages/thread-1') {
      return Promise.resolve({
        data: {
          thread,
          messages: [{
            _id: 'msg-1', senderType: 'parent', senderName: 'Guardian',
            content: 'Good afternoon', createdAt: '2026-11-08T10:00:00.000Z'
          }]
        }
      });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
  api.post.mockResolvedValue({
    data: {
      message: {
        _id: 'msg-new', senderType: 'admin', senderName: 'Test Teacher',
        content: 'Hello family', createdAt: '2026-11-08T11:00:00.000Z'
      }
    }
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  mockNetwork();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderPage(entry = '/admin/family-portal/chat') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <FamilyChat />
    </MemoryRouter>
  );
}

describe('Family chat workspace', () => {
  it('renders the threads selected for this staff member and can collapse the list', async () => {
    renderPage();

    expect(await screen.findByRole('heading', { name: 'Family conversations' })).toBeTruthy();
    expect(await screen.findByText('Sara Kebede')).toBeTruthy();
    expect(screen.getAllByText('Good afternoon').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Collapse family threads' }));
    expect(screen.getByRole('button', { name: 'Show family threads' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Show family threads' }));
    expect(screen.getByRole('button', { name: 'Collapse family threads' })).toBeTruthy();
  });

  it('filters the thread list by family name', async () => {
    renderPage();

    await screen.findByText('Sara Kebede');
    fireEvent.change(screen.getByLabelText('Filter family threads'), { target: { value: 'nobody' } });
    expect(await screen.findByText('No matching threads')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Filter family threads'), { target: { value: 'Sara' } });
    expect(await screen.findByText('Sara Kebede')).toBeTruthy();
  });

  it('opens a selected thread and replies to the family', async () => {
    renderPage();

    await screen.findByText('Sara Kebede');
    fireEvent.click(screen.getByText('Sara Kebede').closest('button'));

    expect(await screen.findByRole('heading', { name: 'Sara Kebede' })).toBeTruthy();
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/family/staff/messages/thread-1');
    });

    fireEvent.change(screen.getByLabelText('Reply to family'), { target: { value: 'Hello family' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/family/staff/messages/thread-1', {
        content: 'Hello family'
      });
    });
    expect(await screen.findByText('Hello family')).toBeTruthy();
  });

  it('opens the conversation named in a portal deep link', async () => {
    renderPage('/admin/family-portal/chat?thread=thread-1');

    expect(await screen.findByRole('heading', { name: 'Sara Kebede' })).toBeTruthy();
    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/family/staff/messages/thread-1');
    });
  });

  it('opens a legacy family deep link by student id', async () => {
    renderPage('/admin/family-portal/chat?thread=STU1002');

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/family/staff/messages/STU1002');
    });
  });

  it('keeps the legacy student-keyed inbox usable', async () => {
    renderPage();

    fireEvent.click((await screen.findByText('Legacy Family')).closest('button'));

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith('/family/staff/messages/STU1002');
    });

    fireEvent.change(screen.getByLabelText('Reply to family'), { target: { value: 'Still here' } });
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitFor(() => {
      expect(api.post).toHaveBeenCalledWith('/family/staff/messages/STU1002', {
        content: 'Still here'
      });
    });
  });
});
