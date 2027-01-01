// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import ModelSelector from './ModelSelector';
import api from '../api';

vi.mock('../api', () => ({ default: { post: vi.fn() } }));

beforeEach(() => {
  vi.clearAllMocks();
  api.post.mockImplementation((url, body) => {
    if (body && body.action === 'models') {
      return Promise.resolve({
        data: {
          models: ['gemini-3.8-flash', 'gemini-flash-lite-latest', 'gemini-pro-latest'],
          defaultModel: 'gemini-3.8-flash',
          online: true,
          hasModel: true,
          provider: 'google'
        }
      });
    }
    if (body && body.action === 'load_memory') return Promise.resolve({ data: { memory: {} } });
    return Promise.resolve({ data: {} });
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ModelSelector', () => {
  it('renders the models of the active provider, not just the Ollama fallback', async () => {
    render(<ModelSelector />);

    expect(await screen.findByRole('option', { name: 'Gemini 3.8 Flash' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Gemini Flash Lite (latest)' })).toBeTruthy();
    expect(screen.getByRole('option', { name: 'Gemini Pro (latest)' })).toBeTruthy();

    const select = screen.getByRole('combobox');
    expect(select.value).toBe('gemini-3.8-flash');
    expect(select.options.length).toBe(3);
  });
});
