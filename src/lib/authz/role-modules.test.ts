import { describe, expect, it } from 'vitest';
import { DEFAULT_FEATURE_FLAGS } from '@/lib/feature-flags/definitions';
import { applyClosures, isFormClosed, isPathClosed, withoutClosedPermissions } from './role-modules';

describe('role modules', () => {
  it('leaves everything open when no role closes anything', () => {
    expect(isPathClosed([], '/surveys')).toBe(false);
    expect(isPathClosed([[]], '/surveys')).toBe(false);
    expect(applyClosures(DEFAULT_FEATURE_FLAGS, [[]])).toEqual(DEFAULT_FEATURE_FLAGS);
  });

  it('closes a feature only when every role closes it', () => {
    const one = ['company_info_hub'];
    expect(isPathClosed([one], '/announcements')).toBe(true);
    expect(isPathClosed([one, []], '/announcements')).toBe(false);
    // One role closes the page, the other the whole module: still closed for both.
    expect(isPathClosed([one, ['/surveys']], '/surveys/abc?x=1')).toBe(true);
    expect(isPathClosed([one, ['/surveys']], '/regulations')).toBe(false);
  });

  it('closes one page without touching its siblings', () => {
    expect(isPathClosed([['/assets/mine']], '/assets/mine')).toBe(true);
    expect(isPathClosed([['/assets/mine']], '/assets')).toBe(false);
    expect(isPathClosed([['/budget-codes/projects']], '/budget-codes')).toBe(true);
    expect(isPathClosed([['/budget-codes/projects']], '/budget-codes/analysis')).toBe(false);
    expect(isPathClosed([['/f/asset-transfer']], '/asset-transfers/new')).toBe(true);
  });

  it('refuses new filings but keeps existing records reachable', () => {
    for (const closed of ['/f/purchase-order', 'procurement_module']) {
      expect(isFormClosed([[closed]], 'purchase-order')).toBe(true);
      expect(isPathClosed([[closed]], '/f/purchase-order/new')).toBe(true);
      expect(isPathClosed([[closed]], '/f/purchase-order/123')).toBe(false);
      expect(isPathClosed([[closed]], '/f/purchase-order/123/edit')).toBe(false);
    }
    expect(isFormClosed([['/f/purchase-order']], 'acceptance')).toBe(false);
  });

  it('drops the capabilities of a closed module', () => {
    expect(withoutClosedPermissions(['seals.execute', 'audit.read'], ['seal_request_module'])).toEqual(['audit.read']);
  });

  it('switches off closed modules only', () => {
    const flags = applyClosures({ ...DEFAULT_FEATURE_FLAGS, ai_chat: true }, [['ai_chat']]);
    expect(flags.ai_chat).toBe(false);
    expect(flags.email_inline_approval).toBe(DEFAULT_FEATURE_FLAGS.email_inline_approval);
  });
});
