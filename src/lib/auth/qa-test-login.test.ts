import { describe, expect, it } from 'vitest';
import {
  getEnabledQaPersonas,
  isQaTestLoginEnabled,
  isQaTestLoginIpAllowed,
  resolveQaRateLimitAccountKey,
  verifyQaTestCredentials,
} from './qa-test-login';

const VALID_ENV = {
  QA_TEST_LOGIN_ENABLED: 'true',
  QA_GM_PASSWORD: 'TestGmPassword#2026',
  QA_CHAIRMAN_PASSWORD: 'TestChairPassword#2026',
};

describe('qa-test-login', () => {
  it('stays disabled unless QA_TEST_LOGIN_ENABLED=true and a >=10-char password is set', () => {
    expect(isQaTestLoginEnabled({})).toBe(false);
    expect(
      isQaTestLoginEnabled({
        QA_TEST_LOGIN_ENABLED: 'false',
        QA_GM_PASSWORD: 'TestGmPassword#2026',
      }),
    ).toBe(false);
    expect(
      isQaTestLoginEnabled({
        QA_TEST_LOGIN_ENABLED: 'true',
        QA_GM_PASSWORD: 'short',
      }),
    ).toBe(false);
    expect(isQaTestLoginEnabled(VALID_ENV)).toBe(true);
  });

  it('SEC-07: hard-disables QA login in NODE_ENV=production unless explicit break-glass token and IP allowlist are both set', () => {
    expect(
      isQaTestLoginEnabled({
        ...VALID_ENV,
        NODE_ENV: 'production',
      }),
    ).toBe(false);

    expect(
      isQaTestLoginEnabled({
        ...VALID_ENV,
        NODE_ENV: 'production',
        QA_TEST_LOGIN_ALLOW_IN_PRODUCTION: 'I_ACCEPT_PROD_QA_RISK',
      }),
    ).toBe(false);

    const futureExpiry = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    const pastExpiry = new Date(Date.now() - 60_000).toISOString();

    const breakGlassEnv = {
      ...VALID_ENV,
      NODE_ENV: 'production',
      QA_TEST_LOGIN_ALLOW_IN_PRODUCTION: 'I_ACCEPT_PROD_QA_RISK',
      QA_TEST_LOGIN_ALLOWED_IPS: '203.0.113.10, 198.51.100.0/24',
      QA_TEST_LOGIN_EXPIRES_AT: futureExpiry,
    };
    expect(isQaTestLoginEnabled(breakGlassEnv)).toBe(true);
    expect(isQaTestLoginIpAllowed('203.0.113.10', breakGlassEnv)).toBe(true);
    expect(isQaTestLoginIpAllowed('198.51.100.42', breakGlassEnv)).toBe(true);
    expect(isQaTestLoginIpAllowed('203.0.113.99', breakGlassEnv)).toBe(false);
    expect(isQaTestLoginIpAllowed('unknown', breakGlassEnv)).toBe(false);

    // R-02: Wildcard `*` is strictly rejected in production
    const wildcardUatEnv = {
      ...VALID_ENV,
      NODE_ENV: 'production',
      QA_TEST_LOGIN_ALLOW_IN_PRODUCTION: 'I_ACCEPT_PROD_QA_RISK',
      QA_TEST_LOGIN_ALLOWED_IPS: '*',
      QA_TEST_LOGIN_EXPIRES_AT: futureExpiry,
    };
    expect(isQaTestLoginEnabled(wildcardUatEnv)).toBe(false);
    expect(isQaTestLoginIpAllowed('203.0.113.99', wildcardUatEnv)).toBe(false);

    // R-02: Expired QA_TEST_LOGIN_EXPIRES_AT automatically disables QA login (returns 404)
    expect(
      isQaTestLoginEnabled({
        ...breakGlassEnv,
        QA_TEST_LOGIN_EXPIRES_AT: pastExpiry,
      }),
    ).toBe(false);
  });

  it('SEC-07: collapses all aliases of a QA persona into one canonical rate-limit bucket', () => {
    expect(resolveQaRateLimitAccountKey('gm-test')).toBe('persona:gm');
    expect(resolveQaRateLimitAccountKey('0002')).toBe('persona:gm');
    expect(resolveQaRateLimitAccountKey('david_shen@turing-drive.com')).toBe('persona:gm');
    expect(resolveQaRateLimitAccountKey('chairman-test')).toBe('persona:chairman');
    expect(resolveQaRateLimitAccountKey('0001')).toBe('persona:chairman');
  });

  it('returns only personas whose passwords are configured', () => {
    expect(
      getEnabledQaPersonas({
        QA_TEST_LOGIN_ENABLED: 'true',
        QA_GM_PASSWORD: 'TestGmPassword#2026',
      }).map((p) => p.id),
    ).toEqual(['gm']);

    expect(getEnabledQaPersonas(VALID_ENV).map((p) => p.id)).toEqual(['gm', 'chairman']);
  });

  it('verifies GM and Chairman credentials and rejects cross-role or wrong passwords', () => {
    expect(verifyQaTestCredentials('gm-test', 'TestGmPassword#2026', VALID_ENV)?.id).toBe('gm');
    expect(verifyQaTestCredentials('0002', 'TestGmPassword#2026', VALID_ENV)?.employeeCode).toBe(
      '0002',
    );
    expect(
      verifyQaTestCredentials('chairman-test', 'TestChairPassword#2026', VALID_ENV)?.id,
    ).toBe('chairman');
    expect(
      verifyQaTestCredentials('0001', 'TestChairPassword#2026', VALID_ENV)?.employeeCode,
    ).toBe('0001');

    // Cross-role password must fail
    expect(verifyQaTestCredentials('gm-test', 'TestChairPassword#2026', VALID_ENV)).toBeNull();
    expect(verifyQaTestCredentials('chairman-test', 'TestGmPassword#2026', VALID_ENV)).toBeNull();

    // Unknown user or disabled flag must fail
    expect(verifyQaTestCredentials('admin', 'TestGmPassword#2026', VALID_ENV)).toBeNull();
    expect(
      verifyQaTestCredentials('gm-test', 'TestGmPassword#2026', {
        ...VALID_ENV,
        QA_TEST_LOGIN_ENABLED: 'false',
      }),
    ).toBeNull();
  });
});
