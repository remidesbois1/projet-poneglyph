-- Data integrity: descriptions stored as JSON strings, history that survives deletions,
-- account creation, unchecked constraints, and the register of applied migrations.
-- Requires the backend that sends descriptions as objects: an older one gets error
-- 23514 when it saves a description. Run after 2026-12-23_03.
begin;

-- 1. Descriptions are objects --------------------------------------------------
-- The same content changes its JSON type only: the Astra provenance stays valid.
alter table public.pages disable trigger invalidate_page_description_provenance;
do $$
declare
  item record;
  v_value jsonb;
  v_text text;
begin
  for item in
    select id, description from public.pages where jsonb_typeof(description) <> 'object'
  loop
    v_value := item.description;
    -- Some values were encoded more than once.
    while jsonb_typeof(v_value) = 'string' loop
      v_text := v_value #>> '{}';
      begin
        v_value := v_text::jsonb;
      exception when invalid_text_representation or untranslatable_character then
        v_value := case when btrim(v_text) = '' then 'null'::jsonb
          else jsonb_build_object('content', v_text, 'metadata', jsonb_build_object('arc', '', 'characters', '[]'::jsonb)) end;
      end;
    end loop;
    if jsonb_typeof(v_value) not in ('object', 'null') then
      v_value := jsonb_build_object('content', v_value::text, 'metadata', jsonb_build_object('arc', '', 'characters', '[]'::jsonb));
    end if;
    update public.pages set description = nullif(v_value, 'null'::jsonb) where id = item.id;
  end loop;
end $$;
alter table public.pages enable trigger invalidate_page_description_provenance;

alter table public.pages drop constraint if exists pages_description_is_object;
alter table public.pages add constraint pages_description_is_object
  check (description is null or jsonb_typeof(description) = 'object');

-- 2. Version of the text sent to the embedding providers ------------------------
alter table public.pages add column if not exists embedding_text_version smallint;
comment on column public.pages.embedding_text_version is
  'Version of the text used for the stored vectors. NULL: vectors older than this column, to be rebuilt.';

-- 3. The history of a bubble survives the bubble --------------------------------
alter table public.bubble_history drop constraint if exists bubble_history_bubble_id_fkey;
-- NULL: the author is unknown (direct SQL, cascade) or the system.
alter table public.bubble_history alter column user_id drop not null;

create or replace function public.log_bubble_deletion()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.bubble_history(bubble_id, user_id, action, old_data, comment)
  values (
    old.id,
    coalesce(nullif(current_setting('app.bubble_delete_actor', true), '')::uuid, auth.uid()),
    'delete', to_jsonb(old), 'Suppression de la bulle'
  );
  return null;
end;
$$;
drop trigger if exists log_bubble_deletion on public.bulles;
create trigger log_bubble_deletion after delete on public.bulles
  for each row execute function public.log_bubble_deletion();

