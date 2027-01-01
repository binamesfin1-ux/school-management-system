// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import BnexusChat, { Block } from './BnexusChat';
import api from '../api';

vi.mock('../api', () => ({
  default: {
    post: vi.fn(),
    get: vi.fn(),
    defaults: {}
  }
}));

beforeEach(() => {
  vi.clearAllMocks();
  api.post.mockResolvedValue({ data: {} });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('BnexusChat block rendering', () => {
  it('renders breakdown objects in saved history as text instead of crashing', () => {
    localStorage.setItem('bnexus_history_test_school_admin_1', JSON.stringify({
      current: 'bad-history',
      conversations: [{
        id: 'bad-history',
        title: 'School performance',
        messages: [
          { role: 'user', content: 'Show school performance' },
          {
            role: 'assistant',
            content: 'Here is the summary.',
            meta: {
              blocks: [
                {
                  type: 'stats',
                  items: [{ label: 'Failed', value: { count: 4, male: 3, female: 1 } }]
                },
                {
                  type: 'table',
                  title: { count: 1, male: 1, female: 0 },
                  columns: ['Breakdown'],
                  rows: [[{ count: 2, male: 1, female: 1 }]]
                },
                {
                  type: 'insight',
                  lines: [{ count: 3, male: 1, female: 2 }]
                },
                {
                  type: 'report',
                  title: 'Report',
                  generatedAt: new Date('2026-01-01T00:00:00Z'),
                  sections: [{
                    title: 'Details',
                    summary: { count: 5, male: 2, female: 3 },
                    blocks: [{
                      type: 'action',
                      title: 'Open',
                      body: 'Ready',
                      actions: [{ kind: 'link', label: { count: 6, male: 3, female: 3 }, href: '/admin/analytics-report' }]
                    }]
                  }]
                }
              ]
            }
          }
        ]
      }]
    }));

    const { container } = render(<BnexusChat keyPrefix="test_school_admin_1" />);

    const text = container.textContent;
    expect(text).toContain('4 (male 3, female 1)');
    expect(text).toContain('2 (male 1, female 1)');
    expect(text).toContain('3 (male 1, female 2)');
    expect(text).toContain('5 (male 2, female 3)');
    expect(text).toContain('6 (male 3, female 3)');
    expect(text).not.toContain('[object Object]');
  });

  it('jumps to the latest message when a history conversation is opened', () => {
    localStorage.setItem('bnexus_history_test_scroll_admin_1', JSON.stringify({
      current: 'new-thread',
      conversations: [
        {
          id: 'new-thread',
          title: 'Newer thread',
          messages: [{ role: 'user', content: 'New question' }]
        },
        {
          id: 'old-thread',
          title: 'Older thread',
          messages: [
            { role: 'user', content: 'Old question' },
            { role: 'assistant', content: 'Old answer' }
          ]
        }
      ]
    }));

    const { container } = render(<BnexusChat keyPrefix="test_scroll_admin_1" />);
    const chat = container.querySelector('.bnexus-chat');
    const scrollTo = vi.fn();
    chat.scrollTo = scrollTo;
    Object.defineProperty(chat, 'scrollHeight', { configurable: true, value: 1200 });

    fireEvent.click(screen.getByText('Older thread'));

    expect(screen.getByText('Old answer')).toBeTruthy();
    expect(scrollTo).toHaveBeenCalledWith({ top: 1200, behavior: 'auto' });
  });

  it('keeps built-in command chips docked outside the message list after chat starts', async () => {
    api.post.mockImplementation((url, body) => {
      if (body && body.action === 'quick_actions') {
        return Promise.resolve({
          data: {
            actions: [
              { tool: 'leave_requests', label: 'Leave requests', prompt: 'Show my leave requests and what still needs approval.' }
            ]
          }
        });
      }
      return Promise.resolve({ data: {} });
    });
    localStorage.setItem('bnexus_history_test_chips_admin_1', JSON.stringify({
      current: 'active-chat',
      conversations: [{
        id: 'active-chat',
        title: 'Active chat',
        messages: [{ role: 'user', content: 'Hello there' }]
      }]
    }));

    const { container } = render(<BnexusChat keyPrefix="test_chips_admin_1" />);
    const chip = await screen.findByText('Leave requests');
    const main = container.querySelector('.bnexus-main');
    const chat = container.querySelector('.bnexus-chat');
    const rail = container.querySelector('.bnexus-suggestions');

    expect(container.querySelector('.bnexus-empty')).toBeNull();
    expect(chat.contains(chip)).toBe(false);
    expect(rail.parentElement).toBe(main);
    expect(chat.contains(rail)).toBe(false);

    fireEvent.click(chip);
    expect(container.querySelector('.bnexus-input input').value).toBe('Show my leave requests and what still needs approval.');
  });

  it('safely renders arbitrary object values in every block slot', () => {
    const { container } = render(
      <Block
        block={{
          type: 'table',
          title: { label: 'Title' },
          columns: [{ label: 'Column' }],
          rows: [[{ count: 1, male: 0, female: 1 }, null, 42]]
        }}
      />
    );

    expect(container.textContent).toContain('label: Title');
    expect(container.textContent).toContain('1 (male 0, female 1)');
    expect(container.textContent).toContain('42');
    expect(container.textContent).not.toContain('[object Object]');
  });
});
