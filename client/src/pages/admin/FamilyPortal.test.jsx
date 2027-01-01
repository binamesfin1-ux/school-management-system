// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import FamilyPortal from './FamilyPortal';
import api from '../../api';

vi.mock('../../api', () => ({
  default: { get: vi.fn(), post: vi.fn() },
  WS_URL: 'ws://localhost/ws'
}));

const thread = {
  threadId: 'thread-1',
  studentId: 'STU1001',
  fullName: 'Sara Kebede',
  grade: 11,
  section: 'A',
  unread: 2,
  last: { content: 'Good afternoon', createdAt: '2026-11-08T10:00:00.000Z' }
};

const legacyThread = {
  studentId: 'STU1002',
  fullName: 'Legacy Family',
  grade: 10,
  unread: 0,
  last: { content: 'Older conversation', createdAt: '2026-10-01T09:00:00.000Z' }
};

function mockNetwork() {
  api.get.mockImplementation((url) => {
    if (url === '/family/staff/threads') {
      return Promise.resolve({ data: { threads: [thread, legacyThread] } });
    }
    if (url === '/family/staff/attention-reports') {
      return Promise.resolve({
        data: {
          reports: [{
            _id: 'report-1', studentId: 'STU1001', studentName: 'Sara Kebede',
            type: 'grade_decline', severity: 'high', status: 'open',
            title: 'Grade decline', body: 'Marks fell in Mathematics.',
            grade: 11, section: 'A', createdAt: '2026-11-07T09:00:00.000Z'
          }]
        }
      });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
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

describe('Family portal overview', () => {
  it('links each family to the chat sub page with its conversation key', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/family-portal']}>
        <FamilyPortal />
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Family portal' })).toBeTruthy();

    const sara = await screen.findByRole('link', { name: /Sara Kebede/ });
    expect(sara.getAttribute('href')).toBe('/admin/family-portal/chat?thread=thread-1');

    const legacy = screen.getByRole('link', { name: /Legacy Family/ });
    expect(legacy.getAttribute('href')).toBe('/admin/family-portal/chat?thread=STU1002');

    const open = screen.getByRole('link', { name: /Open conversations/ });
    expect(open.getAttribute('href')).toBe('/admin/family-portal/chat');
  });

  it('sends an attention report to the same family conversation', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/family-portal']}>
        <FamilyPortal />
      </MemoryRouter>
    );

    const message = await screen.findByRole('link', { name: 'Message family' });
    expect(message.getAttribute('href')).toBe('/admin/family-portal/chat?thread=STU1001');
  });

  it('does not render the conversation or composer on the portal page', async () => {
    render(
      <MemoryRouter initialEntries={['/admin/family-portal']}>
        <FamilyPortal />
      </MemoryRouter>
    );

    await screen.findByRole('heading', { name: 'Family portal' });
    expect(screen.queryByLabelText('Reply to family')).toBeNull();
    expect(screen.queryByText('No conversation selected')).toBeNull();
    expect(screen.queryByText('Conversation')).toBeNull();
  });
});
