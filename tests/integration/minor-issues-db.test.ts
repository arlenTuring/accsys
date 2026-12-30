import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ensureStageTestAccounts } from '@/lib/auth/ensure-stage-test-accounts';
import { permissionsForRoles } from '@/lib/authz/access';
import { getDb } from '@/lib/db';
import { canExecuteSealWorkbench } from '@/lib/seal-fulfillment/service';

const STAGE_EMPLOYEE_CODES = [
  '0001',
  '0002',
  '0009',
  '0017',
  '0032',
  '0046',
  '0053',
  '0060',
  '0065',
  '0075',
];

const STAGE_DEPARTMENT_CODES = ['CO', 'GO', 'AD', 'ADS', 'D&C', 'VD', 'PD', 'S&M'];

describe('Minor issues remediation & re-audit — PostgreSQL 16 integration assertions', () => {
  let priorPrimaryJobRoles: { id: string; is_primary: boolean }[] = [];

  beforeAll(async () => {
    const db = getDb();
    priorPrimaryJobRoles = await db.execute<{ id: string; is_primary: boolean }>(sql`
      select ejr.id, ejr.is_primary
      from employee_job_roles ejr
      join job_roles jr on jr.id = ejr.job_role_id
      where jr.code in ('general_manager', 'chairman', 'general_affairs')
        and ejr.department_id is null
    `);
  });

  afterAll(async () => {
    const db = getDb();
    await db.execute(sql`
      update departments
      set manager_employee_id = null
      where code in ('CO', 'GO', 'AD', 'ADS', 'D&C', 'VD', 'PD', 'S&M')
    `);
    await db.execute(sql`
      delete from employee_job_roles
      where employee_id in (
        select id from employees
        where employee_code in ('0001', '0002', '0009', '0017', '0032', '0046', '0053', '0060', '0065', '0075')
      )
    `);
    await db.execute(sql`
      delete from employee_access_roles
      where employee_id in (
        select id from employees
        where employee_code in ('0001', '0002', '0009', '0017', '0032', '0046', '0053', '0060', '0065', '0075')
      )
    `);
    await db.execute(sql`
      delete from employees
      where employee_code in ('0001', '0002', '0009', '0017', '0032', '0046', '0053', '0060', '0065', '0075')
    `);
    await db.execute(sql`
      delete from departments
      where code in ('CO', 'GO', 'AD', 'ADS', 'D&C', 'VD', 'PD', 'S&M')
        and not exists (select 1 from employees e where e.department_id = departments.id)
    `);
    for (const row of priorPrimaryJobRoles) {
      await db.execute(sql`
        update employee_job_roles
        set is_primary = ${row.is_primary}
        where id = ${row.id}
      `);
    }
  });

  it('ISS-087 Scenario 1: ensureStageTestAccounts() 賦予 0075 汪怡伶 general_affairs 簽核職務、seal_custodian 角色與 seals.execute 權限', async () => {
    expect(STAGE_EMPLOYEE_CODES).toHaveLength(10);
    expect(STAGE_DEPARTMENT_CODES).toHaveLength(8);
    await ensureStageTestAccounts();
    const db = getDb();

    const rows = await db.execute<{
      id: string;
      employee_code: string;
      name: string;
      primary_role: string;
      roles: string[];
      permissions: string[];
      job_roles: string[];
    }>(sql`
      select
        e.id,
        e.employee_code,
        e.name,
        e.role as primary_role,
        coalesce(
          array_agg(distinct ear.role_code) filter (where ear.role_code is not null),
          array[]::text[]
        ) as roles,
        coalesce(
          array_agg(distinct arp.permission) filter (where arp.permission is not null),
          array[]::text[]
        ) as permissions,
        coalesce(
          array_agg(distinct jr.code) filter (where jr.code is not null and ejr.is_primary = true),
          array[]::text[]
        ) as job_roles
      from employees e
      left join employee_access_roles ear on ear.employee_id = e.id
      left join access_roles ar on ar.code = ear.role_code and ar.active = true
      left join access_role_permissions arp on arp.role_id = ar.id
      left join employee_job_roles ejr on ejr.employee_id = e.id
      left join job_roles jr on jr.id = ejr.job_role_id and jr.active = true
      where e.employee_code = '0075'
      group by e.id, e.employee_code, e.name, e.role
    `);

    expect(rows).toHaveLength(1);
    const ellen = rows[0]!;
    expect(ellen.name).toBe('汪怡伶');
    expect(ellen.roles).toEqual(expect.arrayContaining(['finance', 'seal_custodian']));
    expect(ellen.permissions).toContain('seals.execute');
    expect(ellen.job_roles).toContain('general_affairs');

    expect(
      canExecuteSealWorkbench({
        id: ellen.id,
        name: ellen.name,
        role: ellen.primary_role,
        roles: ellen.roles,
        permissions: ellen.permissions,
      }),
    ).toBe(true);
  });

  it('ISS-087 Scenario 2: 權限最小化隔離驗證——0009 許雲茹（純財會）不誤獲 seal_custodian 或 admin；0001、0002 測試帳號固定為 admin', async () => {
    await ensureStageTestAccounts();
    const db = getDb();

    const rows = await db.execute<{
      id: string;
      employee_code: string;
      primary_role: string;
      roles: string[];
      permissions: string[];
    }>(sql`
      select
        e.id,
        e.employee_code,
        e.role as primary_role,
        coalesce(
          array_agg(distinct ear.role_code) filter (where ear.role_code is not null),
          array[]::text[]
        ) as roles,
        coalesce(
          array_agg(distinct arp.permission) filter (where arp.permission is not null),
          array[]::text[]
        ) as permissions
      from employees e
      left join employee_access_roles ear on ear.employee_id = e.id
      left join access_roles ar on ar.code = ear.role_code and ar.active = true
      left join access_role_permissions arp on arp.role_id = ar.id
      where e.employee_code in ('0001', '0002', '0009')
      group by e.id, e.employee_code, e.role
      order by e.employee_code asc
    `);

    expect(rows).toHaveLength(3);
    for (const emp of rows) {
      const isAdmin = emp.employee_code !== '0009';
      expect(emp.primary_role).toBe(isAdmin ? 'admin' : 'finance');
      expect(emp.roles.includes('admin'), `${emp.employee_code} admin 角色`).toBe(isAdmin);
      expect(emp.roles, `${emp.employee_code} 不應誤綁 seal_custodian`).not.toContain(
        'seal_custodian',
      );
      expect(
        canExecuteSealWorkbench({
          id: emp.id,
          role: emp.primary_role,
          roles: emp.roles,
          permissions: emp.permissions,
        }),
      ).toBe(isAdmin);
    }
  });

  it('ISS-089 Re-Audit: 已登入使用者呼叫 getMyNotificationsPage 傳入超界頁碼 page=9999 時安全夾擠至 <= totalPages', async () => {
    await ensureStageTestAccounts();
    const db = getDb();
    const currentEmpMod = await import('@/lib/auth/current-employee');
    const spy = vi.spyOn(currentEmpMod, 'getCurrentEmployee');

    try {
      const [emp] = await db.execute<{
        id: string;
        employee_code: string;
        name: string;
        department_id: string;
      }>(sql`select id, employee_code, name, department_id from employees where employee_code = '0017' limit 1`);
      expect(emp).toBeDefined();

      spy.mockResolvedValueOnce({
        id: emp!.id,
        employeeCode: emp!.employee_code,
        name: emp!.name,
        email: 'wayne@turing-drive.com',
        departmentId: emp!.department_id,
        departmentCode: 'ADS',
        departmentName: '自動駕駛系統部',
        title: '工程經理',
        role: 'staff',
        roles: ['staff'],
        permissions: [],
        roleClosures: [],
        isGeneralManager: false,
        isChairman: false,
        sessionId: 'test-sess-0017',
        authenticatedAt: new Date(),
      });
      const { getMyNotificationsPage } = await import('@/lib/notifications/queries');
      const clamped = await getMyNotificationsPage({ page: 9999, pageSize: 15 });
      expect(clamped.page).toBeGreaterThanOrEqual(1);
      expect(clamped.page).toBeLessThanOrEqual(clamped.totalPages);
      expect(clamped.page).toBe(clamped.totalPages);
    } finally {
      spy.mockRestore();
    }
  });

  it('ISS-087 Re-Audit Scenario 2: 模擬 0075 舊信箱殘留與 seal_custodian 被停用後，連續兩輪 ensureStageTestAccounts() 自癒且零重複列', async () => {
    await ensureStageTestAccounts();
    const db = getDb();

    await db.execute(sql`
      update employees
      set google_email = 'legacy-ellen-stale@example.com'
      where employee_code = '0075'
    `);
    await db.execute(sql`
      update access_roles
      set active = false
      where code = 'seal_custodian'
    `);

    await ensureStageTestAccounts();
    await ensureStageTestAccounts();

    const [ellen] = await db.execute<{
      google_email: string;
      role: string;
      access_enabled: boolean;
    }>(sql`
      select google_email, role, access_enabled
      from employees
      where employee_code = '0075'
      limit 1
    `);
    expect(ellen?.google_email).toBe('ellen@turing-drive.com');
    expect(ellen?.role).toBe('finance');
    expect(ellen?.access_enabled).toBe(true);

    const [sealRole] = await db.execute<{
      name: string;
      active: boolean;
      is_system: boolean;
      perms: string[];
    }>(sql`
      select
        ar.name,
        ar.active,
        ar.is_system,
        coalesce(array_agg(arp.permission order by arp.permission) filter (where arp.permission is not null), '{}') as perms
      from access_roles ar
      left join access_role_permissions arp on arp.role_id = ar.id
      where ar.code = 'seal_custodian'
      group by ar.id
    `);
    expect(sealRole?.name).toBe('用印管理員');
    expect(sealRole?.active).toBe(true);
    expect(sealRole?.is_system).toBe(true);
    expect(sealRole?.perms).toContain('seals.execute');
    expect(sealRole?.perms).not.toContain('forms.apply');
    expect(sealRole?.perms).not.toContain('accounts.manage');

    const roleBindings = await db.execute<{ role_code: string; cnt: number }>(sql`
      select ear.role_code, count(*)::int as cnt
      from employee_access_roles ear
      join employees e on e.id = ear.employee_id
      where e.employee_code = '0075'
      group by ear.role_code
      order by ear.role_code
    `);
    expect(roleBindings).toEqual([
      { role_code: 'finance', cnt: 1 },
      { role_code: 'seal_custodian', cnt: 1 },
    ]);

    const execAdmins = await db.execute<{ employee_code: string }>(sql`
      select e.employee_code
      from employee_access_roles ear
      join employees e on e.id = ear.employee_id
      where e.employee_code in ('0001', '0002') and ear.role_code = 'admin'
      order by e.employee_code
    `);
    expect(execAdmins.map((r) => r.employee_code)).toEqual(['0001', '0002']);
  });

  it('ISS-087 Re-Audit Scenario 3: 0075 汪怡伶實庫載入同時具備總務主要簽核職務、財會權限與用印工作台執行權（且無越權 admin）', async () => {
    await ensureStageTestAccounts();
    const db = getDb();
    const [row] = await db.execute<{
      id: string;
      role: string;
      is_general_manager: boolean;
      is_chairman: boolean;
      roles: string[];
      db_perms: string[];
      is_primary_ga: boolean;
    }>(sql`
      select
        e.id,
        e.role,
        e.is_general_manager,
        e.is_chairman,
        coalesce(array_agg(distinct ear.role_code) filter (where ear.role_code is not null), '{}') as roles,
        coalesce(array_agg(distinct arp.permission) filter (where arp.permission is not null and ar.active = true), '{}') as db_perms,
        exists (
          select 1
          from employee_job_roles ejr
          join job_roles jr on jr.id = ejr.job_role_id
          where ejr.employee_id = e.id
            and jr.code = 'general_affairs'
            and jr.active = true
            and ejr.department_id is null
            and ejr.is_primary = true
        ) as is_primary_ga
      from employees e
      left join employee_access_roles ear on ear.employee_id = e.id
      left join access_roles ar on ar.code = ear.role_code
      left join access_role_permissions arp on arp.role_id = ar.id
      where e.employee_code = '0075'
      group by e.id
    `);

    expect(row).toBeDefined();
    expect(row!.is_primary_ga).toBe(true);
    expect(row!.is_general_manager).toBe(false);
    expect(row!.is_chairman).toBe(false);
    expect(row!.roles).toEqual(expect.arrayContaining(['finance', 'seal_custodian']));

    const effectivePerms = await permissionsForRoles(row!.roles);
    expect(effectivePerms).toContain('seals.execute');
    expect(effectivePerms).toContain('finance.assets');
    expect(effectivePerms).toContain('forms.read_all');
    expect(effectivePerms).not.toContain('accounts.manage');
    expect(effectivePerms).not.toContain('org.access_roles');

    expect(
      canExecuteSealWorkbench({
        id: row!.id,
        role: row!.role,
        roles: row!.roles,
        permissions: effectivePerms,
      }),
    ).toBe(true);
  });
});
