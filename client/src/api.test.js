// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import api, { apiRequestUrl, assetUrl } from './api';

describe('private API resource URLs', () => {
  it('does not duplicate the configured /api base for evidence paths', () => {
    const path = apiRequestUrl('/api/exams/proctor/evidence/session-1/phone.jpg');
    expect(path).toBe('/exams/proctor/evidence/session-1/phone.jpg');
    expect(api.getUri({ url: path })).toBe('/api/exams/proctor/evidence/session-1/phone.jpg');
  });

  it('leaves public asset paths and absolute URLs untouched', () => {
    expect(assetUrl('/uploads/absence/card.jpg')).toBe('/uploads/absence/card.jpg');
    expect(apiRequestUrl('http://cdn.example.test/evidence.jpg')).toBe('http://cdn.example.test/evidence.jpg');
  });
});
