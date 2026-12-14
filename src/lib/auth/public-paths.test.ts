import { describe, expect, it } from 'vitest';
import { isPublicPath } from './public-paths';

describe('isPublicPath', () => {
  it('treats the home page as public', () => {
    expect(isPublicPath('/')).toBe(true);
  });

  it('treats the login page as public', () => {
    expect(isPublicPath('/login')).toBe(true);
  });

  it('treats the email approval confirmation page as public (protected by HMAC token)', () => {
    expect(isPublicPath('/email-approval')).toBe(true);
  });

  it('treats the auth callback as public', () => {
    expect(isPublicPath('/auth/callback')).toBe(true);
  });

  it('treats admin guide static assets as public', () => {
    expect(isPublicPath('/admin-guide/07-accounts-binding.png')).toBe(true);
  });

  it('treats PWA manifest, service worker, and home-screen icons as public', () => {
    expect(isPublicPath('/manifest.webmanifest')).toBe(true);
    expect(isPublicPath('/sw.js')).toBe(true);
    expect(isPublicPath('/pwa-icon-192.png')).toBe(true);
    expect(isPublicPath('/pwa-icon-512.png')).toBe(true);
    expect(isPublicPath('/apple-touch-icon.png')).toBe(true);
  });

  it('treats the applications hub as protected', () => {
    expect(isPublicPath('/applications')).toBe(false);
  });

  it('treats admin pages as protected', () => {
    expect(isPublicPath('/admin/master-data')).toBe(false);
  });

  it('does not treat look-alike prefixes as public', () => {
    expect(isPublicPath('/authx')).toBe(false);
    expect(isPublicPath('/auth')).toBe(false);
    expect(isPublicPath('/login-admin')).toBe(false);
    expect(isPublicPath('/loginx/secret')).toBe(false);
    expect(isPublicPath('/admin-guide')).toBe(false);
    expect(isPublicPath('/admin-guidebook/x')).toBe(false);
  });
});
