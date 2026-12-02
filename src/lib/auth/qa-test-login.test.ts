import { describe, expect, it } from 'vitest';
import {
  getEnabledQaPersonas,
  isQaTestLoginEnabled,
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
