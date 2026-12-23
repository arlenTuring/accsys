/**
 * Google Workspace 的部門寫法與 ACCSYS 部門代碼不同的對應（2026-12 以全體現有員工核對）。
 * 組織單位（/CO/GO/AD）的最後一段通常就是代碼，不需列在這裡。
 */
const ALIASES = new Map([
  ['Admin', 'AD'],
  ['Admin&Finance', 'AD'],
  ['Automated Driving System', 'ADS'],
  ['CEO', 'GO'],
  ['Chairman', 'CO'],
  ['Data&Cloud', 'D&C'],
  ['Product', 'PD'],
  ['Sales&Marketing', 'S&M'],
  ['T-Program', 'GO'],
  ['Vehicle Development', 'VD'],
]);

/** 先看組織單位，對不到再看部門欄；都對不到回傳 null，由管理員選擇。 */
export function resolveDepartment<D extends { code: string; name: string }>(
  dir: { orgUnitPath: string | null; department: string | null },
  departments: readonly D[]
): D | null {
  for (const raw of [dir.orgUnitPath?.split('/').pop(), dir.department]) {
    const key = raw?.trim();
    if (!key) continue;
    const code = ALIASES.get(key) ?? key;
    const hit = departments.find((d) => d.code === code || d.name === code);
    if (hit) return hit;
  }
  return null;
}
