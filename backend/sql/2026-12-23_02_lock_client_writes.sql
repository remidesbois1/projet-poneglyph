-- Closes the Supabase API to the client roles (anon, authenticated): no write at
-- all, and reads limited to the enabled catalogue and the caller's own profile.
-- Everything else goes through the backend (service_role).
-- Contains the whole of 2026-07-31_protect_page_media.sql, never applied to
-- production. Requires the backend that reads pages and bulles with service_role.
begin;

-- Even server-side keyword searches only return validated bubbles (from 2026-07-31).
create or replace function public.search_bulles(
  search_term text,
  page_limit integer,
  page_offset integer
)
returns table (
  id bigint, texte_propose text, numero_page integer, chapitre_numero integer, tome_numero integer,
  url_image text, page_id bigint, x integer, y integer, w integer, h integer, total_count bigint
)
language sql
stable
as $$
  select
    b.id, b.texte_propose, p.numero_page, c.numero, t.numero,
    p.url_image, p.id, b.x, b.y, b.w, b.h, count(*) over()
  from public.bulles b
  join public.pages p on b.id_page = p.id
  join public.chapitres c on p.id_chapitre = c.id
  join public.tomes t on c.id_tome = t.id
  where b.statut = 'Validé'::public.statut_bulle
    and b.texte_propose ilike '%' || search_term || '%'
  order by t.numero, c.numero, p.numero_page, b.id
  limit page_limit
  offset page_offset;
$$;

-- Tables, views and sequences. This also removes column privileges.
revoke all on all tables in schema public from public, anon, authenticated;
revoke all on all sequences in schema public from public, anon, authenticated;
grant select on table public.mangas, public.tomes, public.chapitres to anon, authenticated;
grant select (id, role, username) on table public.profiles to authenticated;

-- Policies: start from none, so that no forgotten historical policy survives.
do $$
declare
  item record;
begin
  for item in
    select c.relname, p.polname
    from pg_policy p join pg_class c on c.oid = p.polrelid
    where c.relnamespace = 'public'::regnamespace and pg_has_role(c.relowner, 'usage')
  loop
    execute format('drop policy %I on public.%I', item.polname, item.relname);
  end loop;
  for item in
    select c.relname from pg_class c
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      and not c.relrowsecurity and pg_has_role(c.relowner, 'usage')
  loop
    execute format('alter table public.%I enable row level security', item.relname);
  end loop;
end $$;

-- A disabled series is unpublished: only the staff still sees it. The policies on
-- mangas also apply inside the sub-queries below, so the rule is written once.
create policy "Enabled series are public" on public.mangas
  for select to anon, authenticated using (enabled);
create policy "Staff read every series" on public.mangas
  for select to authenticated using ((select public.is_staff()));
create policy "Volumes follow their series" on public.tomes
  for select to anon, authenticated
  using (exists (select 1 from public.mangas m where m.id = tomes.manga_id));
create policy "Chapters follow their volume" on public.chapitres
  for select to anon, authenticated
  using (exists (select 1 from public.tomes t where t.id = chapitres.id_tome));
create policy "Users read own profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()));

-- Functions: server only. Extension functions (pgvector) keep their grants.
do $$
declare
  routine regprocedure;
begin
  for routine in
    select p.oid::regprocedure from pg_proc p
    where p.pronamespace = 'public'::regnamespace and pg_has_role(p.proowner, 'usage')
      and not exists (
        select 1 from pg_depend d
        where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e'
      )
  loop
    execute format('revoke all on routine %s from public, anon, authenticated', routine);
    execute format('grant execute on routine %s to service_role', routine);
  end loop;
end $$;
-- Called by the staff policy above; it only tells callers about themselves.
grant execute on function public.is_admin(), public.is_staff() to authenticated;

-- New objects start closed. Functions are open to PUBLIC by a global default, which
-- cannot be revoked per schema.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public grant all on tables to service_role;
alter default privileges for role postgres in schema public grant all on sequences to service_role;
alter default privileges for role postgres in schema public grant execute on functions to service_role;

commit;

-- Expected: only SELECT on chapitres, mangas and tomes. The profile privileges are
-- per column and do not appear here.
select table_name, grantee, string_agg(privilege_type, ', ' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon', 'authenticated')
group by table_name, grantee
order by table_name, grantee;