create or replace function public.delete_editable_bubble(
  p_actor_id uuid,
  p_bubble_id bigint
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_actor_role public.role_type;
  v_page_id bigint;
  v_page public.pages%rowtype;
  v_before public.bulles%rowtype;
begin
  select id_page into v_page_id
  from public.bulles
  where id = p_bubble_id;

  if not found then
    raise exception using errcode = 'P0002', message = 'Bulle introuvable.';
  end if;

  select * into v_page
  from public.pages
  where id = v_page_id
  for update;

  select * into v_before
  from public.bulles
  where id = p_bubble_id
    and id_page = v_page_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Bulle introuvable.';
  end if;

  select role into v_actor_role
  from public.profiles
  where id = p_actor_id;

  if not found then
    raise exception using errcode = '42501', message = 'Profil utilisateur introuvable.';
  end if;

  if v_actor_role <> 'Admin'::public.role_type then
    if v_before.id_user_createur <> p_actor_id
       or not public.can_edit_bubble(p_actor_id, p_bubble_id, v_page_id) then
      if v_before.statut is distinct from 'Proposé'::public.statut_bulle
         or v_page.statut = 'completed'::public.page_status then
        raise exception using errcode = '55000', message = 'Cette bulle ne peut plus être supprimée.';
      end if;
      raise exception using errcode = '42501', message = 'Vous ne pouvez pas supprimer cette bulle.';
    end if;
  end if;

  if v_actor_role='Admin'::public.role_type then
    insert into public.admin_bubble_audit(actor_id,bubble_id,page_id,operation,before_data)
    values(p_actor_id,p_bubble_id,v_page_id,'delete',to_jsonb(v_before));
  end if;
  -- Names the author in the history row written by log_bubble_deletion.
  perform set_config('app.bubble_delete_actor', p_actor_id::text, true);
  delete from public.bulles
  where id = p_bubble_id;
  perform set_config('app.bubble_delete_actor', '', true);

  return jsonb_build_object('before', to_jsonb(v_before));
end;
$$;

-- Replaces the two unlogged steps of DELETE /bulles/page and /bulles/chapter.
create or replace function public.delete_page_bubbles(
  p_actor_id uuid,
  p_page_ids bigint[]
) returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_deleted integer;
begin
  if not exists (select 1 from public.profiles where id = p_actor_id and role = 'Admin'::public.role_type) then
    raise exception using errcode = '42501', message = 'Seul un administrateur peut supprimer toutes les bulles d’une page.';
  end if;
  if coalesce(cardinality(p_page_ids), 0) = 0 then
    raise exception using errcode = '22023', message = 'Aucune page indiquée.';
  end if;

  perform id from public.pages where id = any(p_page_ids) order by id for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'Page introuvable.';
  end if;

  perform set_config('app.bubble_delete_actor', p_actor_id::text, true);
  delete from public.bulles where id_page = any(p_page_ids);
  get diagnostics v_deleted = row_count;
  perform set_config('app.bubble_delete_actor', '', true);

  update public.pages
  set statut = 'not_started'::public.page_status, commentaire_moderation = null
  where id = any(p_page_ids);
  return v_deleted;
end;
$$;

-- 4. Account creation ----------------------------------------------------------
-- The username came from the e-mail address: it revealed it, and two addresses with
-- the same prefix made the creation of the second account fail.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.profiles (id, username)
  values (new.id, 'membre-' || left(replace(new.id::text, '-', ''), 12));
  return new;
end;
$$;
-- Never read nor kept up to date; auth.users is the reference.
alter table public.profiles drop column if exists email;

-- 5. Constraints on existing rows ------------------------------------------------
-- Boxes that start outside the page are cut at its edge. The guard refuses any change
-- of a moderated bubble, hence its short suspension.
insert into public.bubble_history(bubble_id, action, old_data, new_data, comment)
select id, 'geometry_repair', jsonb_build_object('x', x, 'y', y, 'w', w, 'h', h),
  jsonb_build_object('x', greatest(x, 0), 'y', greatest(y, 0),
    'w', greatest(w + least(x, 0), 1), 'h', greatest(h + least(y, 0), 1)),
  'Cadre ramené au bord de la page (migration 2026-12-23_04)'
from public.bulles where x < 0 or y < 0;

alter table public.bulles disable trigger guard_bubble_content_mutations;
update public.bulles
set x = greatest(x, 0), y = greatest(y, 0),
  w = greatest(w + least(x, 0), 1), h = greatest(h + least(y, 0), 1)
where x < 0 or y < 0;
alter table public.bulles enable trigger guard_bubble_content_mutations;

-- Same rules as 2026-08-01_validate_bubble_inputs.sql, which this file replaces.
alter table public.bulles
  drop constraint if exists bulles_geometry_is_positive,
  drop constraint if exists bulles_text_is_bounded,
  drop constraint if exists bulles_order_is_bounded;
alter table public.bulles
  add constraint bulles_geometry_is_positive check (
    x between 0 and 100000 and y between 0 and 100000
    and w between 1 and 100000 and h between 1 and 100000),
  add constraint bulles_text_is_bounded check (
    texte_propose is not null and char_length(btrim(texte_propose)) between 1 and 20000),
  add constraint bulles_order_is_bounded check ("order" is null or "order" between 1 and 2000);

do $$
begin
  if to_regclass('public.training_jobs') is not null then
    alter table public.training_jobs validate constraint training_jobs_provider_check;
  end if;
end $$;

-- 6. Chapters can be deleted and imported again -------------------------------------
-- An OCR batch goes with its chapter: without it, its evidence describes nothing.
-- The history and the Admin audits stay.
alter table public.ocr_batch_jobs
  drop constraint if exists ocr_batch_jobs_chapter_id_fkey,
  add constraint ocr_batch_jobs_chapter_id_fkey
    foreign key (chapter_id) references public.chapitres(id) on delete cascade;
alter table public.ocr_batch_pages
  drop constraint if exists ocr_batch_pages_source_page_id_fkey,
  add constraint ocr_batch_pages_source_page_id_fkey
    foreign key (source_page_id) references public.pages(id) on delete cascade;
alter table public.ocr_batch_publications
  drop constraint if exists ocr_batch_publications_job_id_page_id_fkey,
  add constraint ocr_batch_publications_job_id_page_id_fkey
    foreign key (job_id, page_id) references public.ocr_batch_pages(job_id, id) on delete cascade;

-- A batch open in a browser holds a lease of 90 seconds. Same code as the former
-- foreign key: the API already answers 409.
create or replace function public.guard_active_ocr_batch()
returns trigger
language plpgsql
set search_path = pg_catalog, public
as $$
begin
  if old.status = 'running' and old.lease_until > clock_timestamp() then
    raise exception using errcode = '23503', message = 'Un lot OCR est en cours sur ce chapitre.';
  end if;
  return old;
end;
$$;
drop trigger if exists guard_active_ocr_batch on public.ocr_batch_jobs;
create trigger guard_active_ocr_batch before delete on public.ocr_batch_jobs
  for each row execute function public.guard_active_ocr_batch();

-- 'receiving' only lasts for the copy to R2. An interrupted one blocked its chapter for
-- 24 hours.
do $$
begin
  if to_regclass('public.chapter_import_jobs') is not null then
    alter table public.chapter_import_jobs alter column expires_at set default (now() + interval '1 hour');
  end if;
end $$;

-- 7. Privileges of the new functions ---------------------------------------------
revoke all on function public.log_bubble_deletion(), public.handle_new_user(), public.guard_active_ocr_batch(),
  public.delete_editable_bubble(uuid, bigint), public.delete_page_bubbles(uuid, bigint[])
  from public, anon, authenticated;
grant execute on function public.delete_editable_bubble(uuid, bigint), public.delete_page_bubbles(uuid, bigint[])
  to service_role;

-- 8. Register of applied migrations ----------------------------------------------
create table if not exists public.schema_migrations (
  filename text primary key,
  applied_at timestamptz not null default now(),
  note text
);
comment on table public.schema_migrations is
  'One row per file of backend/sql/migrations.json applied here. Each later migration adds its own row.';
alter table public.schema_migrations enable row level security;
revoke all on table public.schema_migrations from public, anon, authenticated;
grant select on table public.schema_migrations to service_role;

-- Older files are recorded from the objects they leave behind, never assumed.
insert into public.schema_migrations(filename, note)
select filename, note
from (values
  ('2026-06-28_add_f2llm_embeddings.sql', null,
    exists (select 1 from pg_attribute where attrelid = 'public.pages'::regclass and attname = 'embedding_f2llm')),
  ('2026-07-01_add_training_jobs.sql', null, to_regclass('public.training_jobs') is not null),
  ('2026-07-31_protect_page_media.sql', 'Remplacée par 2026-12-23_02',
    not has_table_privilege('anon', 'public.pages', 'select')),
  ('2026-08-01_add_resumable_chapter_imports.sql', null, to_regclass('public.chapter_import_jobs') is not null),
  ('2026-08-01_lock_moderated_bubble_mutations.sql', null,
    to_regprocedure('public.moderate_proposed_bubble(uuid, bigint, text, text)') is not null),
  ('2026-08-01_optimize_ocr_candidate_search.sql', 'Remplacée par 2026-12-23_03',
    to_regprocedure('public.search_ocr_page_candidates(jsonb, text, integer, text[], text, integer, integer)') is not null),
  ('2026-08-01_secure_bubble_reordering.sql', null,
    to_regprocedure('public.reorder_page_bubbles(bigint, uuid, jsonb)') is not null),
  ('2026-08-01_validate_bubble_inputs.sql', 'Remplacée par 2026-12-23_04', true),
  ('2026-08-19_add_llm_prompts.sql', null, to_regclass('public.llm_prompts') is not null),
  ('2026-08-19_optimize_ai_embedding_stats.sql', 'Remplacée par 2026-10-01_astra_semantic_rebuild',
    to_regprocedure('public.get_ai_embedding_stats(text)') is not null),
  ('2026-08-19_remove_retired_prompts.sql', null,
    not exists (select 1 from public.llm_prompts where key in ('ocr_firered', 'ocr_firered_dataset', 'benchmark_gemma_bbox'))),
  ('2026-09-05_allow_textless_page_review.sql', null,
    (select prosrc not like '%Ajoutez au moins une bulle%' from pg_proc
     where oid = to_regprocedure('public.submit_page_for_review(uuid, bigint)'))),
  ('2026-09-06_review_bubble_order.sql', null,
    (select prosrc like '%app.review_reorder_actor%' from pg_proc
     where oid = to_regprocedure('public.reorder_page_bubbles(bigint, uuid, jsonb)'))),
  ('2026-10-01_astra_semantic_rebuild.sql', null,
    exists (select 1 from pg_attribute where attrelid = 'public.pages'::regclass and attname = 'description_model')),
  ('2026-10-01_astra_rebuild_voyage_gemini.sql', null,
    (select prosrc not like '%embedding_f2llm%' from pg_proc
     where oid = to_regprocedure('public.invalidate_page_description_provenance()'))),
  ('2026-10-24_add_ocr_batches.sql', null, to_regclass('public.ocr_batch_jobs') is not null),
  ('2026-10-25_admin_ocr_workflow.sql', null, to_regclass('public.admin_bubble_audit') is not null),
  ('2026-10-25_ocr_review_preferences.sql', null,
    (select prosrc like '%review-options%' from pg_proc
     where pronamespace = 'public'::regnamespace and proname = 'save_ocr_batch')),
  ('2026-10-25_admin_annotation_permissions.sql', null,
    (select prosrc like '%app.admin_create_actor%' from pg_proc
     where pronamespace = 'public'::regnamespace and proname = 'create_editable_bubble')),
  ('2026-11-04_remove_modal.sql', null, to_regclass('public.modal_ocr_quota_buckets') is null
    and not exists (select 1 from pg_attribute
      where attrelid = to_regclass('public.training_jobs') and attname = 'modal_call_id' and not attisdropped)),
  ('2026-12-23_01_lock_profiles.sql', null, not has_any_column_privilege('anon', 'public.profiles', 'select')),
  ('2026-12-23_02_lock_client_writes.sql', null,
    not has_table_privilege('authenticated', 'public.mangas', 'insert')),
  ('2026-12-23_03_indexes_and_search.sql', null, to_regclass('public.bulles_id_page_order_idx') is not null),
  ('2026-12-23_04_integrity.sql', null, true)
) as known(filename, note, applied)
where applied
on conflict (filename) do nothing;

commit;

notify pgrst, 'reload schema';

-- Expected: 24 rows. A missing file was never applied to this database.
select filename, applied_at, note from public.schema_migrations order by filename;
