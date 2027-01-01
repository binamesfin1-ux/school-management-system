// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SiteFooter from './SiteFooter';

afterEach(cleanup);

function renderFooter(props = {}) {
  return render(
    <MemoryRouter>
      <SiteFooter {...props} />
    </MemoryRouter>
  );
}

describe('SiteFooter', () => {
  it('renders a compact public footer with useful routes and support contact', () => {
    renderFooter({ variant: 'public' });

    const footer = screen.getByRole('contentinfo');
    expect(footer.textContent).toContain(`© ${new Date().getFullYear()} EduOS`);
    expect(footer.textContent).toContain('Created by Biniam Mesfin');
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('href')).toBe('/welcome');
    expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/login');
    expect(screen.getByRole('link', { name: 'Register' }).getAttribute('href')).toBe('/register');
    expect(screen.getByRole('link', { name: 'Developer' }).getAttribute('href')).toBe('/developer');
    expect(screen.getByRole('link', { name: 'Support' }).getAttribute('href')).toBe('mailto:binamesfin1@gmail.com');
  });

  it('works as the authenticated app footer and names the active workspace', () => {
    renderFooter({ variant: 'app', workspace: 'Student portal' });

    const footer = screen.getByRole('contentinfo');
    expect(footer.textContent).toContain('© ');
    expect(footer.textContent).toContain('Student portal');
    expect(screen.getByRole('navigation', { name: 'Footer' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
  });
});
