-- ISS-039 added a 總務 step to the 資產異動申請單 flow (job_role = general_affairs).
-- The flow is validated against job_roles on publish, so the role must exist even
-- before anyone is bound to it; the step itself skips while nobody holds it.
insert into job_roles (code, name, description, is_system) values
  ('general_affairs', '總務', '資產異動等流程的總務關卡，請於組織設定綁定負責人員', false)
on conflict (code) do nothing;
