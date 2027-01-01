// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import api from '../api';
import EvidenceThumb from './EvidenceThumb';

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, default: { get: vi.fn() } };
});

describe('EvidenceThumb', () => {
  let objectUrl;

  beforeEach(() => {
    vi.clearAllMocks();
    objectUrl = 'blob:evidence-1';
    URL.createObjectURL = vi.fn(() => objectUrl);
    URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => cleanup());

  it('fetches the private evidence path without duplicating /api and renders the blob', async () => {
    api.get.mockResolvedValue({ data: new Blob(['jpeg'], { type: 'image/jpeg' }) });
    const { unmount } = render(
      <EvidenceThumb url="/api/exams/proctor/evidence/session-1/phone.jpg" />
    );

    await waitFor(() => {
      expect(api.get).toHaveBeenCalledWith(
        '/exams/proctor/evidence/session-1/phone.jpg',
        { responseType: 'blob' }
      );
    });

    const thumb = await screen.findByRole('img', { name: 'Camera evidence' });
    expect(thumb.getAttribute('src')).toBe(objectUrl);

    fireEvent.click(screen.getByTitle('Open camera evidence'));
    expect(screen.getByRole('dialog', { name: 'Camera evidence' })).toBeTruthy();

    unmount();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith(objectUrl);
  });

  it('shows an unavailable state when the request fails', async () => {
    api.get.mockRejectedValue(new Error('404'));
    render(<EvidenceThumb url="/api/exams/proctor/evidence/session-1/missing.jpg" />);
    expect(await screen.findByText('Evidence unavailable')).toBeTruthy();
  });
});
