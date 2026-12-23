import { describe, expect, it } from 'vitest';
import { resolveDepartment } from './department';

const departments = [
  { code: 'AD', name: '管理部' },
  { code: 'GO', name: '總經理室' },
  { code: 'D&C', name: '資料與雲端平台部' },
  { code: 'S&M', name: '營業行銷部' },
];
const code = (orgUnitPath: string | null, department: string | null) => resolveDepartment({ orgUnitPath, department }, departments)?.code ?? null;

describe('resolveDepartment', () => {
  it('組織單位最後一段是部門代碼，優先於部門欄', () => {
    expect(code('/CO/GO/D&C', 'OP')).toBe('D&C');
    expect(code('/CO/GO/S&M', 'Admin')).toBe('S&M');
    expect(code('/CO/GO/T-Program', null)).toBe('GO');
  });
  it('未分組織單位時看部門欄', () => {
    expect(code('/', 'Admin')).toBe('AD');
    expect(code('/', 'Admin&Finance')).toBe('AD');
    expect(code(null, 'S&M')).toBe('S&M');
    expect(code('/', '管理部')).toBe('AD');
  });
  it('認不得的寫法不猜，也不退回上層部門', () => {
    expect(code('/CO/GO/NewTeam', null)).toBeNull();
    expect(code('/', 'OP')).toBeNull();
    expect(code('/', null)).toBeNull();
  });
});
