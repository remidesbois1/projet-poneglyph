-- Closes public.profiles: a member could set their own role to Admin, and the
-- anonymous key could list every e-mail address with its role.
-- Independent from every other migration, safe to run again.
-- The site only reads the role of the signed-in account; the backend uses
-- service_role, and is_admin()/is_staff() are SECURITY DEFINER.
begin;

revoke all on table public.profiles from public, anon, authenticated;
grant select (id, role, username) on table public.profiles to authenticated;

drop policy if exists "Users update own profile" on public.profiles;
drop policy if exists "Public read access" on public.profiles;
drop policy if exists "Users read own profile" on public.profiles;
create policy "Users read own profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()));

commit;

-- Expected: false, false, false, true.
select
  has_any_column_privilege('anon', 'public.profiles', 'select') as anon_reads_profiles,
  has_any_column_privilege('authenticated', 'public.profiles', 'update') as member_updates_profile,
  exists (select 1 from pg_attribute where attrelid = 'public.profiles'::regclass and attname = 'email'
    and has_column_privilege('authenticated', attrelid, attnum, 'select')) as member_reads_emails,
  has_column_privilege('authenticated', 'public.profiles', 'role', 'select') as member_reads_own_role;
