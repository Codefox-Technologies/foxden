-- 0032_principal_kind: a staff row is a person or an agent (docs/access-model.md section 5b).
--
-- An agent is a non-human principal Codefox Admin provisions through the signed member invitation
-- (`POST /api/admin/members`, kind "agent"). It never signs in, never holds the admin role and is
-- never counted as an administrator. Additive: every existing row is a person, and nothing that
-- reads `users` without knowing about `kind` changes meaning.
alter table users add column if not exists kind text not null default 'person';

alter table users drop constraint if exists users_kind_check;
alter table users add constraint users_kind_check check (kind in ('person', 'agent'));

-- Belt and braces under the application rule: the database refuses an administrator agent too.
alter table users drop constraint if exists users_agent_member_check;
alter table users add constraint users_agent_member_check check (kind <> 'agent' or role = 'member');
