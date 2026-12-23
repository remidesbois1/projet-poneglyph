-- Personal data: removes the old named search logs and makes it possible to delete
-- the account of a contributor. IRREVERSIBLE for the search logs: they link e-mail
-- addresses to searches and no code reads or writes them any more.
-- Run after 2026-12-23_04.
begin;

-- 1. Search logs and dead functions ----------------------------------------------
drop function if exists public.get_ocr_search_performance(interval);
drop table if exists public.search_logs;
drop table if exists public.search_feedback;

-- No caller; the first five read columns or tables that do not exist.
drop function if exists public.match_page_embeddings_dinov3(public.vector, integer);
drop function if exists public.match_pages_hybrid(public.vector, text, double precision, integer);
drop function if exists public.match_pages_phash(bit, integer, integer);
drop function if exists public.match_pages_visual(public.vector, double precision, integer);
drop function if exists public.match_phash(text, double precision);
drop function if exists public.search_bulles(text);
-- Unchecked reordering, replaced by reorder_page_bubbles.
drop function if exists public.reorder_bubbles(jsonb);

-- 2. Technical account that receives the contributions of deleted accounts --------
-- No password, reserved .invalid domain, banned: nobody can sign in with it. The empty
-- tokens are required by the Supabase dashboard, which cannot read NULL there.
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, banned_until,
  confirmation_token, recovery_token, email_change_token_new, email_change,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at
) values (
  '00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'compte-supprime@poneglyph.invalid', '', '2999-01-01',
  '', '', '', '', '{"provider":"email","providers":["email"]}', '{}', now(), now()
) on conflict (id) do nothing;
insert into public.profiles (id, username, role)
values ('00000000-0000-4000-8000-000000000001', 'Compte supprimé', 'User')
on conflict (id) do update set username = excluded.username, role = excluded.role;

-- Deleting an account by hand keeps the history without its author. Bubbles still
-- block it on purpose: use the function below.
alter table public.bubble_history drop constraint if exists bubble_history_user_id_fkey;
alter table public.bubble_history add constraint bubble_history_user_id_fkey
  foreign key (user_id) references auth.users(id) on delete set null;

-- 3. Account deletion ------------------------------------------------------------
-- Gives every contribution to the technical account, replaces the identifier inside
-- the stored JSON (history, audits, OCR batches), then deletes the account and its
-- sign-in log. References are read from the catalogue: later tables are covered as
-- long as they declare their foreign key. All or nothing.
create or replace function public.anonymize_and_delete_user(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_ghost constant uuid := '00000000-0000-4000-8000-000000000001';
  v_reference record;
  v_rows bigint;
  v_counts jsonb := '{}'::jsonb;
begin
  if p_user is null or p_user = v_ghost then
    raise exception using errcode = '22023', message = 'Ce compte ne peut pas être supprimé.';
  end if;
  -- Serialises two deletions, so that the last administrator always remains.
  perform id from public.profiles where role = 'Admin'::public.role_type order by id for update;
  if not exists (select 1 from auth.users where id = p_user) then
    raise exception using errcode = 'P0002', message = 'Compte introuvable.';
  end if;
  if exists (select 1 from public.profiles where id = p_user and role = 'Admin'::public.role_type)
     and not exists (select 1 from public.profiles where id <> p_user and role = 'Admin'::public.role_type) then
    raise exception using errcode = '55000', message = 'Le dernier administrateur ne peut pas être supprimé.';
  end if;

  -- (created_by, idempotency_key) is unique: two deleted accounts may share a key.
  if to_regclass('public.chapter_import_jobs') is not null then
    execute 'update public.chapter_import_jobs set idempotency_key = id::text where created_by = $1' using p_user;
  end if;

  -- The guard forbids changing the creator of a bubble.
  alter table public.bulles disable trigger guard_bubble_content_mutations;
  for v_reference in
    select c.conrelid::regclass as source_table, a.attname as source_column
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and cardinality(c.conkey) = 1
      and c.connamespace = 'public'::regnamespace
      and c.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass)
      and c.conrelid <> 'public.profiles'::regclass
  loop
    execute format('update %s set %I = $1 where %I = $2',
      v_reference.source_table, v_reference.source_column, v_reference.source_column) using v_ghost, p_user;
    get diagnostics v_rows = row_count;
    if v_rows > 0 then
      v_counts := v_counts || jsonb_build_object(
        format('%s.%s', v_reference.source_table, v_reference.source_column), v_rows);
    end if;
  end loop;
  alter table public.bulles enable trigger guard_bubble_content_mutations;

  for v_reference in
    select a.attrelid::regclass as source_table, a.attname as source_column
    from pg_attribute a join pg_class c on c.oid = a.attrelid
    where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
      and a.atttypid = 'jsonb'::regtype and not a.attisdropped
  loop
    execute format('update %1$s set %2$I = replace(%2$I::text, $1, $2)::jsonb where strpos(%2$I::text, $1) > 0',
      v_reference.source_table, v_reference.source_column) using p_user::text, v_ghost::text;
  end loop;

  delete from auth.audit_log_entries where payload ->> 'actor_id' = p_user::text;
  delete from auth.users where id = p_user;
  return jsonb_build_object('deleted', p_user, 'reassigned', v_counts);
end;
$$;
revoke all on function public.anonymize_and_delete_user(uuid) from public, anon, authenticated;
grant execute on function public.anonymize_and_delete_user(uuid) to service_role;

insert into public.schema_migrations(filename) values ('2026-12-23_05_privacy.sql')
on conflict (filename) do nothing;

commit;

notify pgrst, 'reload schema';

-- Expected: true, true, true.
select
  to_regclass('public.search_logs') is null as search_logs_removed,
  to_regprocedure('public.anonymize_and_delete_user(uuid)') is not null as deletion_available,
  exists (select 1 from public.schema_migrations where filename = '2026-12-23_05_privacy.sql') as recorded;
