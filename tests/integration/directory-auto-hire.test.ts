import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DirectoryUser } from '@/lib/directory/users';

type Sql = Awaited<ReturnType<typeof loadSql>>;
const loadSql = async () => (await import('@/lib/db')).getSql();

describe('人員同步：自動建立員工與立即同步', () => {
  let sql: Sql;
  let actor: { id: string; role: string; authenticatedAt: Date };
  let storage: string;
  const previousStorage = process.env.STORAGE_LOCAL_PATH;
  const tag = String(Date.now());
  const issuer = `https://auto-hire-${tag}.invalid`;
  const dept = `AH${tag.slice(-6)}`;
  const sub = (n: number) => `${tag}${n}`;
  const email = (n: number) => `ah${n}-${tag}@example.test`;
  const code = (n: number) => `AH${tag.slice(-6)}-${n}`;

  const user = (n: number, over: Partial<DirectoryUser> = {}, profile: Partial<DirectoryUser['profile']> = {}): DirectoryUser => ({
    id: sub(n),
    primaryEmail: email(n),
    fullName: `新人${n}`,
    suspended: false,
    archived: false,
    orgUnitPath: `/CO/GO/${dept}`,
    customerId: null,
    profile: { phone: null, title: '專員', department: null, employeeCode: code(n), managerEmail: null, ...profile },
    ...over,
  });
  const sync = async (users: DirectoryUser[], apply: boolean) => {
    const { runDirectorySync } = await import('@/lib/directory/service');
    const r = await runDirectorySync(users, { issuer, apply, limits: { minActiveRatio: 0 } });
    if (!r.ok) throw new Error(r.error);
    return r.hires.map((h) => h.employeeCode);
  };
  const employee = async (n: number) => (await sql`select e.*, d.code as dept from employees e join departments d on d.id = e.department_id where google_email = ${email(n)}`)[0];

  beforeAll(async () => {
    sql = await loadSql();
    const [d] = await sql`insert into departments (code, name) values (${dept}, ${`自動建立測試部${dept}`}) returning id`;
    const [a] = await sql`insert into employees (employee_code, name, department_id, role) values (${code(0)}, '管理員', ${d.id}, 'admin') returning id`;
    actor = { id: a.id, role: 'admin', authenticatedAt: new Date(0) };
    storage = await mkdtemp(path.join(tmpdir(), 'accsys-sync-'));
    process.env.STORAGE_LOCAL_PATH = storage;
  });

  afterAll(async () => {
    process.env.STORAGE_LOCAL_PATH = previousStorage;
    await rm(storage, { recursive: true });
  });

  it('編號與部門齊全才建立；試跑不寫入，重跑不重複', async () => {
    const listing = [
      user(1),
      user(2, { orgUnitPath: '/' }, { department: dept }),
      user(3, {}, { employeeCode: null }),
      user(4, { orgUnitPath: '/' }, { department: '不明部門' }),
      user(5, { suspended: true }),
      user(6, {}, { employeeCode: code(1) }),
      user(7, {}, { employeeCode: code(0) }),
    ];
    expect(await sync(listing, false)).toEqual([code(1), code(2)]);
    expect(await employee(1)).toBeUndefined();
    expect(await sync(listing, true)).toEqual([code(1), code(2)]);
    expect(await employee(1)).toMatchObject({ name: '新人1', dept, role: 'staff', title: '專員', access_enabled: true });
    expect(await employee(2)).toMatchObject({ dept });
    for (const n of [3, 4, 5, 6, 7]) expect(await employee(n)).toBeUndefined();
    const [audit] = await sql`select actor_employee_id, details from audit_events where action = 'employee.created' and entity_id = ${(await employee(1)).id}`;
    expect(audit).toMatchObject({ actor_employee_id: null, details: { source: 'directory_auto', role: 'staff' } });
    expect(await sync(listing, true)).toEqual([]);
  });

  it('曾被撤銷綁定或登入申請被拒的帳號不自動建立', async () => {
    await sql`insert into employee_identities (employee_id, provider, issuer, subject, email, revoked_at)
      values (${actor.id}, 'google', ${issuer}, ${sub(8)}, ${email(8)}, now())`;
    await sql`insert into identity_link_requests (provider, issuer, subject, email, status, decided_at)
      values ('google', ${issuer}, ${sub(9)}, ${email(9)}, 'rejected', now())`;
    expect(await sync([user(8), user(9)], true)).toEqual([]);
  });

  it('先前卡在待核准的人，建立後再登入就直接進入，申請同時結案', async () => {
    const { completeLogin } = await import('@/lib/auth/identity');
    const signIn = () => completeLogin(identity, { ttlMs: 60_000 });
    const identity = { issuer, subject: sub(10), email: email(10), name: '新人10' };
    expect(await signIn()).toMatchObject({ kind: 'pending_approval' });
    expect(await sync([user(10)], true)).toEqual([code(10)]);
    expect(await signIn()).toMatchObject({ kind: 'signed_in', employeeId: (await employee(10)).id });
    const [request] = await sql`select status, approved_employee_id from identity_link_requests where subject = ${sub(10)}`;
    expect(request).toEqual({ status: 'approved', approved_employee_id: (await employee(10)).id });
  });

  it('立即同步：非管理員不可用；等主機完成後回報結果；主機沒接手時說明並清掉要求', async () => {
    const { requestDirectorySync } = await import('@/lib/directory/request');
    const file = path.join(storage, '.directory-sync-request');
    expect(await requestDirectorySync({ ...actor, role: 'staff' })).toMatchObject({ ok: false, code: 'forbidden' });
    expect(existsSync(file)).toBe(false);

    const waiting = requestDirectorySync(actor, { waitMs: 10_000, pollMs: 50 });
    await expect.poll(() => existsSync(file)).toBe(true);
    await rm(file);
    await sql`insert into directory_sync_runs (source, started_at, finished_at, status, summary)
      values ('directory', now(), clock_timestamp(), 'succeeded', '{"created": 2}'::jsonb)`;
    expect(await waiting).toEqual({ ok: true, created: 2 });

    expect(await requestDirectorySync(actor, { waitMs: 200, pollMs: 50 })).toMatchObject({ ok: false, code: 'unavailable' });
    expect(existsSync(file)).toBe(false);
  });
});
