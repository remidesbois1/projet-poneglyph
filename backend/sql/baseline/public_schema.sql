-- Reference schema of a new Poneglyph database, limited to the "public" schema.
-- State after every migration up to 2026-11-04_remove_modal.sql. It leaves the
-- historical client privileges open: always run every 2026-12-23_* file next.
-- Target: an EMPTY Supabase project (auth, extensions and roles already exist).
-- Generated with pg_dump from schema_dump.sql + the dated migrations; the test
-- migrationsDatabase.test.js proves that both paths give the same schema.
-- Procedure: documentation/database.md. Never run it on an existing database.
begin;

create schema if not exists extensions;
create extension if not exists vector with schema public;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists pg_trgm with schema extensions;

-- Supabase opens new objects to the client roles; the explicit grants below decide.
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated, service_role;

set local check_function_bodies = false;
set local search_path = '';

CREATE TYPE public.page_status AS ENUM (
    'not_started',
    'in_progress',
    'pending_review',
    'completed'
);

-- TYPE role_type

CREATE TYPE public.role_type AS ENUM (
    'Admin',
    'Modo',
    'User'
);

-- TYPE statut_bulle

CREATE TYPE public.statut_bulle AS ENUM (
    'Proposé',
    'Validé',
    'Rejeté'
);

-- FUNCTION apply_ocr_batch_page(uuid, uuid, uuid, uuid, bigint, integer, uuid, jsonb)

CREATE FUNCTION public.apply_ocr_batch_page(p_actor uuid, p_job uuid, p_page uuid, p_owner uuid, p_fence bigint, p_revision integer, p_operation uuid, p_regions jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare j public.ocr_batch_jobs%rowtype; snapshot public.ocr_batch_pages%rowtype; page public.pages%rowtype;
  r jsonb; decision jsonb; bubble public.bulles%rowtype; geometry jsonb; ordering jsonb='[]'; result jsonb; count_retained integer=0;
begin
  perform public.ocr_batch_require_actor(p_actor);
  select * into j from public.ocr_batch_jobs where id=p_job and created_by=p_actor for update;
  if not found then raise exception using errcode='P0002',message='Lot introuvable.'; end if;
  select * into snapshot from public.ocr_batch_pages where id=p_page and job_id=p_job for update;
  if not found then raise exception using errcode='22023',message='Page étrangère au lot.'; end if;
  if coalesce((snapshot.payload->>'applied')::boolean,false) then
    if snapshot.payload->>'applyOperation'<>p_operation::text then
      raise exception using errcode='22000',message='Page déjà appliquée ; récupérez son résultat enregistré.'; end if;
    return snapshot.payload;
  end if;
  perform id from public.chapitres where id=j.chapter_id for update;
  if j.status='cancelled' or j.fence<>p_fence or j.lease_owner is distinct from p_owner
    or j.lease_until<=clock_timestamp() or j.revision<>p_revision then
    raise exception using errcode='40001',message='Révision ou bail périmé.'; end if;
  if exists(select 1 from public.pages p where p.id_chapitre=j.chapter_id and not exists(
      select 1 from public.ocr_batch_pages b where b.job_id=p_job and b.source_page_id=p.id))
    or exists(select 1 from public.ocr_batch_pages b join public.pages p on p.id=b.source_page_id where b.job_id=p_job and p.id_chapitre<>j.chapter_id) then
    raise exception using errcode='40001',message='La liste des pages du chapitre a changé.'; end if;
  if not coalesce((j.payload->>'auditFrozen')::boolean,false)
    or exists(select 1 from public.ocr_batch_tasks where job_id=p_job and not coalesce((payload->>'obsolete')::boolean,false) and payload->>'status'<>'finished')
    or exists(select 1 from public.ocr_batch_pages where job_id=p_job and not coalesce((payload->>'excluded')::boolean,false) and not coalesce((payload->>'discovered')::boolean,false)) then
    raise exception using errcode='55000',message='Inférence ou audit non finalisé.'; end if;
  if exists(select 1 from public.ocr_batch_regions where job_id=p_job and not coalesce((payload->>'retired')::boolean,false)
      and payload->'audit'<>'null'::jsonb and nullif(payload#>>'{decision,auditOutcome}','') is null) then
    raise exception using errcode='55000',message='Audit humain requis.'; end if;
  if coalesce((snapshot.payload->>'excluded')::boolean,false) or snapshot.payload#>>'{coverage,revision}' is distinct from snapshot.payload->>'revision'
    or snapshot.payload#>>'{coverage,actor}' is null then raise exception using errcode='55000',message='Couverture non vérifiée.'; end if;
  if jsonb_array_length(p_regions)<>(select count(*) from public.ocr_batch_regions where job_id=p_job and page_id=p_page
    and not coalesce((payload->>'retired')::boolean,false)) then raise exception using errcode='22023',message='Liste de zones incomplète.'; end if;
  if (select count(distinct value->>'id') from jsonb_array_elements(p_regions))<>jsonb_array_length(p_regions) then
    raise exception using errcode='22023',message='Zones dupliquées.'; end if;
  select * into page from public.pages where id=snapshot.source_page_id and id_chapitre=j.chapter_id for update;
  perform id from public.bulles where id_page=page.id order by id for update;
  if page.statut not in ('not_started'::public.page_status,'in_progress'::public.page_status)
    or page.statut<>snapshot.baseline_status or page.url_image<>snapshot.image_ref
    or public.ocr_batch_baseline(page.id)<>snapshot.baseline then
    raise exception using errcode='40001',message='Annotations, image ou statut modifiés depuis le début du lot.'; end if;
  -- Only service code supplies policy-derived decisions. SQL still binds every region/revision.
  for r in select value from jsonb_array_elements(p_regions) loop
    if not exists(select 1 from public.ocr_batch_regions where id=(r->>'id')::uuid and job_id=p_job and page_id=p_page
      and payload->'revision'=r->'revision' and payload->'geometry'=r->'geometry'
      and payload->>'existingBubbleId' is not distinct from r->>'existingBubbleId' and not coalesce((payload->>'retired')::boolean,false)) then
      raise exception using errcode='22023',message='Zone étrangère ou périmée.'; end if;
    decision=r->'decision'; geometry=r->'geometry';
    if decision->>'kind'='rejected' then
      if r->>'existingBubbleId' is not null then
        if not exists(select 1 from public.bulles where id=(r->>'existingBubbleId')::bigint and id_page=page.id) then
          raise exception using errcode='40001',message='Annotation existante modifiée.';
        end if;
        perform public.delete_editable_bubble(p_actor,(r->>'existingBubbleId')::bigint);
      end if;
      continue;
    end if;
    if coalesce(decision->>'kind','') not in ('auto','confirmed','corrected') or coalesce(length(trim(decision->>'text')),0)=0 then
      raise exception using errcode='55000',message='Transcription non résolue.'; end if;
    count_retained=count_retained+1;
    if r->>'existingBubbleId' is not null then
      select * into bubble from public.bulles where id=(r->>'existingBubbleId')::bigint and id_page=page.id;
      if not found then raise exception using errcode='40001',message='Annotation existante disparue.'; end if;
      if bubble.texte_propose is distinct from decision->>'text' or bubble.statut='Rejeté'::public.statut_bulle
        or row(bubble.x,bubble.y,bubble.w,bubble.h) is distinct from row((geometry->>'x')::integer,(geometry->>'y')::integer,(geometry->>'w')::integer,(geometry->>'h')::integer) then
        if bubble.statut='Rejeté'::public.statut_bulle then
          raise exception using errcode='55000',message='Rétablissez explicitement cette annotation rejetée avant son envoi.';
        end if;
        if coalesce(decision->>'kind','') not in ('confirmed','corrected') then
          raise exception using errcode='55000',message='Confirmez explicitement la correction de cette annotation existante.';
        end if;
        perform public.update_editable_bubble(p_actor,bubble.id,geometry||jsonb_build_object('texte_propose',decision->>'text')); end if;
    else
      result=public.create_editable_bubble(p_actor,page.id,(geometry->>'x')::integer,(geometry->>'y')::integer,
        (geometry->>'w')::integer,(geometry->>'h')::integer,decision->>'text',count_retained);
      select * into bubble from public.bulles where id=(result#>>'{after,id}')::bigint;
      update public.bulles set transcription_provenance=case decision->>'kind' when 'auto' then 'consensus_only'
        when 'confirmed' then 'human_confirmed' else 'human_corrected' end where id=bubble.id;
    end if;
    insert into public.ocr_batch_publications(job_id,page_id,region_id,bubble_id,provenance)
      values(p_job,p_page,(r->>'id')::uuid,bubble.id,case when r->>'existingBubbleId' is null then decision->>'kind' else 'legacy' end);
    insert into public.bubble_history(bubble_id,user_id,action,new_data,comment)
      values(bubble.id,p_actor,'batch_apply',jsonb_build_object('job_id',p_job,'region_id',r->>'id','decision',decision),
        'Application du lot OCR ; modération de la page séparée.');
  end loop;
  if count_retained=0 and not coalesce((snapshot.payload#>>'{coverage,textless}')::boolean,false) then
    raise exception using errcode='55000',message='Confirmation de page sans texte requise.'; end if;
  if jsonb_array_length(snapshot.payload#>'{coverage,order}')<>count_retained then raise exception using errcode='22023',message='Ordre incomplet.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',m.bubble_id,'order',o.position) order by o.position),'[]'::jsonb)
    into ordering from jsonb_array_elements_text(snapshot.payload#>'{coverage,order}') with ordinality o(region,position)
    join public.ocr_batch_publications m on m.job_id=p_job and m.page_id=p_page and m.region_id=o.region::uuid;
  -- The existing authorized RPC permits order-only moderated changes during review.
  perform public.submit_page_for_review(p_actor,page.id);
  if count_retained>0 then perform public.reorder_page_bubbles(page.id,p_actor,ordering); end if;
  -- Validate newly created staged transcripts without relabelling reused legacy work.
  for bubble in select b.* from public.bulles b join public.ocr_batch_publications m on m.bubble_id=b.id
    where m.job_id=p_job and m.page_id=p_page and m.provenance<>'legacy' loop
    perform public.moderate_proposed_bubble(p_actor,bubble.id,'validate',null);
  end loop;
  result=snapshot.payload||jsonb_build_object('applied',true,'applyOperation',p_operation,'appliedAt',clock_timestamp(),
    'appliedBy',p_actor,'moderationStatus','pending_review','appliedBaseline',public.ocr_batch_baseline(page.id));
  update public.ocr_batch_pages set payload=result where id=p_page;
  update public.ocr_batch_jobs set revision=revision+1 where id=p_job;
  insert into public.ocr_batch_events(job_id,operation_key,request_hash,actor_id,event_type,revision)
    values(p_job,p_operation,p_page::text,p_actor,'apply',p_revision+1);
  return result;
end $$;

-- FUNCTION approve_ocr_batch(uuid, uuid, uuid, bigint, integer, uuid)

CREATE FUNCTION public.approve_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint, p_revision integer, p_operation uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare j public.ocr_batch_jobs%rowtype; snapshot public.ocr_batch_pages%rowtype; page public.pages%rowtype;
begin
  perform public.ocr_batch_require_actor(p_actor);
  select * into j from public.ocr_batch_jobs where id=p_job and created_by=p_actor for update;
  if not found then raise exception using errcode='P0002',message='Lot introuvable.'; end if;
  if exists(select 1 from public.ocr_batch_events where job_id=p_job and operation_key=p_operation and actor_id=p_actor and event_type='approve') then return; end if;
  if j.status='cancelled' or j.fence<>p_fence or j.lease_owner is distinct from p_owner
     or j.lease_until<=clock_timestamp() or j.revision<>p_revision then
    raise exception using errcode='40001',message='Le lot a changé ; rechargez la page.';
  end if;
  if exists(select 1 from public.ocr_batch_events where job_id=p_job and operation_key=p_operation) then
    raise exception using errcode='22000',message='Clé de validation déjà utilisée.';
  end if;
  if not exists(select 1 from public.ocr_batch_pages where job_id=p_job and not coalesce((payload->>'excluded')::boolean,false))
     or exists(select 1 from public.ocr_batch_pages where job_id=p_job and not coalesce((payload->>'excluded')::boolean,false)
       and not coalesce((payload->>'applied')::boolean,false)) then
    raise exception using errcode='55000',message='Envoyez toutes les pages vérifiées avant la validation finale.';
  end if;
  for snapshot in select * from public.ocr_batch_pages where job_id=p_job and not coalesce((payload->>'excluded')::boolean,false) order by source_page_id loop
    select * into page from public.pages where id=snapshot.source_page_id and id_chapitre=j.chapter_id for update;
    if not found then raise exception using errcode='40001',message='Le chapitre a changé.'; end if;
    perform id from public.bulles where id_page=page.id order by id for update;
    if page.statut='completed'::public.page_status then continue; end if;
    if page.statut<>'pending_review'::public.page_status or page.url_image<>snapshot.image_ref then
      raise exception using errcode='40001',message='Une page a été rouverte ou son image a changé.';
    end if;
    if snapshot.payload ? 'appliedBaseline' then
      if public.ocr_batch_baseline(page.id)<>snapshot.payload->'appliedBaseline' then
        raise exception using errcode='40001',message='Une annotation a changé après son envoi. Vérifiez cette page en modération.';
      end if;
    else
      -- Earlier batches have no final baseline: bind live text, boxes and reading order
      -- to their publication history instead of blessing arbitrary subsequent edits.
      if (select count(*) from public.bulles where id_page=page.id) <>
         (select count(*) from public.ocr_batch_publications where job_id=p_job and page_id=snapshot.id)
         or exists(select 1 from public.ocr_batch_publications m
           join public.ocr_batch_regions r on r.id=m.region_id and r.job_id=m.job_id
           left join public.bulles b on b.id=m.bubble_id
           where m.job_id=p_job and m.page_id=snapshot.id and (
             b.id is null or b.statut='Rejeté'::public.statut_bulle
             or b.texte_propose is distinct from (select h.new_data#>>'{decision,text}' from public.bubble_history h
                where h.bubble_id=b.id and h.action='batch_apply' and h.new_data->>'job_id'=p_job::text order by h.created_at desc limit 1)
             or b.x is distinct from (r.payload#>>'{geometry,x}')::integer
             or b.y is distinct from (r.payload#>>'{geometry,y}')::integer
             or b.w is distinct from (r.payload#>>'{geometry,w}')::integer
             or b.h is distinct from (r.payload#>>'{geometry,h}')::integer
             or b."order" is distinct from (select o.position::integer from jsonb_array_elements_text(snapshot.payload#>'{coverage,order}') with ordinality o(region,position) where o.region=r.id::text))) then
        raise exception using errcode='40001',message='Une annotation a changé après son envoi. Vérifiez cette page en modération.';
      end if;
    end if;
    update public.pages set statut='completed'::public.page_status where id=page.id;
  end loop;
  -- Page approval does not turn model consensus into human ground truth.
  update public.ocr_batch_jobs set revision=revision+1 where id=p_job;
  insert into public.ocr_batch_events(job_id,operation_key,request_hash,actor_id,event_type,revision)
    values(p_job,p_operation,'approve',p_actor,'approve',p_revision+1);
end $$;

-- FUNCTION begin_chapter_import(text, text, uuid, bigint, integer, text, text, text, bigint, integer, integer)

CREATE FUNCTION public.begin_chapter_import(p_idempotency_key text, p_request_hash text, p_actor_id uuid, p_tome_id bigint, p_chapter_number integer, p_chapter_title text, p_archive_bucket text, p_archive_sha256 text, p_archive_bytes bigint, p_total_entries integer, p_total_pages integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'extensions'
    AS $$
declare
  v_actor_role public.role_type;
  v_job public.chapter_import_jobs%rowtype;
  v_job_id uuid;
begin
  select role into v_actor_role
  from public.profiles
  where id = p_actor_id;

  if not found or v_actor_role <> 'Admin'::public.role_type then
    raise exception using errcode = '42501', message = 'Seul un administrateur peut importer un chapitre.';
  end if;

  -- Resolve an idempotent replay before checking current chapter state. Once a
  -- job completes, its chapter necessarily exists and must not turn a safe
  -- retry (for example after a lost HTTP response) into a conflict.
  select * into v_job
  from public.chapter_import_jobs
  where created_by = p_actor_id
    and idempotency_key = p_idempotency_key
  for update;

  if found then
    if v_job.request_hash <> p_request_hash then
      raise exception using errcode = '22000', message = 'Cette clé d’idempotence correspond à une autre requête.';
    end if;
    return to_jsonb(v_job);
  end if;

  if not exists (select 1 from public.tomes where id = p_tome_id) then
    raise exception using errcode = 'P0002', message = 'Tome introuvable.';
  end if;
  if exists (
    select 1 from public.chapitres
    where id_tome = p_tome_id and numero = p_chapter_number
  ) then
    raise exception using errcode = '23505', message = 'Ce chapitre existe déjà.';
  end if;

  v_job_id := extensions.gen_random_uuid();
  begin
    insert into public.chapter_import_jobs (
      id,
      idempotency_key,
      request_hash,
      created_by,
      tome_id,
      chapter_number,
      chapter_title,
      archive_bucket,
      archive_key,
      archive_sha256,
      archive_bytes,
      total_entries,
      total_pages
    ) values (
      v_job_id,
      p_idempotency_key,
      p_request_hash,
      p_actor_id,
      p_tome_id,
      p_chapter_number,
      btrim(p_chapter_title),
      p_archive_bucket,
      format('_chapter-imports/%s/source.cbz', v_job_id),
      p_archive_sha256,
      p_archive_bytes,
      p_total_entries,
      p_total_pages
    )
    returning * into v_job;
  exception when unique_violation then
    select * into v_job
    from public.chapter_import_jobs
    where created_by = p_actor_id
      and idempotency_key = p_idempotency_key
    for update;

    if found then
      if v_job.request_hash <> p_request_hash then
        raise exception using errcode = '22000', message = 'Cette clé d’idempotence correspond à une autre requête.';
      end if;
      return to_jsonb(v_job);
    end if;
    raise exception using errcode = '23505', message = 'Un import est déjà actif pour ce chapitre.';
  end;

  return to_jsonb(v_job);
end;
$$;

-- FUNCTION begin_ocr_batch(uuid, bigint, uuid, text, jsonb, jsonb, jsonb)

CREATE FUNCTION public.begin_ocr_batch(p_actor uuid, p_chapter bigint, p_operation uuid, p_hash text, p_job jsonb, p_pages jsonb, p_tasks jsonb) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare j public.ocr_batch_jobs%rowtype; item jsonb; page public.pages%rowtype; v_id uuid;
begin
  perform public.ocr_batch_require_actor(p_actor);
  -- Serialize identical creation retries, including an HTTP response lost after commit.
  perform id from public.chapitres where id=p_chapter for update;
  perform pg_advisory_xact_lock(hashtextextended(p_actor::text||p_operation::text,0));
  select * into j from public.ocr_batch_jobs where created_by=p_actor and operation_key=p_operation;
  if found then
    if j.request_hash<>p_hash then raise exception using errcode='22000',message='Clé de création déjà utilisée.'; end if;
    return j.id;
  end if;
  if jsonb_array_length(p_pages) not between 1 and 300 then raise exception using errcode='22023',message='Chapitre limité à 300 pages.'; end if;
  if (select count(*) from public.pages where id_chapitre=p_chapter)<>jsonb_array_length(p_pages) then
    raise exception using errcode='40001',message='Le chapitre a changé ; recréez le lot.'; end if;
  v_id=(p_job->>'id')::uuid;
  insert into public.ocr_batch_jobs(id,chapter_id,created_by,operation_key,request_hash,status,payload)
  values(v_id,p_chapter,p_actor,p_operation,p_hash,'running',p_job);
  for item in select value from jsonb_array_elements(p_pages) loop
    select * into page from public.pages where id=(item->>'sourcePageId')::bigint and id_chapitre=p_chapter for update;
    if not found then raise exception using errcode='22023',message='Page étrangère au chapitre.'; end if;
    perform id from public.bulles where id_page=page.id order by id for update;
    if page.url_image<>item->>'imageRef' or page.statut::text<>item->>'baselineStatus'
      or public.ocr_batch_baseline(page.id)<>item->'baseline' then
      raise exception using errcode='40001',message='La page a changé pendant la préparation.'; end if;
    insert into public.ocr_batch_pages(id,job_id,source_page_id,image_ref,baseline,baseline_status,payload)
    values((item->>'id')::uuid,v_id,page.id,page.url_image,item->'baseline',page.statut,item-'imageRef');
  end loop;
  for item in select value from jsonb_array_elements(p_tasks) loop
    insert into public.ocr_batch_tasks(id,job_id,page_id,payload) values((item->>'id')::uuid,v_id,(item->>'pageId')::uuid,item);
  end loop;
  return v_id;
end $$;

-- FUNCTION can_edit_bubble(uuid, bigint, bigint)

CREATE FUNCTION public.can_edit_bubble(p_actor_id uuid, p_bubble_id bigint, p_page_id bigint DEFAULT NULL::bigint) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  with actor as (
    select role
    from public.profiles
    where id = p_actor_id
  ), target as (
    select
      page.id as page_id,
      page.statut as page_status,
      bubble.id as bubble_id,
      bubble.id_user_createur,
      bubble.statut as bubble_status
    from public.pages as page
    left join public.bulles as bubble
      on bubble.id = p_bubble_id
     and bubble.id_page = page.id
    where page.id = coalesce(p_page_id, bubble.id_page)
  )
  select coalesce(bool_or(
    case
      when actor.role = 'Admin'::public.role_type
           and (p_bubble_id is null or target.bubble_id is not null) then true
      when target.bubble_id is null and p_bubble_id is null then
        target.page_status in (
          'not_started'::public.page_status,
          'in_progress'::public.page_status
        )
      when target.bubble_status is distinct from 'Proposé'::public.statut_bulle then false
      when actor.role in ('Admin'::public.role_type, 'Modo'::public.role_type) then
        target.page_status in (
          'not_started'::public.page_status,
          'in_progress'::public.page_status,
          'pending_review'::public.page_status
        )
      else
        target.id_user_createur = p_actor_id
        and target.page_status in (
          'not_started'::public.page_status,
          'in_progress'::public.page_status
        )
    end
  ), false)
  from actor
  cross join target;
$$;

-- FUNCTION claim_chapter_import(text, integer)

CREATE FUNCTION public.claim_chapter_import(p_worker_id text, p_lease_seconds integer DEFAULT 120) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_job public.chapter_import_jobs%rowtype;
begin
  if char_length(coalesce(p_worker_id, '')) not between 1 and 200
     or p_lease_seconds not between 30 and 900 then
    raise exception using errcode = '22023', message = 'Paramètres de worker invalides.';
  end if;

  select * into v_job
  from public.chapter_import_jobs
  where attempt_count < max_attempts
    and (
      (status = 'queued' and next_attempt_at <= now())
      or (status = 'processing' and lease_expires_at < now())
    )
  order by next_attempt_at, created_at
  for update skip locked
  limit 1;

  if not found then
    return null;
  end if;

  update public.chapter_import_jobs
  set
    status = 'processing',
    lease_owner = p_worker_id,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    attempt_count = attempt_count + 1,
    started_at = coalesce(started_at, now()),
    updated_at = now(),
    error_code = null,
    error_message = null
  where id = v_job.id
  returning * into v_job;

  return to_jsonb(v_job);
end;
$$;

-- FUNCTION create_editable_bubble(uuid, bigint, integer, integer, integer, integer, text, integer)

CREATE FUNCTION public.create_editable_bubble(p_actor_id uuid, p_page_id bigint, p_x integer, p_y integer, p_w integer, p_h integer, p_text text, p_order integer DEFAULT NULL::integer) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_page public.pages%rowtype;
  v_order integer;
  v_created public.bulles%rowtype;
  v_previous_actor text;
  v_previous_page text;
begin
  select * into v_page
  from public.pages
  where id = p_page_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Page introuvable.';
  end if;
  if not public.can_edit_bubble(p_actor_id, null, p_page_id) then
    if v_page.statut not in (
      'not_started'::public.page_status,
      'in_progress'::public.page_status
    ) then
      raise exception using errcode = '55000', message = 'Cette page ne peut plus recevoir de bulles.';
    end if;
    raise exception using errcode = '42501', message = 'Vous ne pouvez pas annoter cette page.';
  end if;

  if p_order is null then
    select coalesce(max("order"), 0) + 1
    into v_order
    from public.bulles
    where id_page = p_page_id;
  else
    v_order := p_order;
  end if;

  if v_order < 1 or v_order > 2000 then
    raise exception using errcode = '22023', message = 'Ordre de bulle invalide.';
  end if;

  -- Scope the completed-page INSERT exception to this authenticated actor and page.
  v_previous_actor := current_setting('app.admin_create_actor', true);
  v_previous_page := current_setting('app.admin_create_page', true);
  perform set_config('app.admin_create_actor', p_actor_id::text, true);
  perform set_config('app.admin_create_page', p_page_id::text, true);

  insert into public.bulles (
    id_page, id_user_createur, x, y, w, h, texte_propose, statut, "order"
  ) values (
    p_page_id, p_actor_id, p_x, p_y, p_w, p_h, p_text,
    'Proposé'::public.statut_bulle, v_order
  )
  returning * into v_created;

  perform set_config('app.admin_create_actor', coalesce(v_previous_actor, ''), true);
  perform set_config('app.admin_create_page', coalesce(v_previous_page, ''), true);
  if exists(select 1 from public.profiles where id=p_actor_id and role='Admin'::public.role_type) then
    insert into public.admin_bubble_audit(actor_id,bubble_id,page_id,operation,before_data,after_data)
    values(p_actor_id,v_created.id,p_page_id,'create','{}'::jsonb,to_jsonb(v_created));
  end if;

  update public.pages
  set statut = 'in_progress'::public.page_status
  where id = p_page_id
    and statut = 'not_started'::public.page_status;

  return jsonb_build_object('after', to_jsonb(v_created));
end;
$$;

-- FUNCTION delete_editable_bubble(uuid, bigint)

CREATE FUNCTION public.delete_editable_bubble(p_actor_id uuid, p_bubble_id bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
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
  delete from public.bulles
  where id = p_bubble_id;

  return jsonb_build_object('before', to_jsonb(v_before));
end;
$$;

-- FUNCTION fail_chapter_import(uuid, text, text, text, boolean)

CREATE FUNCTION public.fail_chapter_import(p_job_id uuid, p_worker_id text, p_error_code text, p_error_message text, p_retryable boolean) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_job public.chapter_import_jobs%rowtype;
  v_retry_delay integer;
begin
  select * into v_job
  from public.chapter_import_jobs
  where id = p_job_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Import introuvable.';
  end if;
  if v_job.status <> 'processing' or v_job.lease_owner is distinct from p_worker_id then
    raise exception using errcode = '55000', message = 'Le worker ne possède plus cet import.';
  end if;

  if p_retryable and v_job.attempt_count < v_job.max_attempts then
    v_retry_delay := least(300, greatest(2, power(2, v_job.attempt_count)::integer));
    update public.chapter_import_jobs
    set
      status = 'queued',
      next_attempt_at = now() + make_interval(secs => v_retry_delay),
      lease_owner = null,
      lease_expires_at = null,
      error_code = left(coalesce(p_error_code, 'TRANSIENT_ERROR'), 100),
      error_message = left(coalesce(p_error_message, 'Erreur temporaire.'), 2000),
      updated_at = now()
    where id = p_job_id
    returning * into v_job;
  else
    update public.chapter_import_jobs
    set
      status = 'failed',
      lease_owner = null,
      lease_expires_at = null,
      error_code = left(coalesce(p_error_code, 'IMPORT_FAILED'), 100),
      error_message = left(coalesce(p_error_message, 'Échec de l’import.'), 2000),
      finished_at = now(),
      updated_at = now()
    where id = p_job_id
    returning * into v_job;
  end if;

  return to_jsonb(v_job);
end;
$$;

-- FUNCTION finalize_chapter_import(uuid, text, jsonb)

CREATE FUNCTION public.finalize_chapter_import(p_job_id uuid, p_worker_id text, p_pages jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $_$
declare
  v_job public.chapter_import_jobs%rowtype;
  v_chapter_id bigint;
  v_prefix text;
  v_count integer;
  v_distinct_numbers integer;
  v_distinct_urls integer;
  v_min_number integer;
  v_max_number integer;
begin
  select * into v_job
  from public.chapter_import_jobs
  where id = p_job_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Import introuvable.';
  end if;
  if v_job.status = 'completed' then
    return to_jsonb(v_job);
  end if;
  if v_job.status <> 'processing'
     or v_job.lease_owner is distinct from p_worker_id
     or v_job.lease_expires_at < now() then
    raise exception using errcode = '55000', message = 'Le bail du worker n’est plus valide.';
  end if;
  if jsonb_typeof(p_pages) <> 'array'
     or jsonb_array_length(p_pages) <> v_job.total_pages
     or p_pages <> v_job.manifest then
    raise exception using errcode = '22023', message = 'Manifest final incomplet ou incohérent.';
  end if;

  v_prefix := format('r2://%s/_chapter-imports/%s/pages/', v_job.archive_bucket, v_job.id);

  select
    count(*),
    count(distinct page_number),
    count(distinct url_image),
    min(page_number),
    max(page_number)
  into v_count, v_distinct_numbers, v_distinct_urls, v_min_number, v_max_number
  from (
    select
      (item ->> 'numero_page')::integer as page_number,
      item ->> 'url_image' as url_image,
      item ->> 'sha256' as sha256
    from jsonb_array_elements(p_pages) as entries(item)
  ) as parsed
  where left(url_image, char_length(v_prefix)) = v_prefix
    and sha256 ~ '^[0-9a-f]{64}$';

  if v_count <> v_job.total_pages
     or v_distinct_numbers <> v_job.total_pages
     or v_distinct_urls <> v_job.total_pages
     or v_min_number <> 1
     or v_max_number <> v_job.total_pages then
    raise exception using errcode = '22023', message = 'Les pages finales doivent être uniques, contiguës et appartenir à l’import.';
  end if;

  insert into public.chapitres (id_tome, numero, titre)
  values (v_job.tome_id, v_job.chapter_number, v_job.chapter_title)
  returning id into v_chapter_id;

  insert into public.pages (id_chapitre, numero_page, url_image, statut)
  select
    v_chapter_id,
    (item ->> 'numero_page')::integer,
    item ->> 'url_image',
    'not_started'::public.page_status
  from jsonb_array_elements(p_pages) as entries(item)
  order by (item ->> 'numero_page')::integer;

  update public.chapter_import_jobs
  set
    status = 'completed',
    processed_pages = total_pages,
    chapter_id = v_chapter_id,
    lease_owner = null,
    lease_expires_at = null,
    finished_at = now(),
    updated_at = now(),
    error_code = null,
    error_message = null
  where id = p_job_id
  returning * into v_job;

  return to_jsonb(v_job);
end;
$_$;

-- FUNCTION get_ai_embedding_stats(text)

CREATE FUNCTION public.get_ai_embedding_stats(p_manga_slug text DEFAULT NULL::text) RETURNS TABLE(id bigint, chapitre_id bigint, chapitre_numero integer, tome_numero integer, numero integer, description jsonb, has_voyage boolean, has_gemini boolean, has_f2llm boolean, has_description boolean, description_model text, description_prompt_version integer, description_generated_at timestamp with time zone)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  select p.id, p.id_chapitre, c.numero, t.numero, p.numero_page, p.description,
    p.embedding_voyage is not null, p.embedding_gemini is not null, p.embedding_f2llm is not null,
    p.description is not null and p.description not in ('null'::jsonb, '""'::jsonb, '{}'::jsonb),
    p.description_model, p.description_prompt_version, p.description_generated_at
  from public.pages p
  join public.chapitres c on c.id = p.id_chapitre
  join public.tomes t on t.id = c.id_tome
  join public.mangas m on m.id = t.manga_id
  where p_manga_slug is null or m.slug = p_manga_slug
  order by t.numero, c.numero, p.numero_page, p.id;
$$;

-- FUNCTION get_ocr_search_performance(interval)

CREATE FUNCTION public.get_ocr_search_performance(p_window interval DEFAULT '24:00:00'::interval) RETURNS TABLE(sample_count bigint, total_p50_ms double precision, total_p95_ms double precision, total_p99_ms double precision, rpc_miss_p50_ms double precision, rpc_miss_p95_ms double precision, rpc_miss_p99_ms double precision, cache_hit_rate double precision, budget_exceeded_rate double precision, error_rate double precision)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  select
    count(*)::bigint,
    percentile_cont(0.50) within group (order by duration_total_ms)::double precision,
    percentile_cont(0.95) within group (order by duration_total_ms)::double precision,
    percentile_cont(0.99) within group (order by duration_total_ms)::double precision,
    percentile_cont(0.50) within group (order by duration_ocr_candidate_rpc_ms)
      filter (where not coalesce(ocr_candidate_cache_hit, false))::double precision,
    percentile_cont(0.95) within group (order by duration_ocr_candidate_rpc_ms)
      filter (where not coalesce(ocr_candidate_cache_hit, false))::double precision,
    percentile_cont(0.99) within group (order by duration_ocr_candidate_rpc_ms)
      filter (where not coalesce(ocr_candidate_cache_hit, false))::double precision,
    coalesce(avg(coalesce(ocr_candidate_cache_hit, false)::integer), 0)::double precision,
    coalesce(avg(coalesce(ocr_budget_exceeded, false)::integer), 0)::double precision,
    coalesce(avg((error is not null)::integer), 0)::double precision
  from public.search_logs
  where search_mode = 'ocr'
    and created_at >= now() - least(greatest(coalesce(p_window, interval '24 hours'), interval '1 minute'), interval '90 days');
$$;

-- FUNCTION get_pending_bubbles(integer, integer)

CREATE FUNCTION public.get_pending_bubbles(page_limit integer, page_offset integer) RETURNS TABLE(id bigint, texte_propose text, total_count bigint)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    WITH pending AS (
        SELECT b.id, b.texte_propose
        FROM public.bulles b
        WHERE b.statut = 'Proposé'
        ORDER BY b.created_at ASC
    )
    SELECT 
        p.id,
        p.texte_propose,
        (SELECT COUNT(*) FROM pending) AS total_count
    FROM pending p
    LIMIT page_limit
    OFFSET page_offset;
END;
$$;

-- FUNCTION get_summary_stats()

CREATE FUNCTION public.get_summary_stats() RETURNS TABLE(total_bulles_validees bigint, total_contributeurs bigint, total_pages_completees bigint)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    SELECT
        (SELECT COUNT(*) FROM public.bulles WHERE statut = 'Validé'),
        (SELECT COUNT(DISTINCT id_user_createur) FROM public.bulles WHERE statut = 'Validé'),
        (SELECT COUNT(*) FROM public.pages WHERE statut = 'completed');
END;
$$;

-- FUNCTION get_top_contributors(integer)

CREATE FUNCTION public.get_top_contributors(limit_count integer) RETURNS TABLE(user_id uuid, username text, bounty bigint)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    SELECT
        b.id_user_createur AS user_id,
        p.username AS username,
        COUNT(b.id) AS bounty
    FROM public.bulles b
    JOIN public.profiles p ON b.id_user_createur = p.id
    WHERE b.statut = 'Validé'
    GROUP BY b.id_user_createur, p.username
    ORDER BY bounty DESC
    LIMIT limit_count;
END;
$$;

-- FUNCTION guard_bubble_content_mutations()

CREATE FUNCTION public.guard_bubble_content_mutations() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_page_status public.page_status;
  v_content_changed boolean;
  v_terminal_changed boolean;
begin
  if tg_op = 'INSERT' then
    select statut
    into v_page_status
    from public.pages
    where id = new.id_page
    for key share;

    if not found then
      raise exception using errcode = 'P0002', message = 'Page introuvable.';
    end if;
    if auth.role() = 'service_role'
       and current_setting('app.admin_create_page', true) = new.id_page::text
       and current_setting('app.admin_create_actor', true) = new.id_user_createur::text
       and new.statut = 'Proposé'::public.statut_bulle
       and new.validated_at is null
       and exists(select 1 from public.profiles
         where id=new.id_user_createur and role='Admin'::public.role_type) then
      return new;
    end if;
    if v_page_status not in (
      'not_started'::public.page_status,
      'in_progress'::public.page_status
    ) then
      raise exception using errcode = '55000', message = 'Cette page ne peut plus recevoir de bulles.';
    end if;
    return new;
  end if;

  if old.id_page is distinct from new.id_page
     or old.id_user_createur is distinct from new.id_user_createur then
    raise exception using errcode = '42501', message = 'La page et le créateur d’une bulle sont immuables.';
  end if;

  -- The service-only update RPC scopes this exception to one bubble and a DB-checked Admin.
  if auth.role() = 'service_role'
     and current_setting('app.admin_bubble_id', true) = old.id::text
     and exists(select 1 from public.profiles
       where id::text=current_setting('app.admin_bubble_actor', true) and role='Admin'::public.role_type)
     and (to_jsonb(old)-array['x','y','w','h','texte_propose','transcription_provenance','fts'])
       = (to_jsonb(new)-array['x','y','w','h','texte_propose','transcription_provenance','fts']) then
    return new;
  end if;

  -- The checked RPC permits Admin order-only changes on every page.
  -- Moderators retain their existing pending-review exception.
  if auth.role() = 'service_role'
     and nullif(current_setting('app.review_reorder_actor', true), '') is not null
     and (to_jsonb(old) - array['order','fts']) = (to_jsonb(new) - array['order','fts'])
     and exists (
       select 1 from public.profiles
       where id::text = current_setting('app.review_reorder_actor', true)
         and role in ('Admin'::public.role_type, 'Modo'::public.role_type)
     ) then
    select statut into v_page_status from public.pages
    where id = old.id_page for key share;
    if v_page_status = 'pending_review'::public.page_status
       or (current_setting('app.review_reorder_page', true) = old.id_page::text
           and exists(select 1 from public.profiles
             where id::text=current_setting('app.review_reorder_actor', true)
               and role='Admin'::public.role_type)) then
      return new;
    end if;
  end if;

  v_content_changed := row(
    old.x, old.y, old.w, old.h, old.texte_ocr_brut, old.texte_propose, old."order"
  ) is distinct from row(
    new.x, new.y, new.w, new.h, new.texte_ocr_brut, new.texte_propose, new."order"
  );

  v_terminal_changed := row(
    old.x, old.y, old.w, old.h, old.texte_ocr_brut, old.texte_propose,
    old."order", old.statut, old.validated_at, old.commentaire_moderation
  ) is distinct from row(
    new.x, new.y, new.w, new.h, new.texte_ocr_brut, new.texte_propose,
    new."order", new.statut, new.validated_at, new.commentaire_moderation
  );

  if old.statut in (
    'Validé'::public.statut_bulle,
    'Rejeté'::public.statut_bulle
  ) and v_terminal_changed then
    raise exception using errcode = '55000', message = 'Une bulle modérée est immuable.';
  end if;

  if v_content_changed then
    if old.statut is distinct from 'Proposé'::public.statut_bulle
       or new.statut is distinct from old.statut then
      raise exception using errcode = '55000', message = 'Une bulle doit être proposée pour être modifiée.';
    end if;

    select statut
    into v_page_status
    from public.pages
    where id = old.id_page
    for key share;

    if not found then
      raise exception using errcode = 'P0002', message = 'Page introuvable.';
    end if;
    if v_page_status not in (
      'not_started'::public.page_status,
      'in_progress'::public.page_status,
      'pending_review'::public.page_status
    ) then
      raise exception using errcode = '55000', message = 'Le contenu d’une page terminée est immuable.';
    end if;
  end if;

  return new;
end;
$$;

-- FUNCTION guard_bubble_transcription_provenance()

CREATE FUNCTION public.guard_bubble_transcription_provenance() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$ begin
  if auth.role() is distinct from 'service_role' and (
    (tg_op='INSERT' and new.transcription_provenance<>'legacy_unknown') or
    (tg_op='UPDATE' and old.transcription_provenance is distinct from new.transcription_provenance)) then
    raise exception using errcode='42501',message='La provenance est attribuée par le service de transcription.';
  end if;
  return new;
end $$;

-- FUNCTION handle_new_user()

CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
BEGIN
  INSERT INTO public.profiles (id, email, username)
  VALUES (new.id, new.email, split_part(new.email, '@', 1));
  RETURN new;
END;
$$;

-- FUNCTION heartbeat_chapter_import(uuid, text, integer)

CREATE FUNCTION public.heartbeat_chapter_import(p_job_id uuid, p_worker_id text, p_lease_seconds integer DEFAULT 120) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
begin
  if p_lease_seconds not between 30 and 900 then
    raise exception using errcode = '22023', message = 'Durée de bail invalide.';
  end if;

  update public.chapter_import_jobs
  set lease_expires_at = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  where id = p_job_id
    and status = 'processing'
    and lease_owner = p_worker_id;

  if not found then
    raise exception using errcode = '55000', message = 'Le worker ne possède plus cet import.';
  end if;
end;
$$;

-- FUNCTION invalidate_page_description_provenance()

CREATE FUNCTION public.invalidate_page_description_provenance() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
begin
  if new.url_image is distinct from old.url_image
    or ((new.description is distinct from old.description
      or new.embedding_voyage is distinct from old.embedding_voyage
      or new.embedding_gemini is distinct from old.embedding_gemini)
      and (new.description_generated_at is not distinct from old.description_generated_at
        or new.description is null or new.embedding_voyage is null
        or new.embedding_gemini is null)) then
    new.description_model := null;
    new.description_prompt_version := null;
    new.description_generated_at := null;
  end if;
  return new;
end;
$$;

-- FUNCTION is_admin()

CREATE FUNCTION public.is_admin() RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 
    FROM public.profiles 
    WHERE id = auth.uid() 
    AND role = 'Admin'
  );
END;
$$;

-- FUNCTION is_staff()

CREATE FUNCTION public.is_staff() RETURNS boolean
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1 
    FROM public.profiles 
    WHERE id = auth.uid() 
    AND role IN ('Admin', 'Modo')
  );
END;
$$;

-- FUNCTION lease_ocr_batch(uuid, uuid, uuid, bigint)

CREATE FUNCTION public.lease_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint DEFAULT NULL::bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare j public.ocr_batch_jobs%rowtype;
begin
  perform public.ocr_batch_require_actor(p_actor);
  select * into j from public.ocr_batch_jobs where id=p_job and created_by=p_actor for update;
  if not found then raise exception using errcode='P0002',message='Lot introuvable.'; end if;
  if j.status='cancelled' then raise exception using errcode='55000',message='Lot annulé.'; end if;
  if p_fence is not null then
    if j.lease_owner is distinct from p_owner or j.fence<>p_fence or j.lease_until<=clock_timestamp() then
      raise exception using errcode='40001',message='Bail expiré ou remplacé ; reprenez le lot.'; end if;
  elsif j.lease_until>clock_timestamp() and j.lease_owner is distinct from p_owner then
    raise exception using errcode='40001',message='Un autre onglet possède le lot.';
  elsif j.lease_until is null or j.lease_until<=clock_timestamp() or j.lease_owner is distinct from p_owner then
    j.fence=j.fence+1;
  end if;
  update public.ocr_batch_jobs set lease_owner=p_owner,lease_until=clock_timestamp()+interval '90 seconds',fence=j.fence where id=p_job;
  return jsonb_build_object('owner',p_owner,'fence',j.fence);
end $$;

-- FUNCTION mark_chapter_import_source_deleted(uuid)

CREATE FUNCTION public.mark_chapter_import_source_deleted(p_job_id uuid) RETURNS void
    LANGUAGE sql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  update public.chapter_import_jobs
  set source_deleted_at = coalesce(source_deleted_at, now()), updated_at = now()
  where id = p_job_id and status in ('completed', 'failed', 'cancelled');
$$;

-- FUNCTION match_page_embeddings_dinov3(public.vector, integer)

CREATE FUNCTION public.match_page_embeddings_dinov3(query_embedding public.vector, match_count integer DEFAULT 20) RETURNS TABLE(id uuid, id_chapitre uuid, numero_page integer, url_image text, similarity double precision)
    LANGUAGE plpgsql
    AS $$
BEGIN
  RETURN QUERY
  SELECT
    p.id,
    p.id_chapitre,
    p.numero_page,
    p.url_image,
    1 - (p.embedding <=> query_embedding) as similarity
  FROM pages p
  WHERE p.embedding IS NOT NULL
  ORDER BY p.embedding <=> query_embedding
  LIMIT match_count;
END;
$$;

-- FUNCTION match_pages(public.vector, double precision, integer)

CREATE FUNCTION public.match_pages(query_embedding public.vector, match_threshold double precision DEFAULT 0.35, match_count integer DEFAULT 50) RETURNS TABLE(id bigint, url_image text, description jsonb, numero_page integer, chapitre_numero integer, tome_numero integer, id_tome bigint, manga_slug text, similarity double precision)
    LANGUAGE sql STABLE
    AS $$
  select
    p.id,
    p.url_image,
    p.description::jsonb,
    p.numero_page,
    c.numero as chapitre_numero,
    t.numero as tome_numero,
    c.id_tome,
    m.slug as manga_slug,
    1 - (p.embedding_voyage <=> query_embedding) as similarity
  from pages p
  join chapitres c on c.id = p.id_chapitre
  join tomes t on t.id = c.id_tome
  join mangas m on m.id = t.manga_id
  where p.embedding_voyage is not null
    and 1 - (p.embedding_voyage <=> query_embedding) > match_threshold
  order by p.embedding_voyage <=> query_embedding
  limit match_count;
$$;

-- FUNCTION match_pages_f2llm(public.vector, double precision, integer)

CREATE FUNCTION public.match_pages_f2llm(query_embedding public.vector, match_threshold double precision DEFAULT 0.30, match_count integer DEFAULT 50) RETURNS TABLE(id bigint, url_image text, description jsonb, numero_page integer, chapitre_numero integer, tome_numero integer, id_tome bigint, manga_slug text, similarity double precision)
    LANGUAGE sql STABLE
    AS $$
  select
    p.id,
    p.url_image,
    p.description,
    p.numero_page,
    c.numero as chapitre_numero,
    t.numero as tome_numero,
    c.id_tome,
    m.slug as manga_slug,
    1 - (p.embedding_f2llm <=> query_embedding) as similarity
  from public.pages p
  join public.chapitres c on c.id = p.id_chapitre
  join public.tomes t on t.id = c.id_tome
  join public.mangas m on m.id = t.manga_id
  where p.embedding_f2llm is not null
    and 1 - (p.embedding_f2llm <=> query_embedding) > match_threshold
  order by p.embedding_f2llm <=> query_embedding
  limit match_count;
$$;

-- FUNCTION match_pages_gemini(public.halfvec, double precision, integer)

CREATE FUNCTION public.match_pages_gemini(query_embedding public.halfvec, match_threshold double precision DEFAULT 0.30, match_count integer DEFAULT 50) RETURNS TABLE(id bigint, url_image text, description jsonb, numero_page integer, chapitre_numero integer, tome_numero integer, id_tome bigint, manga_slug text, similarity double precision)
    LANGUAGE sql STABLE
    AS $$
  select
    p.id,
    p.url_image,
    p.description::jsonb,
    p.numero_page,
    c.numero as chapitre_numero,
    t.numero as tome_numero,
    c.id_tome,
    m.slug as manga_slug,
    1 - (p.embedding_gemini <=> query_embedding) as similarity
  from pages p
  join chapitres c on c.id = p.id_chapitre
  join tomes t on t.id = c.id_tome
  join mangas m on m.id = t.manga_id
  where p.embedding_gemini is not null
    and 1 - (p.embedding_gemini <=> query_embedding) > match_threshold
  order by p.embedding_gemini <=> query_embedding
  limit match_count;
$$;

-- FUNCTION match_pages_hybrid(public.vector, text, double precision, integer)

CREATE FUNCTION public.match_pages_hybrid(query_embedding public.vector, query_text text, match_threshold double precision, match_count integer) RETURNS TABLE(id bigint, numero_page integer, url_image text, description jsonb, similarity double precision, base_similarity double precision, chapitre_numero integer, tome_numero integer)
    LANGUAGE plpgsql
    AS $_$
declare
  keywords_regex text;
begin
  -- Construction de la Regex (mots > 2 lettres)
  select string_agg(word, '|')
  into keywords_regex
  from (
      select unnest(string_to_array(trim(query_text), ' ')) as word
  ) t
  where length(word) > 2;

  -- Si pas de mots-clés, on rend le regex impossible
  if keywords_regex is null or keywords_regex = '' then
      keywords_regex := '$.^'; 
  end if;

  return query
  select
    p.id,
    p.numero_page,
    p.url_image,
    p.description,
    (
      -- A. Score Vectoriel de base
      (1 - (p.embedding <=> query_embedding)) 
      +
      -- B. LE BOOST (+0.25)
      -- Si un mot-clé est trouvé, on propulse le score.
      (CASE WHEN 
          EXISTS (SELECT 1 FROM bulles b WHERE b.id_page = p.id AND b.texte_propose ~* keywords_regex)
          OR (p.description->>'content' ~* keywords_regex) 
          OR (p.description->'metadata'->>'arc' ~* keywords_regex)
          OR ((p.description->'metadata'->'characters')::text ~* keywords_regex)
      THEN 0.25 ELSE 0 END)
    ) as similarity,
    
    (1 - (p.embedding <=> query_embedding)) as base_similarity,
    c.numero as chapitre_numero,
    t.numero as tome_numero
  from pages p
  join chapitres c on p.id_chapitre = c.id
  join tomes t on c.id_tome = t.id
  -- C. FILTRAGE STRICT
  -- On ne garde que ce qui dépasse le seuil (qui sera fixé haut, ex: 0.78)
  where (
      (1 - (p.embedding <=> query_embedding)) 
      +
      (CASE WHEN 
          EXISTS (SELECT 1 FROM bulles b WHERE b.id_page = p.id AND b.texte_propose ~* keywords_regex)
          OR (p.description->>'content' ~* keywords_regex) 
          OR (p.description->'metadata'->>'arc' ~* keywords_regex)
          OR ((p.description->'metadata'->'characters')::text ~* keywords_regex)
      THEN 0.12 ELSE 0 END)
  ) > match_threshold
  order by similarity desc
  limit match_count;
end;
$_$;

-- FUNCTION match_pages_phash(bit, integer, integer)

CREATE FUNCTION public.match_pages_phash(query_phash bit, max_distance integer, match_count integer) RETURNS TABLE(id bigint, manga_slug text, tome_numero integer, chapitre_numero double precision, numero_page integer, url_image text, description text, distance integer)
    LANGUAGE sql STABLE
    AS $$
  SELECT
    p.id,
    m.slug AS manga_slug,
    t.numero AS tome_numero,
    c.numero AS chapitre_numero,
    p.numero_page,
    p.url_image,
    p.description::text,
    bit_count(p.image_phash # query_phash) AS distance
  FROM pages p
  JOIN chapitres c ON c.id = p.id_chapitre
  JOIN tomes t ON t.id = c.id_tome
  JOIN mangas m ON m.id = t.manga_id
  WHERE 
    p.image_phash IS NOT NULL
    AND bit_count(p.image_phash # query_phash) <= max_distance
  ORDER BY bit_count(p.image_phash # query_phash) ASC
  LIMIT match_count;
$$;

-- FUNCTION match_pages_visual(public.vector, double precision, integer)

CREATE FUNCTION public.match_pages_visual(query_embedding public.vector, match_threshold double precision, match_count integer) RETURNS TABLE(id bigint, page_id integer, similarity double precision, tile_type text, coords jsonb, url_image text, tome_numero integer, chapitre_numero integer, numero_page integer, manga_slug text)
    LANGUAGE plpgsql
    AS $$
BEGIN
  RETURN QUERY
  SELECT
    pp.id,
    pp.page_id,
    (1 - (pp.embedding <=> query_embedding))::float AS similarity,
    pp.tile_type,
    pp.coords,
    p.url_image,
    t.numero AS tome_numero,
    c.numero AS chapitre_numero,
    p.numero_page,
    m.slug AS manga_slug
  FROM public.page_visual_embeddings pp
  JOIN public.pages p ON p.id = pp.page_id
  JOIN public.chapitres c ON c.id = p.id_chapitre
  JOIN public.tomes t ON t.id = c.id_tome
  JOIN public.mangas m ON m.id = t.manga_id
  WHERE 1 - (pp.embedding <=> query_embedding) > match_threshold
  ORDER BY pp.embedding <=> query_embedding
  LIMIT match_count;
END;
$$;

-- FUNCTION match_phash(text, double precision)

CREATE FUNCTION public.match_phash(query_phash text, threshold double precision DEFAULT 0.95) RETURNS TABLE(id uuid, id_chapitre uuid, numero_page integer, url_image text, phash text, similarity double precision)
    LANGUAGE plpgsql
    AS $$
BEGIN
  RETURN QUERY
  SELECT
    p.id,
    p.id_chapitre,
    p.numero_page,
    p.url_image,
    p.phash,
    -- Calculate similarity: 1 - (hamming distance / 64) since phash is usually 64 bits (16 hex chars = 64 bits)
    -- Actually blockhash-js returns a 64-character hex string which means 256 bits, so:
    -- similarity = 1 - (num_differing_bits / 256)
    1.0 - (
      LENGTH(REGEXP_REPLACE(
        LPAD(CAST(CAST(('x' || p.phash) AS BIT(256)) # CAST(('x' || query_phash) AS BIT(256)) AS TEXT), 256, '0'),
        '0', '', 'g'
      ))::float / 256.0
    ) AS similarity
  FROM pages p
  WHERE p.phash IS NOT NULL
  HAVING 1.0 - (
      LENGTH(REGEXP_REPLACE(
        LPAD(CAST(CAST(('x' || p.phash) AS BIT(256)) # CAST(('x' || query_phash) AS BIT(256)) AS TEXT), 256, '0'),
        '0', '', 'g'
      ))::float / 256.0
    ) >= threshold
  ORDER BY similarity DESC;
END;
$$;

-- FUNCTION moderate_proposed_bubble(uuid, bigint, text, text)

CREATE FUNCTION public.moderate_proposed_bubble(p_actor_id uuid, p_bubble_id bigint, p_decision text, p_comment text DEFAULT NULL::text) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_actor_role public.role_type;
  v_before public.bulles%rowtype;
  v_after public.bulles%rowtype;
begin
  select role into v_actor_role
  from public.profiles
  where id = p_actor_id;

  if not found or v_actor_role not in ('Admin'::public.role_type, 'Modo'::public.role_type) then
    raise exception using errcode = '42501', message = 'Droits de modération insuffisants.';
  end if;
  if p_decision not in ('validate', 'reject') then
    raise exception using errcode = '22023', message = 'Décision de modération invalide.';
  end if;

  select * into v_before
  from public.bulles
  where id = p_bubble_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Bulle introuvable.';
  end if;
  if v_before.statut is distinct from 'Proposé'::public.statut_bulle then
    raise exception using errcode = '55000', message = 'Cette bulle a déjà été modérée.';
  end if;

  update public.bulles
  set
    statut = case
      when p_decision = 'validate' then 'Validé'::public.statut_bulle
      else 'Rejeté'::public.statut_bulle
    end,
    validated_at = case when p_decision = 'validate' then now() else null end,
    commentaire_moderation = case when p_decision = 'reject' then p_comment else null end
  where id = p_bubble_id
  returning * into v_after;

  return jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_after));
end;
$$;

-- FUNCTION normalize_ocr_search_text(text)

CREATE FUNCTION public.normalize_ocr_search_text(p_value text) RETURNS text
    LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
    SET search_path TO 'pg_catalog'
    AS $$
  select trim(
    regexp_replace(
      regexp_replace(
        translate(
          replace(replace(lower(p_value), 'œ', 'oe'), 'æ', 'ae'),
          'àáâäãåçèéêëìíîïñòóôöõùúûüýÿ',
          'aaaaaaceeeeiiiinooooouuuuyy'
        ),
        '[^a-z0-9]+',
        ' ',
        'g'
      ),
      '[[:space:]]+',
      ' ',
      'g'
    )
  );
$$;

-- FUNCTION ocr_batch_baseline(bigint)

CREATE FUNCTION public.ocr_batch_baseline(p_page bigint) RETURNS jsonb
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'id_page',id_page,'id_user_createur',id_user_createur,
    'x',x,'y',y,'w',w,'h',h,'texte_propose',texte_propose,'texte_ocr_brut',texte_ocr_brut,
    'order',"order",'statut',statut,'validated_at',validated_at,'commentaire_moderation',commentaire_moderation,
    'transcription_provenance',transcription_provenance) order by id),'[]'::jsonb)
  from public.bulles where id_page=p_page;
$$;

-- FUNCTION ocr_batch_require_actor(uuid)

CREATE FUNCTION public.ocr_batch_require_actor(p_actor uuid) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
begin
  if not exists(select 1 from public.profiles where id=p_actor and role='Admin'::public.role_type) then
    raise exception using errcode='42501',message='Le lot OCR est réservé aux administrateurs.';
  end if;
end $$;

-- FUNCTION queue_chapter_import(uuid, uuid)

CREATE FUNCTION public.queue_chapter_import(p_job_id uuid, p_actor_id uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_job public.chapter_import_jobs%rowtype;
begin
  select * into v_job
  from public.chapter_import_jobs
  where id = p_job_id
    and created_by = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Import introuvable.';
  end if;
  if v_job.status = 'receiving' then
    update public.chapter_import_jobs
    set status = 'queued', next_attempt_at = now(), updated_at = now(), error_code = null, error_message = null
    where id = p_job_id
    returning * into v_job;
  elsif v_job.status not in ('queued', 'processing', 'completed') then
    raise exception using errcode = '55000', message = 'Cet import ne peut plus être mis en file.';
  end if;

  return to_jsonb(v_job);
end;
$$;

-- FUNCTION read_ocr_batch(uuid, uuid)

CREATE FUNCTION public.read_ocr_batch(p_actor uuid, p_job uuid) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $_$
declare j public.ocr_batch_jobs%rowtype; result jsonb; k text; rows jsonb;
begin
  perform public.ocr_batch_require_actor(p_actor);
  select * into j from public.ocr_batch_jobs where id=p_job and created_by=p_actor;
  if not found then raise exception using errcode='P0002',message='Lot introuvable.'; end if;
  result=jsonb_build_object('job',j.payload||jsonb_build_object('id',j.id,'status',j.status,'revision',j.revision,
    'fence',j.fence,'leaseOwner',j.lease_owner,'leaseUntil',j.lease_until));
  foreach k in array array['pages','regions','tasks','attempts','predictions','decisions'] loop
    if k='pages' then
      select coalesce(jsonb_agg(b.payload||jsonb_build_object('moderationStatus',p.statut) order by b.source_page_id),'[]'::jsonb)
      into rows from public.ocr_batch_pages b join public.pages p on p.id=b.source_page_id where b.job_id=p_job;
    else
      execute format('select coalesce(jsonb_agg(payload order by id),''[]''::jsonb) from public.ocr_batch_%I where job_id=$1',k)
        into rows using p_job;
    end if;
    result=result||jsonb_build_object(k,rows);
  end loop;
  return result;
end $_$;

-- FUNCTION reap_stale_chapter_imports(integer)

CREATE FUNCTION public.reap_stale_chapter_imports(p_limit integer DEFAULT 25) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_reaped integer;
begin
  if p_limit not between 1 and 100 then
    raise exception using errcode = '22023', message = 'Limite de nettoyage invalide.';
  end if;

  with stale_jobs as (
    select id
    from public.chapter_import_jobs
    where
      (status = 'receiving' and expires_at < now())
      or (
        status = 'processing'
        and lease_expires_at < now()
        and attempt_count >= max_attempts
      )
    order by coalesce(lease_expires_at, expires_at), created_at
    for update skip locked
    limit p_limit
  ), reaped as (
    update public.chapter_import_jobs as jobs
    set
      status = 'failed',
      lease_owner = null,
      lease_expires_at = null,
      error_code = case
        when jobs.status = 'receiving' then 'RECEPTION_EXPIRED'
        else 'IMPORT_ATTEMPTS_EXHAUSTED'
      end,
      error_message = case
        when jobs.status = 'receiving' then 'La réception de l’archive a expiré avant sa mise en file.'
        else 'Le worker a épuisé ses tentatives avant de terminer l’import.'
      end,
      finished_at = now(),
      updated_at = now()
    from stale_jobs
    where jobs.id = stale_jobs.id
    returning jobs.id
  )
  select count(*) into v_reaped from reaped;

  return v_reaped;
end;
$$;

-- FUNCTION remember_published_bubble()

CREATE FUNCTION public.remember_published_bubble() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
begin new.published_bubble_id=new.bubble_id; return new; end $$;

-- FUNCTION reorder_bubbles(jsonb)

CREATE FUNCTION public.reorder_bubbles(bubbles_data jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    AS $$
DECLARE
  item jsonb;
BEGIN
  -- On boucle sur chaque élément envoyé par le frontend
  FOR item IN SELECT * FROM jsonb_array_elements(bubbles_data)
  LOOP
    UPDATE bulles
    -- On met à jour la position
    SET "order" = (item->>'order')::INTEGER
    -- POINT CRITIQUE : On force le cast de l'ID en BIGINT (et non UUID)
    WHERE id = (item->>'id')::BIGINT;
  END LOOP;
END;
$$;

-- FUNCTION reorder_page_bubbles(bigint, uuid, jsonb)

CREATE FUNCTION public.reorder_page_bubbles(p_page_id bigint, p_actor_id uuid, p_bubbles jsonb) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $_$
declare
  v_actor_role public.role_type;
  v_page_status public.page_status;
  v_input_count integer;
  v_page_count integer;
  v_distinct_ids integer;
  v_distinct_orders integer;
  v_min_order integer;
  v_max_order integer;
  v_updated_count integer;
  v_previous_actor text;
  v_previous_page text;
  v_before jsonb;
begin
  if p_page_id is null or p_page_id < 1 or p_actor_id is null then
    raise exception using errcode = '22023', message = 'Page et acteur requis.';
  end if;

  if p_bubbles is null or jsonb_typeof(p_bubbles) <> 'array' then
    raise exception using errcode = '22023', message = 'Liste de bulles invalide.';
  end if;

  v_input_count := jsonb_array_length(p_bubbles);
  if v_input_count < 1 or v_input_count > 2000 then
    raise exception using errcode = '22023', message = 'Nombre de bulles invalide.';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_bubbles) as entries(item)
    where jsonb_typeof(item) <> 'object'
       or not (item ? 'id')
       or not (item ? 'order')
       or (select count(*) from jsonb_object_keys(item)) <> 2
       or (item ->> 'id') !~ '^[1-9][0-9]*$'
       or (item ->> 'order') !~ '^[1-9][0-9]*$'
  ) then
    raise exception using errcode = '22023', message = 'Entrée de réordonnancement invalide.';
  end if;

  begin
    with input as (
      select
        (item ->> 'id')::bigint as id,
        (item ->> 'order')::integer as bubble_order
      from jsonb_array_elements(p_bubbles) as entries(item)
    )
    select
      count(distinct id),
      count(distinct bubble_order),
      min(bubble_order),
      max(bubble_order)
    into v_distinct_ids, v_distinct_orders, v_min_order, v_max_order
    from input;
  exception when numeric_value_out_of_range then
    raise exception using errcode = '22023', message = 'Identifiant ou ordre hors limite.';
  end;

  if v_distinct_ids <> v_input_count
     or v_distinct_orders <> v_input_count
     or v_min_order <> 1
     or v_max_order <> v_input_count then
    raise exception using errcode = '22023', message = 'Identifiants et positions doivent être uniques et contigus.';
  end if;

  select statut
  into v_page_status
  from public.pages
  where id = p_page_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Page introuvable.';
  end if;

  select role
  into v_actor_role
  from public.profiles
  where id = p_actor_id;

  if not found then
    raise exception using errcode = '42501', message = 'Profil utilisateur introuvable.';
  end if;

  if v_actor_role <> 'Admin'::public.role_type
     and v_page_status not in ('not_started'::public.page_status, 'in_progress'::public.page_status)
     and not (v_page_status = 'pending_review'::public.page_status
              and v_actor_role in ('Admin'::public.role_type, 'Modo'::public.role_type)) then
    raise exception using errcode = '42501', message = 'Cette page ne peut plus être réordonnée.';
  end if;

  perform id
  from public.bulles
  where id_page = p_page_id
  order by id
  for update;

  select count(*)
  into v_page_count
  from public.bulles
  where id_page = p_page_id;

  if v_page_count <> v_input_count then
    raise exception using errcode = '22023', message = 'La liste doit contenir toutes les bulles de la page.';
  end if;

  if exists (
    with input as (
      select (item ->> 'id')::bigint as id
      from jsonb_array_elements(p_bubbles) as entries(item)
    )
    select 1
    from input
    left join public.bulles as bubble
      on bubble.id = input.id
     and bubble.id_page = p_page_id
    where bubble.id is null
  ) then
    raise exception using errcode = '22023', message = 'Toutes les bulles doivent appartenir à la même page.';
  end if;

  if v_actor_role not in ('Admin'::public.role_type, 'Modo'::public.role_type)
     and exists (
       select 1
       from public.bulles
       where id_page = p_page_id
         and (
           id_user_createur <> p_actor_id
           or statut <> 'Proposé'::public.statut_bulle
         )
     ) then
    raise exception using errcode = '42501', message = 'Vous ne pouvez réordonner que vos propres bulles non modérées.';
  end if;

  if v_actor_role = 'Admin'::public.role_type then
    select jsonb_agg(to_jsonb(bubble)) into v_before
    from public.bulles bubble where id_page=p_page_id;
  end if;

  -- Only this service-only, authorized RPC may reorder moderated bubbles.
  v_previous_actor := current_setting('app.review_reorder_actor', true);
  v_previous_page := current_setting('app.review_reorder_page', true);
  perform set_config('app.review_reorder_actor', p_actor_id::text, true);
  perform set_config('app.review_reorder_page', p_page_id::text, true);

  with input as (
    select
      (item ->> 'id')::bigint as id,
      (item ->> 'order')::integer as bubble_order
    from jsonb_array_elements(p_bubbles) as entries(item)
  )
  update public.bulles as bubble
  set "order" = input.bubble_order
  from input
  where bubble.id = input.id
    and bubble.id_page = p_page_id;

  get diagnostics v_updated_count = row_count;
  perform set_config('app.review_reorder_actor', coalesce(v_previous_actor, ''), true);
  perform set_config('app.review_reorder_page', coalesce(v_previous_page, ''), true);

  if v_updated_count <> v_page_count then
    raise exception using errcode = '40001', message = 'Le réordonnancement concurrent doit être réessayé.';
  end if;
  if v_actor_role = 'Admin'::public.role_type then
    insert into public.admin_bubble_audit(actor_id,bubble_id,page_id,operation,before_data,after_data)
    select p_actor_id,bubble.id,p_page_id,'reorder',entry.before_data,to_jsonb(bubble)
    from jsonb_array_elements(v_before) entry(before_data)
    join public.bulles bubble on bubble.id=(entry.before_data->>'id')::bigint
    where (entry.before_data->>'order')::integer is distinct from bubble."order";
  end if;
end;
$_$;

-- COMMENT FUNCTION reorder_page_bubbles(p_page_id bigint, p_actor_id uuid, p_bubbles jsonb)

COMMENT ON FUNCTION public.reorder_page_bubbles(p_page_id bigint, p_actor_id uuid, p_bubbles jsonb) IS 'Atomically validates page state, ownership, membership and a complete contiguous order before updating.';

-- FUNCTION save_ocr_batch(uuid, uuid, uuid, bigint, integer, jsonb, jsonb, uuid, text, text)

CREATE FUNCTION public.save_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint, p_revision integer, p_payload jsonb, p_patch jsonb, p_operation uuid, p_hash text, p_type text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare j public.ocr_batch_jobs%rowtype; k text; item jsonb; stored_hash text;
begin
  perform public.ocr_batch_require_actor(p_actor);
  select * into j from public.ocr_batch_jobs where id=p_job and created_by=p_actor for update;
  if not found then raise exception using errcode='P0002',message='Lot introuvable.'; end if;
  select request_hash into stored_hash from public.ocr_batch_events where job_id=p_job and operation_key=p_operation;
  if found then
    if stored_hash<>p_hash then raise exception using errcode='22000',message='Clé déjà utilisée pour une autre action.'; end if;
    return;
  end if;
  if j.status='cancelled' or j.fence<>p_fence or j.lease_owner is distinct from p_owner
    or j.lease_until<=clock_timestamp() or j.revision<>p_revision then
    raise exception using errcode='40001',message='Révision ou bail périmé ; rechargez le lot.'; end if;
  if p_payload->'auditSeed' is distinct from j.payload->'auditSeed' then
    raise exception using errcode='22023',message='La graine de contrôle est immuable.'; end if;
  if p_payload->'config' is distinct from j.payload->'config' then
    if p_type<>'review-options'
      or ((p_payload->'config')-'ignoreCase'-'auditRate') is distinct from ((j.payload->'config')-'ignoreCase'-'auditRate')
      or jsonb_typeof(p_payload#>'{config,ignoreCase}') is distinct from 'boolean'
      or jsonb_typeof(p_payload#>'{config,auditRate}') is distinct from 'number'
      or (p_payload#>>'{config,auditRate}')::numeric not between 0 and 1
      or exists(select 1 from public.ocr_batch_pages where job_id=p_job and coalesce((payload->>'applied')::boolean,false)) then
      raise exception using errcode='22023',message='Seules les préférences de vérification sont modifiables avant envoi.';
    end if;
  end if;
  foreach k in array array['pages','regions','tasks','attempts','predictions','decisions'] loop
    for item in select value from jsonb_array_elements(coalesce(p_patch->k,'[]')) loop
      if k='pages' then
        update public.ocr_batch_pages set payload=item where id=(item->>'id')::uuid and job_id=p_job;
        if not found then raise exception using errcode='22023',message='Page étrangère au lot.'; end if;
      elsif k='regions' then
        insert into public.ocr_batch_regions(id,job_id,page_id,payload) values((item->>'id')::uuid,p_job,(item->>'pageId')::uuid,item)
          on conflict(id) do update set payload=excluded.payload where ocr_batch_regions.job_id=p_job and ocr_batch_regions.page_id=excluded.page_id;
      elsif k='tasks' then
        insert into public.ocr_batch_tasks(id,job_id,page_id,region_id,payload) values((item->>'id')::uuid,p_job,(item->>'pageId')::uuid,(item->>'regionId')::uuid,item)
          on conflict(id) do update set payload=excluded.payload where ocr_batch_tasks.job_id=p_job and ocr_batch_tasks.page_id=excluded.page_id and ocr_batch_tasks.region_id is not distinct from excluded.region_id;
      elsif k='attempts' then
        insert into public.ocr_batch_attempts(id,job_id,page_id,region_id,task_id,payload)
          values((item->>'id')::uuid,p_job,(item->>'pageId')::uuid,(item->>'regionId')::uuid,(item->>'taskId')::uuid,item)
          on conflict(id) do update set payload=excluded.payload where ocr_batch_attempts.job_id=p_job and ocr_batch_attempts.task_id=excluded.task_id;
      elsif k='predictions' then
        insert into public.ocr_batch_predictions(id,job_id,page_id,region_id,task_id,attempt_id,payload)
          values((item->>'id')::uuid,p_job,(item->>'pageId')::uuid,(item->>'regionId')::uuid,(item->>'taskId')::uuid,(item->>'attemptId')::uuid,item);
      elsif k='decisions' then
        insert into public.ocr_batch_decisions(id,job_id,page_id,region_id,payload)
          values((item->>'id')::uuid,p_job,(item->>'pageId')::uuid,(item->>'regionId')::uuid,item);
      end if;
      if not found then raise exception using errcode='22023',message='Appartenance invalide.'; end if;
    end loop;
  end loop;
  update public.ocr_batch_jobs set payload=p_payload,status=p_payload->>'status',revision=revision+1,
    fence=case when p_type in ('cancel','pause') then fence+1 else fence end,
    lease_owner=case when p_type in ('cancel','pause') then null else lease_owner end,
    lease_until=case when p_type in ('cancel','pause') then null else lease_until end where id=p_job;
  insert into public.ocr_batch_events(job_id,operation_key,request_hash,actor_id,event_type,revision)
    values(p_job,p_operation,p_hash,p_actor,p_type,p_revision+1);
end $$;

-- FUNCTION search_bulles(text)

CREATE FUNCTION public.search_bulles(search_term text) RETURNS TABLE(id bigint, texte_propose text, page_id bigint, numero_page integer, chapitre_id bigint, numero_chapitre integer, titre_chapitre character varying, tome_id bigint, numero_tome integer, titre_tome character varying)
    LANGUAGE plpgsql
    AS $$
BEGIN
    RETURN QUERY
    SELECT
        b.id,
        b.texte_propose,
        p.id AS page_id,
        p.numero_page,
        c.id AS chapitre_id,
        c.numero AS numero_chapitre,
        c.titre AS titre_chapitre,
        t.id AS tome_id,
        t.numero AS numero_tome,
        t.titre AS titre_tome
    FROM
        public.bulles b
    JOIN
        public.pages p ON b.id_page = p.id
    JOIN
        public.chapitres c ON p.id_chapitre = c.id
    JOIN
        public.tomes t ON c.id_tome = t.id
    WHERE
        b.statut = 'Validé'
        -- LA CORRECTION EST SUR LA LIGNE SUIVANTE :
        AND b.fts @@ websearch_to_tsquery('french', search_term);
END;
$$;

-- FUNCTION search_bulles(text, integer, integer)

CREATE FUNCTION public.search_bulles(search_term text, page_limit integer, page_offset integer) RETURNS TABLE(id bigint, texte_propose text, numero_page integer, chapitre_numero integer, tome_numero integer, url_image text, page_id bigint, x integer, y integer, w integer, h integer, total_count bigint)
    LANGUAGE sql STABLE
    AS $$
  select
    b.id,
    b.texte_propose,
    p.numero_page,
    c.numero as chapitre_numero,
    t.numero as tome_numero,
    p.url_image,
    p.id as page_id,
    b.x,
    b.y,
    b.w,
    b.h,
    count(*) over() as total_count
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

-- FUNCTION search_ocr_page_candidates(jsonb, text, integer, text[], text, integer, integer)

CREATE FUNCTION public.search_ocr_page_candidates(p_terms jsonb, p_manga_slug text DEFAULT NULL::text, p_tome_numero integer DEFAULT NULL::integer, p_characters text[] DEFAULT NULL::text[], p_arc text DEFAULT NULL::text, p_per_term_limit integer DEFAULT 160, p_global_limit integer DEFAULT 600) RETURNS TABLE(page_id bigint, candidate_score double precision, matched_terms integer)
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'extensions'
    AS $$
declare
  v_per_term_limit integer := least(greatest(coalesce(p_per_term_limit, 160), 1), 200);
  v_global_limit integer := least(greatest(coalesce(p_global_limit, 600), 1), 600);
begin
  if p_terms is null or jsonb_typeof(p_terms) <> 'array' then
    raise exception using errcode = '22023', message = 'OCR candidate terms must be an array.';
  end if;

  if jsonb_array_length(p_terms) < 1 or jsonb_array_length(p_terms) > 48 then
    raise exception using errcode = '22023', message = 'OCR candidate term count is out of bounds.';
  end if;

  if p_tome_numero is not null and p_tome_numero < 1 then
    raise exception using errcode = '22023', message = 'Volume number is out of bounds.';
  end if;

  if coalesce(array_length(p_characters, 1), 0) > 32 then
    raise exception using errcode = '22023', message = 'Character filter count is out of bounds.';
  end if;

  if exists (
    select 1
    from jsonb_array_elements(p_terms) as entries(item)
    where jsonb_typeof(item) <> 'object'
       or jsonb_typeof(item -> 'term') <> 'string'
       or jsonb_typeof(item -> 'weight') <> 'number'
       or char_length(public.normalize_ocr_search_text(item ->> 'term')) not between 3 and 80
       or (item ->> 'weight')::double precision <= 0
       or (item ->> 'weight')::double precision > 10
  ) then
    raise exception using errcode = '22023', message = 'OCR candidate term is invalid.';
  end if;

  return query
  with raw_terms as (
    select
      public.normalize_ocr_search_text(item ->> 'term') as term,
      least(greatest((item ->> 'weight')::double precision, 0.05), 10.0) as weight
    from jsonb_array_elements(p_terms) as entries(item)
  ), terms as (
    select raw_terms.term, max(raw_terms.weight) as weight
    from raw_terms
    group by raw_terms.term
  ), per_term_page_matches as (
    select term_matches.page_id, t.term, t.weight, term_matches.similarity
    from terms t
    cross join lateral (
      select page_hits.page_id, max(page_hits.similarity) as similarity
      from (
        select
          b.id_page as page_id,
          case
            when position(' ' || t.term || ' ' in ' ' || b.texte_recherche || ' ') > 0 then 1.0
            else extensions.strict_word_similarity(t.term, b.texte_recherche)::double precision
          end as similarity
        from public.bulles b
        join public.pages p on p.id = b.id_page
        join public.chapitres c on c.id = p.id_chapitre
        join public.tomes v on v.id = c.id_tome
        join public.mangas m on m.id = v.manga_id
        where b.statut = 'Validé'
          and b.texte_recherche <> ''
          and (p_manga_slug is null or m.slug = p_manga_slug)
          and (p_tome_numero is null or v.numero = p_tome_numero)
          and (
            coalesce(array_length(p_characters, 1), 0) = 0
            or (
              jsonb_typeof(p.description #> '{metadata,characters}') = 'array'
              and exists (
                select 1
                from unnest(p_characters) requested(character_name)
                join lateral jsonb_array_elements_text(p.description #> '{metadata,characters}') listed(character_name) on true
                where listed.character_name ilike '%' || requested.character_name || '%'
              )
            )
          )
          and (
            p_arc is null
            or coalesce(p.description #>> '{metadata,arc}', '') ilike '%' || p_arc || '%'
          )
          and (
            (
              char_length(t.term) between 3 and 4
              and position(' ' || t.term || ' ' in ' ' || b.texte_recherche || ' ') > 0
            )
            or (
              char_length(t.term) between 5 and 7
              and t.term operator(extensions.<<%) b.texte_recherche
              and extensions.strict_word_similarity(t.term, b.texte_recherche) >= 0.72
            )
            or (
              char_length(t.term) >= 8
              and t.term operator(extensions.<<%) b.texte_recherche
              and extensions.strict_word_similarity(t.term, b.texte_recherche) >= 0.58
            )
          )
      ) page_hits
      group by page_hits.page_id
      order by max(page_hits.similarity) desc, page_hits.page_id asc
      limit v_per_term_limit
    ) term_matches
  ), scored_pages as (
    select
      matches.page_id,
      sum(matches.weight * matches.similarity)
        + (count(*)::double precision / greatest((select count(*) from terms), 1)) * 0.75 as candidate_score,
      count(*)::integer as matched_terms
    from per_term_page_matches matches
    group by matches.page_id
  )
  select scored.page_id, scored.candidate_score, scored.matched_terms
  from scored_pages scored
  order by scored.candidate_score desc, scored.page_id asc
  limit v_global_limit;
end;
$$;

-- FUNCTION set_llm_prompt_updated_at()

CREATE FUNCTION public.set_llm_prompt_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

-- FUNCTION set_training_updated_at()

CREATE FUNCTION public.set_training_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

-- FUNCTION submit_page_for_review(uuid, bigint)

CREATE FUNCTION public.submit_page_for_review(p_actor_id uuid, p_page_id bigint) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_actor_role public.role_type;
  v_page public.pages%rowtype;
  v_after public.pages%rowtype;
begin
  select role into v_actor_role
  from public.profiles
  where id = p_actor_id;

  if not found or v_actor_role not in ('Admin'::public.role_type, 'Modo'::public.role_type) then
    raise exception using errcode = '42501', message = 'Seul le staff peut soumettre une page.';
  end if;

  select * into v_page
  from public.pages
  where id = p_page_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Page introuvable.';
  end if;
  if v_page.statut not in (
    'not_started'::public.page_status,
    'in_progress'::public.page_status
  ) then
    raise exception using errcode = '55000', message = 'Cette page ne peut pas être soumise.';
  end if;

  update public.pages
  set statut = 'pending_review'::public.page_status
  where id = p_page_id
  returning * into v_after;

  return to_jsonb(v_after);
end;
$$;

-- FUNCTION update_chapter_import_progress(uuid, text, integer, jsonb, integer)

CREATE FUNCTION public.update_chapter_import_progress(p_job_id uuid, p_worker_id text, p_processed_pages integer, p_manifest jsonb, p_lease_seconds integer DEFAULT 120) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_job public.chapter_import_jobs%rowtype;
begin
  select * into v_job
  from public.chapter_import_jobs
  where id = p_job_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Import introuvable.';
  end if;
  if v_job.status <> 'processing'
     or v_job.lease_owner is distinct from p_worker_id
     or v_job.lease_expires_at < now() then
    raise exception using errcode = '55000', message = 'Le bail du worker n’est plus valide.';
  end if;
  if p_processed_pages < 0
     or p_processed_pages > v_job.total_pages
     or jsonb_typeof(p_manifest) <> 'array'
     or jsonb_array_length(p_manifest) <> p_processed_pages then
    raise exception using errcode = '22023', message = 'Progression d’import invalide.';
  end if;

  update public.chapter_import_jobs
  set
    processed_pages = p_processed_pages,
    manifest = p_manifest,
    lease_expires_at = now() + make_interval(secs => p_lease_seconds),
    updated_at = now()
  where id = p_job_id
  returning * into v_job;

  return to_jsonb(v_job);
end;
$$;

-- FUNCTION update_editable_bubble(uuid, bigint, jsonb)

CREATE FUNCTION public.update_editable_bubble(p_actor_id uuid, p_bubble_id bigint, p_patch jsonb) RETURNS jsonb
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
declare
  v_page_id bigint;
  v_page public.pages%rowtype;
  v_before public.bulles%rowtype;
  v_after public.bulles%rowtype;
  v_admin boolean;
begin
  if p_patch is null
     or jsonb_typeof(p_patch) <> 'object'
     or p_patch = '{}'::jsonb
     or exists (
       select 1
       from jsonb_object_keys(p_patch) as keys(key)
       where key not in ('x', 'y', 'w', 'h', 'texte_propose')
     ) then
    raise exception using errcode = '22023', message = 'Modification de bulle invalide.';
  end if;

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
  select exists(select 1 from public.profiles where id=p_actor_id and role='Admin'::public.role_type) into v_admin;
  if not v_admin and v_before.statut is distinct from 'Proposé'::public.statut_bulle then
    raise exception using errcode = '55000', message = 'Une bulle modérée est immuable.';
  end if;
  if not public.can_edit_bubble(p_actor_id, p_bubble_id, v_page_id) then
    if v_page.statut = 'completed'::public.page_status then
      raise exception using errcode = '55000', message = 'Le contenu d’une page terminée est immuable.';
    end if;
    raise exception using errcode = '42501', message = 'Vous ne pouvez pas modifier cette bulle.';
  end if;

  if v_admin then
    perform set_config('app.admin_bubble_actor',p_actor_id::text,true);
    perform set_config('app.admin_bubble_id',p_bubble_id::text,true);
  end if;
  update public.bulles
  set
    transcription_provenance = case when v_admin and (
      (p_patch ? 'texte_propose' and texte_propose is distinct from p_patch->>'texte_propose') or
      (p_patch ? 'x' and x is distinct from (p_patch->>'x')::integer) or
      (p_patch ? 'y' and y is distinct from (p_patch->>'y')::integer) or
      (p_patch ? 'w' and w is distinct from (p_patch->>'w')::integer) or
      (p_patch ? 'h' and h is distinct from (p_patch->>'h')::integer))
      then case when p_patch ? 'texte_propose' then 'human_corrected' else 'legacy_unknown' end
      else transcription_provenance end,
    x = case when p_patch ? 'x' then (p_patch ->> 'x')::integer else x end,
    y = case when p_patch ? 'y' then (p_patch ->> 'y')::integer else y end,
    w = case when p_patch ? 'w' then (p_patch ->> 'w')::integer else w end,
    h = case when p_patch ? 'h' then (p_patch ->> 'h')::integer else h end,
    texte_propose = case
      when p_patch ? 'texte_propose' then p_patch ->> 'texte_propose'
      else texte_propose
    end
  where id = p_bubble_id
  returning * into v_after;

  if v_admin then
    perform set_config('app.admin_bubble_actor','',true);
    perform set_config('app.admin_bubble_id','',true);
    if to_jsonb(v_before) is distinct from to_jsonb(v_after) then
      insert into public.admin_bubble_audit(actor_id,bubble_id,page_id,operation,before_data,after_data)
      values(p_actor_id,p_bubble_id,v_page_id,'update',to_jsonb(v_before),to_jsonb(v_after));
    end if;
  end if;
  return jsonb_build_object('before', to_jsonb(v_before), 'after', to_jsonb(v_after));
exception when invalid_text_representation or numeric_value_out_of_range then
  raise exception using errcode = '22023', message = 'Valeur de bulle invalide.';
end;
$$;



-- TABLE admin_bubble_audit

CREATE TABLE public.admin_bubble_audit (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    actor_id uuid NOT NULL,
    bubble_id bigint NOT NULL,
    page_id bigint NOT NULL,
    operation text NOT NULL,
    before_data jsonb NOT NULL,
    after_data jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT admin_bubble_audit_operation_check CHECK ((operation = ANY (ARRAY['create'::text, 'update'::text, 'delete'::text, 'reorder'::text])))
);

-- TABLE app_settings

CREATE TABLE public.app_settings (
    key text NOT NULL,
    value text NOT NULL,
    updated_at timestamp with time zone DEFAULT now()
);

-- TABLE banned_ips

CREATE TABLE public.banned_ips (
    ip text NOT NULL,
    reason text,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL
);

-- TABLE bubble_history

CREATE TABLE public.bubble_history (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    bubble_id bigint NOT NULL,
    user_id uuid NOT NULL,
    action text NOT NULL,
    old_data jsonb,
    new_data jsonb,
    comment text,
    created_at timestamp with time zone DEFAULT now()
);

-- TABLE bulles

CREATE TABLE public.bulles (
    id bigint NOT NULL,
    id_page bigint NOT NULL,
    id_user_createur uuid NOT NULL,
    x integer NOT NULL,
    y integer NOT NULL,
    w integer NOT NULL,
    h integer NOT NULL,
    texte_ocr_brut text,
    texte_propose text,
    statut public.statut_bulle DEFAULT 'Proposé'::public.statut_bulle,
    created_at timestamp with time zone DEFAULT now(),
    validated_at timestamp with time zone,
    fts tsvector GENERATED ALWAYS AS (to_tsvector('french'::regconfig, texte_propose)) STORED,
    "order" integer,
    commentaire_moderation text,
    texte_recherche text GENERATED ALWAYS AS (public.normalize_ocr_search_text(texte_propose)) STORED,
    transcription_provenance text DEFAULT 'legacy_unknown'::text NOT NULL,
    CONSTRAINT bulles_transcription_provenance_check CHECK ((transcription_provenance = ANY (ARRAY['legacy_unknown'::text, 'consensus_only'::text, 'human_confirmed'::text, 'human_corrected'::text])))
);

-- SEQUENCE bulles_id_seq

ALTER TABLE public.bulles ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.bulles_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

-- TABLE chapitres

CREATE TABLE public.chapitres (
    id bigint NOT NULL,
    id_tome bigint,
    numero integer NOT NULL,
    titre character varying(255),
    created_at timestamp with time zone DEFAULT now()
);

-- SEQUENCE chapitres_id_seq

ALTER TABLE public.chapitres ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.chapitres_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

-- TABLE chapter_import_jobs

CREATE TABLE public.chapter_import_jobs (
    id uuid DEFAULT extensions.gen_random_uuid() NOT NULL,
    idempotency_key text NOT NULL,
    request_hash text NOT NULL,
    created_by uuid NOT NULL,
    tome_id bigint NOT NULL,
    chapter_number integer NOT NULL,
    chapter_title character varying(255) NOT NULL,
    archive_bucket text NOT NULL,
    archive_key text NOT NULL,
    archive_sha256 text NOT NULL,
    archive_bytes bigint NOT NULL,
    status text DEFAULT 'receiving'::text NOT NULL,
    total_entries integer NOT NULL,
    total_pages integer NOT NULL,
    processed_pages integer DEFAULT 0 NOT NULL,
    manifest jsonb DEFAULT '[]'::jsonb NOT NULL,
    attempt_count integer DEFAULT 0 NOT NULL,
    max_attempts integer DEFAULT 5 NOT NULL,
    next_attempt_at timestamp with time zone DEFAULT now() NOT NULL,
    lease_owner text,
    lease_expires_at timestamp with time zone,
    chapter_id bigint,
    error_code text,
    error_message text,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    source_deleted_at timestamp with time zone,
    expires_at timestamp with time zone DEFAULT (now() + '24:00:00'::interval) NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chapter_import_jobs_archive_bucket_check CHECK (((char_length(archive_bucket) >= 1) AND (char_length(archive_bucket) <= 255))),
    CONSTRAINT chapter_import_jobs_archive_bytes_check CHECK (((archive_bytes >= 1) AND (archive_bytes <= 536870912))),
    CONSTRAINT chapter_import_jobs_archive_key_check CHECK ((archive_key ~ '^_chapter-imports/[0-9a-f-]{36}/source\.cbz$'::text)),
    CONSTRAINT chapter_import_jobs_archive_sha256_check CHECK ((archive_sha256 ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT chapter_import_jobs_attempt_count_check CHECK ((attempt_count >= 0)),
    CONSTRAINT chapter_import_jobs_chapter_number_check CHECK (((chapter_number >= 1) AND (chapter_number <= 100000))),
    CONSTRAINT chapter_import_jobs_chapter_title_check CHECK (((char_length(btrim((chapter_title)::text)) >= 1) AND (char_length(btrim((chapter_title)::text)) <= 255))),
    CONSTRAINT chapter_import_jobs_check CHECK (((processed_pages >= 0) AND (processed_pages <= total_pages))),
    CONSTRAINT chapter_import_jobs_error_message_check CHECK (((error_message IS NULL) OR (char_length(error_message) <= 2000))),
    CONSTRAINT chapter_import_jobs_idempotency_key_check CHECK (((char_length(idempotency_key) >= 8) AND (char_length(idempotency_key) <= 128))),
    CONSTRAINT chapter_import_jobs_manifest_check CHECK ((jsonb_typeof(manifest) = 'array'::text)),
    CONSTRAINT chapter_import_jobs_max_attempts_check CHECK (((max_attempts >= 1) AND (max_attempts <= 10))),
    CONSTRAINT chapter_import_jobs_request_hash_check CHECK ((request_hash ~ '^[0-9a-f]{64}$'::text)),
    CONSTRAINT chapter_import_jobs_status_check CHECK ((status = ANY (ARRAY['receiving'::text, 'queued'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'cancelled'::text]))),
    CONSTRAINT chapter_import_jobs_total_entries_check CHECK (((total_entries >= 1) AND (total_entries <= 1000))),
    CONSTRAINT chapter_import_jobs_total_pages_check CHECK (((total_pages >= 1) AND (total_pages <= 500)))
);

-- TABLE llm_prompts

CREATE TABLE public.llm_prompts (
    key text NOT NULL,
    label text NOT NULL,
    category text NOT NULL,
    description text DEFAULT ''::text NOT NULL,
    content text NOT NULL,
    updated_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT llm_prompts_category_check CHECK ((category = ANY (ARRAY['ocr'::text, 'description'::text, 'embedding'::text, 'search'::text, 'import'::text, 'system'::text]))),
    CONSTRAINT llm_prompts_content_length_check CHECK (((length(TRIM(BOTH FROM content)) >= 1) AND (length(TRIM(BOTH FROM content)) <= 20000))),
    CONSTRAINT llm_prompts_key_check CHECK ((key ~ '^[a-z0-9_]{3,64}$'::text)),
    CONSTRAINT llm_prompts_label_length_check CHECK (((length(TRIM(BOTH FROM label)) >= 1) AND (length(TRIM(BOTH FROM label)) <= 120)))
);

-- TABLE mangas

CREATE TABLE public.mangas (
    id bigint NOT NULL,
    slug text NOT NULL,
    titre text NOT NULL,
    description text,
    cover_url text,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    enabled boolean DEFAULT true NOT NULL
);

-- SEQUENCE mangas_id_seq

ALTER TABLE public.mangas ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.mangas_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

-- TABLE model_versions

CREATE TABLE public.model_versions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    training_job_id uuid,
    kind text NOT NULL,
    hf_repo text NOT NULL,
    hf_revision text,
    metrics_json jsonb,
    is_candidate boolean DEFAULT true NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    promoted_at timestamp with time zone,
    notes text,
    CONSTRAINT model_versions_kind_check CHECK ((kind = ANY (ARRAY['surya_bubble_ocr'::text, 'surya_bbox'::text, 'lighton_ocr'::text, 'lighton_bbox'::text, 'trocr'::text, 'ppocrv6_bubble_line'::text])))
);

-- TABLE ocr_batch_attempts

CREATE TABLE public.ocr_batch_attempts (
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    page_id uuid NOT NULL,
    region_id uuid,
    task_id uuid NOT NULL,
    payload jsonb NOT NULL,
    CONSTRAINT ocr_batch_attempts_payload_check CHECK ((octet_length((payload)::text) < 16384))
);

-- TABLE ocr_batch_decisions

CREATE TABLE public.ocr_batch_decisions (
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    page_id uuid NOT NULL,
    region_id uuid NOT NULL,
    payload jsonb NOT NULL,
    CONSTRAINT ocr_batch_decisions_payload_check CHECK ((octet_length((payload)::text) < 65536))
);

-- TABLE ocr_batch_events

CREATE TABLE public.ocr_batch_events (
    id bigint NOT NULL,
    job_id uuid NOT NULL,
    operation_key uuid NOT NULL,
    request_hash text NOT NULL,
    actor_id uuid NOT NULL,
    event_type text NOT NULL,
    revision integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

-- SEQUENCE ocr_batch_events_id_seq

ALTER TABLE public.ocr_batch_events ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.ocr_batch_events_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

-- TABLE ocr_batch_jobs

CREATE TABLE public.ocr_batch_jobs (
    id uuid NOT NULL,
    chapter_id bigint NOT NULL,
    created_by uuid NOT NULL,
    operation_key uuid NOT NULL,
    request_hash text NOT NULL,
    status text NOT NULL,
    revision integer DEFAULT 1 NOT NULL,
    fence bigint DEFAULT 0 NOT NULL,
    lease_owner uuid,
    lease_until timestamp with time zone,
    payload jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ocr_batch_jobs_payload_check CHECK ((octet_length((payload)::text) < 131072)),
    CONSTRAINT ocr_batch_jobs_status_check CHECK ((status = ANY (ARRAY['running'::text, 'paused'::text, 'cancelled'::text])))
);

-- TABLE ocr_batch_pages

CREATE TABLE public.ocr_batch_pages (
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    source_page_id bigint NOT NULL,
    image_ref text NOT NULL,
    baseline jsonb NOT NULL,
    baseline_status public.page_status NOT NULL,
    payload jsonb NOT NULL,
    CONSTRAINT ocr_batch_pages_payload_check CHECK ((octet_length((payload)::text) < 524288))
);

-- TABLE ocr_batch_predictions

CREATE TABLE public.ocr_batch_predictions (
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    page_id uuid NOT NULL,
    region_id uuid,
    task_id uuid NOT NULL,
    attempt_id uuid NOT NULL,
    payload jsonb NOT NULL,
    CONSTRAINT ocr_batch_predictions_payload_check CHECK ((octet_length((payload)::text) < 524288))
);

-- COMMENT TABLE ocr_batch_predictions

COMMENT ON TABLE public.ocr_batch_predictions IS 'Client-reported local evidence, not cryptographic attestation. Retain with publication provenance; never log images or secrets.';

-- TABLE ocr_batch_publications

CREATE TABLE public.ocr_batch_publications (
    job_id uuid NOT NULL,
    page_id uuid NOT NULL,
    region_id uuid NOT NULL,
    bubble_id bigint,
    provenance text NOT NULL,
    published_bubble_id bigint,
    CONSTRAINT ocr_batch_publications_provenance_check CHECK ((provenance = ANY (ARRAY['auto'::text, 'confirmed'::text, 'corrected'::text, 'legacy'::text])))
);

-- TABLE ocr_batch_regions

CREATE TABLE public.ocr_batch_regions (
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    page_id uuid NOT NULL,
    payload jsonb NOT NULL,
    CONSTRAINT ocr_batch_regions_payload_check CHECK ((octet_length((payload)::text) < 262144))
);

-- TABLE ocr_batch_tasks

CREATE TABLE public.ocr_batch_tasks (
    id uuid NOT NULL,
    job_id uuid NOT NULL,
    page_id uuid NOT NULL,
    region_id uuid,
    payload jsonb NOT NULL,
    CONSTRAINT ocr_batch_tasks_payload_check CHECK ((octet_length((payload)::text) < 65536))
);

-- VIEW ocr_human_ground_truth

CREATE VIEW public.ocr_human_ground_truth AS
 SELECT id,
    id_page,
    id_user_createur,
    x,
    y,
    w,
    h,
    texte_ocr_brut,
    texte_propose,
    statut,
    created_at,
    validated_at,
    fts,
    "order",
    commentaire_moderation,
    texte_recherche,
    transcription_provenance
   FROM public.bulles
  WHERE ((statut = 'Validé'::public.statut_bulle) AND (transcription_provenance = ANY (ARRAY['human_confirmed'::text, 'human_corrected'::text])));

-- VIEW ocr_training_bubbles

CREATE VIEW public.ocr_training_bubbles AS
 SELECT id,
    id_page,
    id_user_createur,
    x,
    y,
    w,
    h,
    texte_ocr_brut,
    texte_propose,
    statut,
    created_at,
    validated_at,
    fts,
    "order",
    commentaire_moderation,
    texte_recherche,
    transcription_provenance
   FROM public.bulles b
  WHERE (NOT (EXISTS ( SELECT 1
           FROM public.bulles candidate
          WHERE ((candidate.id_page = b.id_page) AND (candidate.transcription_provenance = 'consensus_only'::text)))));

-- TABLE pages

CREATE TABLE public.pages (
    id bigint NOT NULL,
    id_chapitre bigint,
    numero_page integer NOT NULL,
    url_image text NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    statut public.page_status DEFAULT 'not_started'::public.page_status NOT NULL,
    description jsonb,
    commentaire_moderation text,
    embedding_voyage public.vector(1024),
    embedding_gemini public.halfvec(3072),
    embedding_f2llm public.vector(640),
    description_model text,
    description_prompt_version integer,
    description_generated_at timestamp with time zone
);

-- SEQUENCE pages_id_seq

ALTER TABLE public.pages ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.pages_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

-- TABLE profiles

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    role public.role_type DEFAULT 'User'::public.role_type NOT NULL,
    updated_at timestamp with time zone DEFAULT now(),
    username text,
    email text
);

-- TABLE search_feedback

CREATE TABLE public.search_feedback (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    user_id uuid,
    query text NOT NULL,
    doc_id bigint,
    doc_text text,
    is_relevant boolean NOT NULL,
    model_provider text NOT NULL
);

-- TABLE search_logs

CREATE TABLE public.search_logs (
    id bigint NOT NULL,
    created_at timestamp with time zone DEFAULT now(),
    user_id uuid,
    user_email text,
    raw_query text NOT NULL,
    normalized_query text,
    model_provider text NOT NULL,
    search_mode text NOT NULL,
    manga_slug text,
    filter_characters jsonb,
    filter_arc text,
    filter_tome integer,
    rerank_enabled boolean DEFAULT false,
    voyage_candidates_count integer,
    gemini_candidates_count integer,
    dual_overlap_count integer,
    merged_candidates_count integer,
    final_results_count integer,
    duration_normalization_ms integer,
    duration_voyage_embedding_ms integer,
    duration_gemini_embedding_ms integer,
    duration_voyage_rpc_ms integer,
    duration_gemini_rpc_ms integer,
    duration_merge_ms integer,
    duration_rerank_ms integer,
    duration_total_ms integer,
    top_result_id integer,
    top_result_score numeric,
    error text,
    duration_ocr_candidate_rpc_ms integer,
    duration_ocr_candidate_fetch_ms integer,
    duration_ocr_rank_ms integer,
    ocr_candidate_terms_count integer,
    ocr_candidate_pages_count integer,
    ocr_candidate_cache_hit boolean,
    ocr_budget_exceeded boolean DEFAULT false
);

-- SEQUENCE search_logs_id_seq

ALTER TABLE public.search_logs ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.search_logs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

-- TABLE tomes

CREATE TABLE public.tomes (
    id bigint NOT NULL,
    numero integer NOT NULL,
    titre character varying(255),
    created_at timestamp with time zone DEFAULT now(),
    cover_url text,
    manga_id bigint NOT NULL
);

-- SEQUENCE tomes_id_seq

ALTER TABLE public.tomes ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.tomes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

-- TABLE training_jobs

CREATE TABLE public.training_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    kind text NOT NULL,
    status text DEFAULT 'queued'::text NOT NULL,
    provider text DEFAULT 'local'::text NOT NULL,
    runpod_pod_id text,
    hf_repo text,
    params_json jsonb DEFAULT '{}'::jsonb NOT NULL,
    metrics_json jsonb,
    summary_json jsonb,
    logs_text text,
    logs_url text,
    error_message text,
    created_by uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT training_jobs_kind_check CHECK ((kind = ANY (ARRAY['surya_bubble_ocr'::text, 'surya_bbox'::text, 'lighton_ocr'::text, 'lighton_bbox'::text, 'trocr'::text, 'ppocrv6_bubble_line'::text]))),
    CONSTRAINT training_jobs_status_check CHECK ((status = ANY (ARRAY['queued'::text, 'preparing_dataset'::text, 'dataset_ready'::text, 'starting_gpu'::text, 'running'::text, 'benchmarking'::text, 'uploading'::text, 'completed'::text, 'failed'::text, 'cancelled'::text])))
);

-- CONSTRAINT admin_bubble_audit admin_bubble_audit_pkey

ALTER TABLE ONLY public.admin_bubble_audit
    ADD CONSTRAINT admin_bubble_audit_pkey PRIMARY KEY (id);

-- CONSTRAINT app_settings app_settings_pkey

ALTER TABLE ONLY public.app_settings
    ADD CONSTRAINT app_settings_pkey PRIMARY KEY (key);

-- CONSTRAINT banned_ips banned_ips_pkey

ALTER TABLE ONLY public.banned_ips
    ADD CONSTRAINT banned_ips_pkey PRIMARY KEY (ip);

-- CONSTRAINT bubble_history bubble_history_pkey

ALTER TABLE ONLY public.bubble_history
    ADD CONSTRAINT bubble_history_pkey PRIMARY KEY (id);

-- CHECK CONSTRAINT bulles bulles_geometry_is_positive

ALTER TABLE public.bulles
    ADD CONSTRAINT bulles_geometry_is_positive CHECK (((x >= 0) AND (y >= 0) AND ((w >= 1) AND (w <= 100000)) AND ((h >= 1) AND (h <= 100000)) AND (x <= 100000) AND (y <= 100000))) NOT VALID;

-- COMMENT CONSTRAINT bulles_geometry_is_positive ON bulles

COMMENT ON CONSTRAINT bulles_geometry_is_positive ON public.bulles IS 'Rejects malformed geometry on new writes; image-edge validation remains application-side.';

-- CHECK CONSTRAINT bulles bulles_order_is_bounded

ALTER TABLE public.bulles
    ADD CONSTRAINT bulles_order_is_bounded CHECK ((("order" IS NULL) OR (("order" >= 1) AND ("order" <= 2000)))) NOT VALID;

-- COMMENT CONSTRAINT bulles_order_is_bounded ON bulles

COMMENT ON CONSTRAINT bulles_order_is_bounded ON public.bulles IS 'Caps per-page ordering payloads to the API contract.';

-- CONSTRAINT bulles bulles_pkey

ALTER TABLE ONLY public.bulles
    ADD CONSTRAINT bulles_pkey PRIMARY KEY (id);

-- CHECK CONSTRAINT bulles bulles_text_is_bounded

ALTER TABLE public.bulles
    ADD CONSTRAINT bulles_text_is_bounded CHECK (((texte_propose IS NOT NULL) AND ((char_length(btrim(texte_propose)) >= 1) AND (char_length(btrim(texte_propose)) <= 20000)))) NOT VALID;

-- COMMENT CONSTRAINT bulles_text_is_bounded ON bulles

COMMENT ON CONSTRAINT bulles_text_is_bounded ON public.bulles IS 'Rejects empty and oversized proposed text on new writes.';

-- CONSTRAINT chapitres chapitres_id_tome_numero_key

ALTER TABLE ONLY public.chapitres
    ADD CONSTRAINT chapitres_id_tome_numero_key UNIQUE (id_tome, numero);

-- CONSTRAINT chapitres chapitres_pkey

ALTER TABLE ONLY public.chapitres
    ADD CONSTRAINT chapitres_pkey PRIMARY KEY (id);

-- CONSTRAINT chapter_import_jobs chapter_import_jobs_chapter_id_key

ALTER TABLE ONLY public.chapter_import_jobs
    ADD CONSTRAINT chapter_import_jobs_chapter_id_key UNIQUE (chapter_id);

-- CONSTRAINT chapter_import_jobs chapter_import_jobs_created_by_idempotency_key_key

ALTER TABLE ONLY public.chapter_import_jobs
    ADD CONSTRAINT chapter_import_jobs_created_by_idempotency_key_key UNIQUE (created_by, idempotency_key);

-- CONSTRAINT chapter_import_jobs chapter_import_jobs_pkey

ALTER TABLE ONLY public.chapter_import_jobs
    ADD CONSTRAINT chapter_import_jobs_pkey PRIMARY KEY (id);

-- CONSTRAINT llm_prompts llm_prompts_pkey

ALTER TABLE ONLY public.llm_prompts
    ADD CONSTRAINT llm_prompts_pkey PRIMARY KEY (key);

-- CONSTRAINT mangas mangas_pkey

ALTER TABLE ONLY public.mangas
    ADD CONSTRAINT mangas_pkey PRIMARY KEY (id);

-- CONSTRAINT mangas mangas_slug_key

ALTER TABLE ONLY public.mangas
    ADD CONSTRAINT mangas_slug_key UNIQUE (slug);

-- CONSTRAINT model_versions model_versions_pkey

ALTER TABLE ONLY public.model_versions
    ADD CONSTRAINT model_versions_pkey PRIMARY KEY (id);

-- CONSTRAINT ocr_batch_attempts ocr_batch_attempts_job_id_id_key

ALTER TABLE ONLY public.ocr_batch_attempts
    ADD CONSTRAINT ocr_batch_attempts_job_id_id_key UNIQUE (job_id, id);

-- CONSTRAINT ocr_batch_attempts ocr_batch_attempts_pkey

ALTER TABLE ONLY public.ocr_batch_attempts
    ADD CONSTRAINT ocr_batch_attempts_pkey PRIMARY KEY (id);

-- CONSTRAINT ocr_batch_decisions ocr_batch_decisions_pkey

ALTER TABLE ONLY public.ocr_batch_decisions
    ADD CONSTRAINT ocr_batch_decisions_pkey PRIMARY KEY (id);

-- CONSTRAINT ocr_batch_events ocr_batch_events_job_id_operation_key_key

ALTER TABLE ONLY public.ocr_batch_events
    ADD CONSTRAINT ocr_batch_events_job_id_operation_key_key UNIQUE (job_id, operation_key);

-- CONSTRAINT ocr_batch_events ocr_batch_events_pkey

ALTER TABLE ONLY public.ocr_batch_events
    ADD CONSTRAINT ocr_batch_events_pkey PRIMARY KEY (id);

-- CONSTRAINT ocr_batch_jobs ocr_batch_jobs_created_by_operation_key_key

ALTER TABLE ONLY public.ocr_batch_jobs
    ADD CONSTRAINT ocr_batch_jobs_created_by_operation_key_key UNIQUE (created_by, operation_key);

-- CONSTRAINT ocr_batch_jobs ocr_batch_jobs_pkey

ALTER TABLE ONLY public.ocr_batch_jobs
    ADD CONSTRAINT ocr_batch_jobs_pkey PRIMARY KEY (id);

-- CONSTRAINT ocr_batch_pages ocr_batch_pages_job_id_id_key

ALTER TABLE ONLY public.ocr_batch_pages
    ADD CONSTRAINT ocr_batch_pages_job_id_id_key UNIQUE (job_id, id);

-- CONSTRAINT ocr_batch_pages ocr_batch_pages_job_id_source_page_id_key

ALTER TABLE ONLY public.ocr_batch_pages
    ADD CONSTRAINT ocr_batch_pages_job_id_source_page_id_key UNIQUE (job_id, source_page_id);

-- CONSTRAINT ocr_batch_pages ocr_batch_pages_pkey

ALTER TABLE ONLY public.ocr_batch_pages
    ADD CONSTRAINT ocr_batch_pages_pkey PRIMARY KEY (id);

-- CONSTRAINT ocr_batch_predictions ocr_batch_predictions_attempt_id_key

ALTER TABLE ONLY public.ocr_batch_predictions
    ADD CONSTRAINT ocr_batch_predictions_attempt_id_key UNIQUE (attempt_id);

-- CONSTRAINT ocr_batch_predictions ocr_batch_predictions_pkey

ALTER TABLE ONLY public.ocr_batch_predictions
    ADD CONSTRAINT ocr_batch_predictions_pkey PRIMARY KEY (id);

-- CONSTRAINT ocr_batch_publications ocr_batch_publications_pkey

ALTER TABLE ONLY public.ocr_batch_publications
    ADD CONSTRAINT ocr_batch_publications_pkey PRIMARY KEY (job_id, region_id);

-- CONSTRAINT ocr_batch_regions ocr_batch_regions_job_id_id_key

ALTER TABLE ONLY public.ocr_batch_regions
    ADD CONSTRAINT ocr_batch_regions_job_id_id_key UNIQUE (job_id, id);

-- CONSTRAINT ocr_batch_regions ocr_batch_regions_pkey

ALTER TABLE ONLY public.ocr_batch_regions
    ADD CONSTRAINT ocr_batch_regions_pkey PRIMARY KEY (id);

-- CONSTRAINT ocr_batch_tasks ocr_batch_tasks_job_id_id_key

ALTER TABLE ONLY public.ocr_batch_tasks
    ADD CONSTRAINT ocr_batch_tasks_job_id_id_key UNIQUE (job_id, id);

-- CONSTRAINT ocr_batch_tasks ocr_batch_tasks_pkey

ALTER TABLE ONLY public.ocr_batch_tasks
    ADD CONSTRAINT ocr_batch_tasks_pkey PRIMARY KEY (id);

-- CONSTRAINT pages pages_id_chapitre_numero_page_key

ALTER TABLE ONLY public.pages
    ADD CONSTRAINT pages_id_chapitre_numero_page_key UNIQUE (id_chapitre, numero_page);

-- CONSTRAINT pages pages_pkey

ALTER TABLE ONLY public.pages
    ADD CONSTRAINT pages_pkey PRIMARY KEY (id);

-- CONSTRAINT profiles profiles_email_key

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_email_key UNIQUE (email);

-- CONSTRAINT profiles profiles_pkey

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);

-- CONSTRAINT profiles profiles_username_key

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_username_key UNIQUE (username);

-- CONSTRAINT search_feedback search_feedback_pkey

ALTER TABLE ONLY public.search_feedback
    ADD CONSTRAINT search_feedback_pkey PRIMARY KEY (id);

-- CONSTRAINT search_logs search_logs_pkey

ALTER TABLE ONLY public.search_logs
    ADD CONSTRAINT search_logs_pkey PRIMARY KEY (id);

-- CONSTRAINT tomes tomes_manga_unique

ALTER TABLE ONLY public.tomes
    ADD CONSTRAINT tomes_manga_unique UNIQUE (manga_id, numero);

-- CONSTRAINT tomes tomes_pkey

ALTER TABLE ONLY public.tomes
    ADD CONSTRAINT tomes_pkey PRIMARY KEY (id);

-- CONSTRAINT training_jobs training_jobs_pkey

ALTER TABLE ONLY public.training_jobs
    ADD CONSTRAINT training_jobs_pkey PRIMARY KEY (id);

-- CHECK CONSTRAINT training_jobs training_jobs_provider_check

ALTER TABLE public.training_jobs
    ADD CONSTRAINT training_jobs_provider_check CHECK ((provider = ANY (ARRAY['runpod'::text, 'local'::text]))) NOT VALID;

-- INDEX bulles_fts_idx

CREATE INDEX bulles_fts_idx ON public.bulles USING gin (fts);

-- INDEX chapter_import_jobs_active_chapter_idx

CREATE UNIQUE INDEX chapter_import_jobs_active_chapter_idx ON public.chapter_import_jobs USING btree (tome_id, chapter_number) WHERE (status = ANY (ARRAY['receiving'::text, 'queued'::text, 'processing'::text]));

-- INDEX chapter_import_jobs_cleanup_idx

CREATE INDEX chapter_import_jobs_cleanup_idx ON public.chapter_import_jobs USING btree (finished_at) WHERE ((status = ANY (ARRAY['completed'::text, 'failed'::text])) AND (source_deleted_at IS NULL));

-- INDEX chapter_import_jobs_queue_idx

CREATE INDEX chapter_import_jobs_queue_idx ON public.chapter_import_jobs USING btree (next_attempt_at, created_at) WHERE (status = ANY (ARRAY['queued'::text, 'processing'::text]));

-- INDEX chapter_import_jobs_reaper_idx

CREATE INDEX chapter_import_jobs_reaper_idx ON public.chapter_import_jobs USING btree (expires_at, lease_expires_at) WHERE (status = ANY (ARRAY['receiving'::text, 'processing'::text]));

-- INDEX idx_bubble_history_bubble_id

CREATE INDEX idx_bubble_history_bubble_id ON public.bubble_history USING btree (bubble_id);

-- INDEX idx_bulles_texte_fts

CREATE INDEX idx_bulles_texte_fts ON public.bulles USING gin (to_tsvector('french'::regconfig, texte_propose));

-- INDEX idx_bulles_validated_texte_recherche_trgm

CREATE INDEX idx_bulles_validated_texte_recherche_trgm ON public.bulles USING gin (texte_recherche extensions.gin_trgm_ops) WHERE ((statut = 'Validé'::public.statut_bulle) AND (texte_recherche <> ''::text));

-- INDEX idx_search_logs_created_at

CREATE INDEX idx_search_logs_created_at ON public.search_logs USING btree (created_at DESC);

-- INDEX idx_search_logs_model_provider

CREATE INDEX idx_search_logs_model_provider ON public.search_logs USING btree (model_provider);

-- INDEX idx_search_logs_user_id

CREATE INDEX idx_search_logs_user_id ON public.search_logs USING btree (user_id);

-- INDEX idx_tomes_manga_id

CREATE INDEX idx_tomes_manga_id ON public.tomes USING btree (manga_id);

-- INDEX model_versions_kind_created_at_idx

CREATE INDEX model_versions_kind_created_at_idx ON public.model_versions USING btree (kind, created_at DESC);

-- INDEX model_versions_one_active_per_kind_idx

CREATE UNIQUE INDEX model_versions_one_active_per_kind_idx ON public.model_versions USING btree (kind) WHERE is_active;

-- INDEX ocr_batch_attempt_number

CREATE UNIQUE INDEX ocr_batch_attempt_number ON public.ocr_batch_attempts USING btree (task_id, (((payload ->> 'attempt'::text))::integer));

-- INDEX ocr_batch_attempts_job_id_page_id_idx

CREATE INDEX ocr_batch_attempts_job_id_page_id_idx ON public.ocr_batch_attempts USING btree (job_id, page_id);

-- INDEX ocr_batch_decisions_job_id_page_id_idx

CREATE INDEX ocr_batch_decisions_job_id_page_id_idx ON public.ocr_batch_decisions USING btree (job_id, page_id);

-- INDEX ocr_batch_jobs_open

CREATE INDEX ocr_batch_jobs_open ON public.ocr_batch_jobs USING btree (created_by, created_at DESC) WHERE (status <> 'cancelled'::text);

-- INDEX ocr_batch_predictions_job_id_page_id_idx

CREATE INDEX ocr_batch_predictions_job_id_page_id_idx ON public.ocr_batch_predictions USING btree (job_id, page_id);

-- INDEX ocr_batch_regions_job_id_page_id_idx

CREATE INDEX ocr_batch_regions_job_id_page_id_idx ON public.ocr_batch_regions USING btree (job_id, page_id);

-- INDEX ocr_batch_task_identity

CREATE UNIQUE INDEX ocr_batch_task_identity ON public.ocr_batch_tasks USING btree (job_id, ((payload ->> 'identity'::text)));

-- INDEX ocr_batch_tasks_job_id_page_id_idx

CREATE INDEX ocr_batch_tasks_job_id_page_id_idx ON public.ocr_batch_tasks USING btree (job_id, page_id);

-- INDEX pages_embedding_f2llm_idx

CREATE INDEX pages_embedding_f2llm_idx ON public.pages USING hnsw (embedding_f2llm public.vector_cosine_ops);

-- INDEX pages_embedding_gemini_idx

CREATE INDEX pages_embedding_gemini_idx ON public.pages USING hnsw (embedding_gemini public.halfvec_cosine_ops);

-- INDEX pages_embedding_voyage_idx

CREATE INDEX pages_embedding_voyage_idx ON public.pages USING hnsw (embedding_voyage public.vector_cosine_ops);

-- INDEX training_jobs_created_at_idx

CREATE INDEX training_jobs_created_at_idx ON public.training_jobs USING btree (created_at DESC);

-- INDEX training_jobs_kind_status_idx

CREATE INDEX training_jobs_kind_status_idx ON public.training_jobs USING btree (kind, status);

-- TRIGGER bulles guard_bubble_content_mutations

CREATE TRIGGER guard_bubble_content_mutations BEFORE INSERT OR UPDATE ON public.bulles FOR EACH ROW EXECUTE FUNCTION public.guard_bubble_content_mutations();

-- TRIGGER bulles guard_bubble_transcription_provenance

CREATE TRIGGER guard_bubble_transcription_provenance BEFORE INSERT OR UPDATE ON public.bulles FOR EACH ROW EXECUTE FUNCTION public.guard_bubble_transcription_provenance();

-- TRIGGER pages invalidate_page_description_provenance

CREATE TRIGGER invalidate_page_description_provenance BEFORE UPDATE ON public.pages FOR EACH ROW EXECUTE FUNCTION public.invalidate_page_description_provenance();

-- TRIGGER ocr_batch_publications remember_published_bubble

CREATE TRIGGER remember_published_bubble BEFORE INSERT ON public.ocr_batch_publications FOR EACH ROW EXECUTE FUNCTION public.remember_published_bubble();

-- TRIGGER llm_prompts set_llm_prompts_updated_at

CREATE TRIGGER set_llm_prompts_updated_at BEFORE UPDATE ON public.llm_prompts FOR EACH ROW EXECUTE FUNCTION public.set_llm_prompt_updated_at();

-- TRIGGER training_jobs set_training_jobs_updated_at

CREATE TRIGGER set_training_jobs_updated_at BEFORE UPDATE ON public.training_jobs FOR EACH ROW EXECUTE FUNCTION public.set_training_updated_at();

-- FK CONSTRAINT admin_bubble_audit admin_bubble_audit_actor_id_fkey

ALTER TABLE ONLY public.admin_bubble_audit
    ADD CONSTRAINT admin_bubble_audit_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.profiles(id);

-- FK CONSTRAINT bubble_history bubble_history_bubble_id_fkey

ALTER TABLE ONLY public.bubble_history
    ADD CONSTRAINT bubble_history_bubble_id_fkey FOREIGN KEY (bubble_id) REFERENCES public.bulles(id) ON DELETE CASCADE;

-- FK CONSTRAINT bubble_history bubble_history_user_id_fkey

ALTER TABLE ONLY public.bubble_history
    ADD CONSTRAINT bubble_history_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);

-- FK CONSTRAINT bulles bulles_id_page_fkey

ALTER TABLE ONLY public.bulles
    ADD CONSTRAINT bulles_id_page_fkey FOREIGN KEY (id_page) REFERENCES public.pages(id) ON DELETE CASCADE;

-- FK CONSTRAINT bulles bulles_id_user_createur_fkey

ALTER TABLE ONLY public.bulles
    ADD CONSTRAINT bulles_id_user_createur_fkey FOREIGN KEY (id_user_createur) REFERENCES auth.users(id);

-- FK CONSTRAINT chapitres chapitres_id_tome_fkey

ALTER TABLE ONLY public.chapitres
    ADD CONSTRAINT chapitres_id_tome_fkey FOREIGN KEY (id_tome) REFERENCES public.tomes(id) ON DELETE CASCADE;

-- FK CONSTRAINT chapter_import_jobs chapter_import_jobs_chapter_id_fkey

ALTER TABLE ONLY public.chapter_import_jobs
    ADD CONSTRAINT chapter_import_jobs_chapter_id_fkey FOREIGN KEY (chapter_id) REFERENCES public.chapitres(id) ON DELETE SET NULL;

-- FK CONSTRAINT chapter_import_jobs chapter_import_jobs_created_by_fkey

ALTER TABLE ONLY public.chapter_import_jobs
    ADD CONSTRAINT chapter_import_jobs_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE RESTRICT;

-- FK CONSTRAINT chapter_import_jobs chapter_import_jobs_tome_id_fkey

ALTER TABLE ONLY public.chapter_import_jobs
    ADD CONSTRAINT chapter_import_jobs_tome_id_fkey FOREIGN KEY (tome_id) REFERENCES public.tomes(id) ON DELETE CASCADE;

-- FK CONSTRAINT llm_prompts llm_prompts_updated_by_fkey

ALTER TABLE ONLY public.llm_prompts
    ADD CONSTRAINT llm_prompts_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES auth.users(id) ON DELETE SET NULL;

-- FK CONSTRAINT model_versions model_versions_training_job_id_fkey

ALTER TABLE ONLY public.model_versions
    ADD CONSTRAINT model_versions_training_job_id_fkey FOREIGN KEY (training_job_id) REFERENCES public.training_jobs(id) ON DELETE SET NULL;

-- FK CONSTRAINT ocr_batch_attempts ocr_batch_attempts_job_id_page_id_fkey

ALTER TABLE ONLY public.ocr_batch_attempts
    ADD CONSTRAINT ocr_batch_attempts_job_id_page_id_fkey FOREIGN KEY (job_id, page_id) REFERENCES public.ocr_batch_pages(job_id, id) ON DELETE CASCADE;

-- FK CONSTRAINT ocr_batch_attempts ocr_batch_attempts_job_id_region_id_fkey

ALTER TABLE ONLY public.ocr_batch_attempts
    ADD CONSTRAINT ocr_batch_attempts_job_id_region_id_fkey FOREIGN KEY (job_id, region_id) REFERENCES public.ocr_batch_regions(job_id, id);

-- FK CONSTRAINT ocr_batch_attempts ocr_batch_attempts_job_id_task_id_fkey

ALTER TABLE ONLY public.ocr_batch_attempts
    ADD CONSTRAINT ocr_batch_attempts_job_id_task_id_fkey FOREIGN KEY (job_id, task_id) REFERENCES public.ocr_batch_tasks(job_id, id);

-- FK CONSTRAINT ocr_batch_decisions ocr_batch_decisions_job_id_page_id_fkey

ALTER TABLE ONLY public.ocr_batch_decisions
    ADD CONSTRAINT ocr_batch_decisions_job_id_page_id_fkey FOREIGN KEY (job_id, page_id) REFERENCES public.ocr_batch_pages(job_id, id) ON DELETE CASCADE;

-- FK CONSTRAINT ocr_batch_decisions ocr_batch_decisions_job_id_region_id_fkey

ALTER TABLE ONLY public.ocr_batch_decisions
    ADD CONSTRAINT ocr_batch_decisions_job_id_region_id_fkey FOREIGN KEY (job_id, region_id) REFERENCES public.ocr_batch_regions(job_id, id);

-- FK CONSTRAINT ocr_batch_events ocr_batch_events_actor_id_fkey

ALTER TABLE ONLY public.ocr_batch_events
    ADD CONSTRAINT ocr_batch_events_actor_id_fkey FOREIGN KEY (actor_id) REFERENCES public.profiles(id);

-- FK CONSTRAINT ocr_batch_events ocr_batch_events_job_id_fkey

ALTER TABLE ONLY public.ocr_batch_events
    ADD CONSTRAINT ocr_batch_events_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.ocr_batch_jobs(id) ON DELETE CASCADE;

-- FK CONSTRAINT ocr_batch_jobs ocr_batch_jobs_chapter_id_fkey

ALTER TABLE ONLY public.ocr_batch_jobs
    ADD CONSTRAINT ocr_batch_jobs_chapter_id_fkey FOREIGN KEY (chapter_id) REFERENCES public.chapitres(id);

-- FK CONSTRAINT ocr_batch_jobs ocr_batch_jobs_created_by_fkey

ALTER TABLE ONLY public.ocr_batch_jobs
    ADD CONSTRAINT ocr_batch_jobs_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.profiles(id);

-- FK CONSTRAINT ocr_batch_pages ocr_batch_pages_job_id_fkey

ALTER TABLE ONLY public.ocr_batch_pages
    ADD CONSTRAINT ocr_batch_pages_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.ocr_batch_jobs(id) ON DELETE CASCADE;

-- FK CONSTRAINT ocr_batch_pages ocr_batch_pages_source_page_id_fkey

ALTER TABLE ONLY public.ocr_batch_pages
    ADD CONSTRAINT ocr_batch_pages_source_page_id_fkey FOREIGN KEY (source_page_id) REFERENCES public.pages(id);

-- FK CONSTRAINT ocr_batch_predictions ocr_batch_predictions_job_id_attempt_id_fkey

ALTER TABLE ONLY public.ocr_batch_predictions
    ADD CONSTRAINT ocr_batch_predictions_job_id_attempt_id_fkey FOREIGN KEY (job_id, attempt_id) REFERENCES public.ocr_batch_attempts(job_id, id);

-- FK CONSTRAINT ocr_batch_predictions ocr_batch_predictions_job_id_page_id_fkey

ALTER TABLE ONLY public.ocr_batch_predictions
    ADD CONSTRAINT ocr_batch_predictions_job_id_page_id_fkey FOREIGN KEY (job_id, page_id) REFERENCES public.ocr_batch_pages(job_id, id) ON DELETE CASCADE;

-- FK CONSTRAINT ocr_batch_predictions ocr_batch_predictions_job_id_region_id_fkey

ALTER TABLE ONLY public.ocr_batch_predictions
    ADD CONSTRAINT ocr_batch_predictions_job_id_region_id_fkey FOREIGN KEY (job_id, region_id) REFERENCES public.ocr_batch_regions(job_id, id);

-- FK CONSTRAINT ocr_batch_predictions ocr_batch_predictions_job_id_task_id_fkey

ALTER TABLE ONLY public.ocr_batch_predictions
    ADD CONSTRAINT ocr_batch_predictions_job_id_task_id_fkey FOREIGN KEY (job_id, task_id) REFERENCES public.ocr_batch_tasks(job_id, id);

-- FK CONSTRAINT ocr_batch_publications ocr_batch_publications_bubble_id_fkey

ALTER TABLE ONLY public.ocr_batch_publications
    ADD CONSTRAINT ocr_batch_publications_bubble_id_fkey FOREIGN KEY (bubble_id) REFERENCES public.bulles(id) ON DELETE SET NULL;

-- FK CONSTRAINT ocr_batch_publications ocr_batch_publications_job_id_page_id_fkey

ALTER TABLE ONLY public.ocr_batch_publications
    ADD CONSTRAINT ocr_batch_publications_job_id_page_id_fkey FOREIGN KEY (job_id, page_id) REFERENCES public.ocr_batch_pages(job_id, id);

-- FK CONSTRAINT ocr_batch_publications ocr_batch_publications_job_id_region_id_fkey

ALTER TABLE ONLY public.ocr_batch_publications
    ADD CONSTRAINT ocr_batch_publications_job_id_region_id_fkey FOREIGN KEY (job_id, region_id) REFERENCES public.ocr_batch_regions(job_id, id);

-- FK CONSTRAINT ocr_batch_regions ocr_batch_regions_job_id_page_id_fkey

ALTER TABLE ONLY public.ocr_batch_regions
    ADD CONSTRAINT ocr_batch_regions_job_id_page_id_fkey FOREIGN KEY (job_id, page_id) REFERENCES public.ocr_batch_pages(job_id, id) ON DELETE CASCADE;

-- FK CONSTRAINT ocr_batch_tasks ocr_batch_tasks_job_id_page_id_fkey

ALTER TABLE ONLY public.ocr_batch_tasks
    ADD CONSTRAINT ocr_batch_tasks_job_id_page_id_fkey FOREIGN KEY (job_id, page_id) REFERENCES public.ocr_batch_pages(job_id, id) ON DELETE CASCADE;

-- FK CONSTRAINT ocr_batch_tasks ocr_batch_tasks_job_id_region_id_fkey

ALTER TABLE ONLY public.ocr_batch_tasks
    ADD CONSTRAINT ocr_batch_tasks_job_id_region_id_fkey FOREIGN KEY (job_id, region_id) REFERENCES public.ocr_batch_regions(job_id, id);

-- FK CONSTRAINT pages pages_id_chapitre_fkey

ALTER TABLE ONLY public.pages
    ADD CONSTRAINT pages_id_chapitre_fkey FOREIGN KEY (id_chapitre) REFERENCES public.chapitres(id) ON DELETE CASCADE;

-- FK CONSTRAINT profiles profiles_id_fkey

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT search_feedback search_feedback_user_id_fkey

ALTER TABLE ONLY public.search_feedback
    ADD CONSTRAINT search_feedback_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);

-- FK CONSTRAINT search_logs search_logs_user_id_fkey

ALTER TABLE ONLY public.search_logs
    ADD CONSTRAINT search_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);

-- FK CONSTRAINT tomes tomes_manga_id_fkey

ALTER TABLE ONLY public.tomes
    ADD CONSTRAINT tomes_manga_id_fkey FOREIGN KEY (manga_id) REFERENCES public.mangas(id);

-- FK CONSTRAINT training_jobs training_jobs_created_by_fkey

ALTER TABLE ONLY public.training_jobs
    ADD CONSTRAINT training_jobs_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE SET NULL;

-- POLICY profiles Admin full access

CREATE POLICY "Admin full access" ON public.profiles USING (public.is_admin());

-- POLICY app_settings Admin write access

CREATE POLICY "Admin write access" ON public.app_settings USING (public.is_admin());

-- POLICY search_logs Admins can read search logs

CREATE POLICY "Admins can read search logs" ON public.search_logs FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = auth.uid()) AND (profiles.role = 'Admin'::public.role_type)))));

-- POLICY llm_prompts Admins manage llm prompts

CREATE POLICY "Admins manage llm prompts" ON public.llm_prompts USING (public.is_admin()) WITH CHECK (public.is_admin());

-- POLICY model_versions Admins manage model versions

CREATE POLICY "Admins manage model versions" ON public.model_versions USING (public.is_admin()) WITH CHECK (public.is_admin());

-- POLICY training_jobs Admins manage training jobs

CREATE POLICY "Admins manage training jobs" ON public.training_jobs USING (public.is_admin()) WITH CHECK (public.is_admin());

-- POLICY bubble_history Authenticated insert

CREATE POLICY "Authenticated insert" ON public.bubble_history FOR INSERT WITH CHECK ((auth.role() = 'authenticated'::text));

-- POLICY bulles Authenticated insert

CREATE POLICY "Authenticated insert" ON public.bulles FOR INSERT WITH CHECK (((auth.role() = 'authenticated'::text) AND (auth.uid() = id_user_createur) AND (EXISTS ( SELECT 1
   FROM public.pages
  WHERE ((pages.id = bulles.id_page) AND (pages.statut = ANY (ARRAY['not_started'::public.page_status, 'in_progress'::public.page_status])))))));

-- POLICY bubble_history Enable insert for authenticated users

CREATE POLICY "Enable insert for authenticated users" ON public.bubble_history FOR INSERT WITH CHECK ((auth.role() = 'authenticated'::text));

-- POLICY bubble_history Enable read access for authenticated users

CREATE POLICY "Enable read access for authenticated users" ON public.bubble_history FOR SELECT USING ((auth.role() = 'authenticated'::text));

-- POLICY search_feedback Public insert feedback

CREATE POLICY "Public insert feedback" ON public.search_feedback FOR INSERT WITH CHECK (true);

-- POLICY app_settings Public read access

CREATE POLICY "Public read access" ON public.app_settings FOR SELECT USING (true);

-- POLICY chapitres Public read access

CREATE POLICY "Public read access" ON public.chapitres FOR SELECT USING (true);

-- POLICY mangas Public read access

CREATE POLICY "Public read access" ON public.mangas FOR SELECT USING (true);

-- POLICY profiles Public read access

CREATE POLICY "Public read access" ON public.profiles FOR SELECT USING (true);

-- POLICY tomes Public read access

CREATE POLICY "Public read access" ON public.tomes FOR SELECT USING (true);

-- POLICY search_logs Service role can insert search logs

CREATE POLICY "Service role can insert search logs" ON public.search_logs FOR INSERT WITH CHECK (true);

-- POLICY bulles Staff delete all bubbles

CREATE POLICY "Staff delete all bubbles" ON public.bulles FOR DELETE USING (public.is_staff());

-- POLICY banned_ips Staff full access

CREATE POLICY "Staff full access" ON public.banned_ips USING (public.is_staff());

-- POLICY chapitres Staff full access

CREATE POLICY "Staff full access" ON public.chapitres USING (public.is_staff());

-- POLICY mangas Staff full access

CREATE POLICY "Staff full access" ON public.mangas USING (public.is_staff());

-- POLICY pages Staff full access

CREATE POLICY "Staff full access" ON public.pages USING (public.is_staff());

-- POLICY tomes Staff full access

CREATE POLICY "Staff full access" ON public.tomes USING (public.is_staff());

-- POLICY bubble_history Staff read access

CREATE POLICY "Staff read access" ON public.bubble_history FOR SELECT USING (public.is_staff());

-- POLICY search_feedback Staff read feedback

CREATE POLICY "Staff read feedback" ON public.search_feedback FOR SELECT USING (public.is_staff());

-- POLICY bulles Staff update all bubbles

CREATE POLICY "Staff update all bubbles" ON public.bulles FOR UPDATE USING (public.is_staff());

-- POLICY search_feedback Users can insert their own feedback

CREATE POLICY "Users can insert their own feedback" ON public.search_feedback FOR INSERT TO authenticated WITH CHECK ((auth.uid() = user_id));

-- POLICY search_feedback Users can view their own feedback

CREATE POLICY "Users can view their own feedback" ON public.search_feedback FOR SELECT TO authenticated USING ((auth.uid() = user_id));

-- POLICY bulles Users delete own pending bubbles

CREATE POLICY "Users delete own pending bubbles" ON public.bulles FOR DELETE USING (((auth.uid() = id_user_createur) AND (statut = 'Proposé'::public.statut_bulle) AND (EXISTS ( SELECT 1
   FROM public.pages
  WHERE ((pages.id = bulles.id_page) AND (pages.statut = ANY (ARRAY['not_started'::public.page_status, 'in_progress'::public.page_status])))))));

-- POLICY bubble_history Users read own history

CREATE POLICY "Users read own history" ON public.bubble_history FOR SELECT USING ((auth.uid() = user_id));

-- POLICY bulles Users update own pending bubbles

CREATE POLICY "Users update own pending bubbles" ON public.bulles FOR UPDATE USING (((auth.uid() = id_user_createur) AND (statut = 'Proposé'::public.statut_bulle) AND (EXISTS ( SELECT 1
   FROM public.pages
  WHERE ((pages.id = bulles.id_page) AND (pages.statut = ANY (ARRAY['not_started'::public.page_status, 'in_progress'::public.page_status]))))))) WITH CHECK (((auth.uid() = id_user_createur) AND (statut = 'Proposé'::public.statut_bulle) AND (EXISTS ( SELECT 1
   FROM public.pages
  WHERE ((pages.id = bulles.id_page) AND (pages.statut = ANY (ARRAY['not_started'::public.page_status, 'in_progress'::public.page_status])))))));

-- POLICY profiles Users update own profile

CREATE POLICY "Users update own profile" ON public.profiles FOR UPDATE USING ((auth.uid() = id));

-- ROW SECURITY admin_bubble_audit

ALTER TABLE public.admin_bubble_audit ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY app_settings

ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY banned_ips

ALTER TABLE public.banned_ips ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY bubble_history

ALTER TABLE public.bubble_history ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY bulles

ALTER TABLE public.bulles ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY chapitres

ALTER TABLE public.chapitres ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY chapter_import_jobs

ALTER TABLE public.chapter_import_jobs ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY llm_prompts

ALTER TABLE public.llm_prompts ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY mangas

ALTER TABLE public.mangas ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY model_versions

ALTER TABLE public.model_versions ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY ocr_batch_attempts

ALTER TABLE public.ocr_batch_attempts ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY ocr_batch_decisions

ALTER TABLE public.ocr_batch_decisions ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY ocr_batch_events

ALTER TABLE public.ocr_batch_events ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY ocr_batch_jobs

ALTER TABLE public.ocr_batch_jobs ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY ocr_batch_pages

ALTER TABLE public.ocr_batch_pages ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY ocr_batch_predictions

ALTER TABLE public.ocr_batch_predictions ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY ocr_batch_publications

ALTER TABLE public.ocr_batch_publications ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY ocr_batch_regions

ALTER TABLE public.ocr_batch_regions ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY ocr_batch_tasks

ALTER TABLE public.ocr_batch_tasks ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY pages

ALTER TABLE public.pages ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY profiles

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY search_feedback

ALTER TABLE public.search_feedback ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY search_logs

ALTER TABLE public.search_logs ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY tomes

ALTER TABLE public.tomes ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY training_jobs

ALTER TABLE public.training_jobs ENABLE ROW LEVEL SECURITY;

-- ACL FUNCTION apply_ocr_batch_page(p_actor uuid, p_job uuid, p_page uuid, p_owner uuid, p_fence bigint, p_revision integer, p_operation uuid, p_regions jsonb)

REVOKE ALL ON FUNCTION public.apply_ocr_batch_page(p_actor uuid, p_job uuid, p_page uuid, p_owner uuid, p_fence bigint, p_revision integer, p_operation uuid, p_regions jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.apply_ocr_batch_page(p_actor uuid, p_job uuid, p_page uuid, p_owner uuid, p_fence bigint, p_revision integer, p_operation uuid, p_regions jsonb) TO service_role;

-- ACL FUNCTION approve_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint, p_revision integer, p_operation uuid)

REVOKE ALL ON FUNCTION public.approve_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint, p_revision integer, p_operation uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.approve_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint, p_revision integer, p_operation uuid) TO service_role;

-- ACL FUNCTION begin_chapter_import(p_idempotency_key text, p_request_hash text, p_actor_id uuid, p_tome_id bigint, p_chapter_number integer, p_chapter_title text, p_archive_bucket text, p_archive_sha256 text, p_archive_bytes bigint, p_total_entries integer, p_total_pages integer)

REVOKE ALL ON FUNCTION public.begin_chapter_import(p_idempotency_key text, p_request_hash text, p_actor_id uuid, p_tome_id bigint, p_chapter_number integer, p_chapter_title text, p_archive_bucket text, p_archive_sha256 text, p_archive_bytes bigint, p_total_entries integer, p_total_pages integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.begin_chapter_import(p_idempotency_key text, p_request_hash text, p_actor_id uuid, p_tome_id bigint, p_chapter_number integer, p_chapter_title text, p_archive_bucket text, p_archive_sha256 text, p_archive_bytes bigint, p_total_entries integer, p_total_pages integer) TO service_role;

-- ACL FUNCTION begin_ocr_batch(p_actor uuid, p_chapter bigint, p_operation uuid, p_hash text, p_job jsonb, p_pages jsonb, p_tasks jsonb)

REVOKE ALL ON FUNCTION public.begin_ocr_batch(p_actor uuid, p_chapter bigint, p_operation uuid, p_hash text, p_job jsonb, p_pages jsonb, p_tasks jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.begin_ocr_batch(p_actor uuid, p_chapter bigint, p_operation uuid, p_hash text, p_job jsonb, p_pages jsonb, p_tasks jsonb) TO service_role;

-- ACL FUNCTION can_edit_bubble(p_actor_id uuid, p_bubble_id bigint, p_page_id bigint)

REVOKE ALL ON FUNCTION public.can_edit_bubble(p_actor_id uuid, p_bubble_id bigint, p_page_id bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION public.can_edit_bubble(p_actor_id uuid, p_bubble_id bigint, p_page_id bigint) TO service_role;

-- ACL FUNCTION claim_chapter_import(p_worker_id text, p_lease_seconds integer)

REVOKE ALL ON FUNCTION public.claim_chapter_import(p_worker_id text, p_lease_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.claim_chapter_import(p_worker_id text, p_lease_seconds integer) TO service_role;

-- ACL FUNCTION create_editable_bubble(p_actor_id uuid, p_page_id bigint, p_x integer, p_y integer, p_w integer, p_h integer, p_text text, p_order integer)

REVOKE ALL ON FUNCTION public.create_editable_bubble(p_actor_id uuid, p_page_id bigint, p_x integer, p_y integer, p_w integer, p_h integer, p_text text, p_order integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_editable_bubble(p_actor_id uuid, p_page_id bigint, p_x integer, p_y integer, p_w integer, p_h integer, p_text text, p_order integer) TO service_role;

-- ACL FUNCTION delete_editable_bubble(p_actor_id uuid, p_bubble_id bigint)

REVOKE ALL ON FUNCTION public.delete_editable_bubble(p_actor_id uuid, p_bubble_id bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_editable_bubble(p_actor_id uuid, p_bubble_id bigint) TO service_role;

-- ACL FUNCTION fail_chapter_import(p_job_id uuid, p_worker_id text, p_error_code text, p_error_message text, p_retryable boolean)

REVOKE ALL ON FUNCTION public.fail_chapter_import(p_job_id uuid, p_worker_id text, p_error_code text, p_error_message text, p_retryable boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.fail_chapter_import(p_job_id uuid, p_worker_id text, p_error_code text, p_error_message text, p_retryable boolean) TO service_role;

-- ACL FUNCTION finalize_chapter_import(p_job_id uuid, p_worker_id text, p_pages jsonb)

REVOKE ALL ON FUNCTION public.finalize_chapter_import(p_job_id uuid, p_worker_id text, p_pages jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.finalize_chapter_import(p_job_id uuid, p_worker_id text, p_pages jsonb) TO service_role;

-- ACL FUNCTION get_ai_embedding_stats(p_manga_slug text)

REVOKE ALL ON FUNCTION public.get_ai_embedding_stats(p_manga_slug text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_ai_embedding_stats(p_manga_slug text) TO service_role;

-- ACL FUNCTION get_ocr_search_performance(p_window interval)

REVOKE ALL ON FUNCTION public.get_ocr_search_performance(p_window interval) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_ocr_search_performance(p_window interval) TO service_role;

-- ACL FUNCTION get_pending_bubbles(page_limit integer, page_offset integer)

GRANT ALL ON FUNCTION public.get_pending_bubbles(page_limit integer, page_offset integer) TO anon;
GRANT ALL ON FUNCTION public.get_pending_bubbles(page_limit integer, page_offset integer) TO authenticated;
GRANT ALL ON FUNCTION public.get_pending_bubbles(page_limit integer, page_offset integer) TO service_role;

-- ACL FUNCTION get_summary_stats()

GRANT ALL ON FUNCTION public.get_summary_stats() TO anon;
GRANT ALL ON FUNCTION public.get_summary_stats() TO authenticated;
GRANT ALL ON FUNCTION public.get_summary_stats() TO service_role;

-- ACL FUNCTION get_top_contributors(limit_count integer)

GRANT ALL ON FUNCTION public.get_top_contributors(limit_count integer) TO anon;
GRANT ALL ON FUNCTION public.get_top_contributors(limit_count integer) TO authenticated;
GRANT ALL ON FUNCTION public.get_top_contributors(limit_count integer) TO service_role;

-- ACL FUNCTION guard_bubble_content_mutations()

GRANT ALL ON FUNCTION public.guard_bubble_content_mutations() TO anon;
GRANT ALL ON FUNCTION public.guard_bubble_content_mutations() TO authenticated;
GRANT ALL ON FUNCTION public.guard_bubble_content_mutations() TO service_role;

-- ACL FUNCTION guard_bubble_transcription_provenance()

GRANT ALL ON FUNCTION public.guard_bubble_transcription_provenance() TO anon;
GRANT ALL ON FUNCTION public.guard_bubble_transcription_provenance() TO authenticated;
GRANT ALL ON FUNCTION public.guard_bubble_transcription_provenance() TO service_role;

-- ACL FUNCTION handle_new_user()

GRANT ALL ON FUNCTION public.handle_new_user() TO anon;
GRANT ALL ON FUNCTION public.handle_new_user() TO authenticated;
GRANT ALL ON FUNCTION public.handle_new_user() TO service_role;

-- ACL FUNCTION heartbeat_chapter_import(p_job_id uuid, p_worker_id text, p_lease_seconds integer)

REVOKE ALL ON FUNCTION public.heartbeat_chapter_import(p_job_id uuid, p_worker_id text, p_lease_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.heartbeat_chapter_import(p_job_id uuid, p_worker_id text, p_lease_seconds integer) TO service_role;

-- ACL FUNCTION invalidate_page_description_provenance()

GRANT ALL ON FUNCTION public.invalidate_page_description_provenance() TO anon;
GRANT ALL ON FUNCTION public.invalidate_page_description_provenance() TO authenticated;
GRANT ALL ON FUNCTION public.invalidate_page_description_provenance() TO service_role;

-- ACL FUNCTION is_admin()

GRANT ALL ON FUNCTION public.is_admin() TO anon;
GRANT ALL ON FUNCTION public.is_admin() TO authenticated;
GRANT ALL ON FUNCTION public.is_admin() TO service_role;

-- ACL FUNCTION is_staff()

GRANT ALL ON FUNCTION public.is_staff() TO anon;
GRANT ALL ON FUNCTION public.is_staff() TO authenticated;
GRANT ALL ON FUNCTION public.is_staff() TO service_role;

-- ACL FUNCTION lease_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint)

REVOKE ALL ON FUNCTION public.lease_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION public.lease_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint) TO service_role;

-- ACL FUNCTION mark_chapter_import_source_deleted(p_job_id uuid)

REVOKE ALL ON FUNCTION public.mark_chapter_import_source_deleted(p_job_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.mark_chapter_import_source_deleted(p_job_id uuid) TO service_role;

-- ACL FUNCTION match_page_embeddings_dinov3(query_embedding public.vector, match_count integer)

REVOKE ALL ON FUNCTION public.match_page_embeddings_dinov3(query_embedding public.vector, match_count integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.match_page_embeddings_dinov3(query_embedding public.vector, match_count integer) TO service_role;

-- ACL FUNCTION match_pages(query_embedding public.vector, match_threshold double precision, match_count integer)

REVOKE ALL ON FUNCTION public.match_pages(query_embedding public.vector, match_threshold double precision, match_count integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.match_pages(query_embedding public.vector, match_threshold double precision, match_count integer) TO service_role;

-- ACL FUNCTION match_pages_f2llm(query_embedding public.vector, match_threshold double precision, match_count integer)

REVOKE ALL ON FUNCTION public.match_pages_f2llm(query_embedding public.vector, match_threshold double precision, match_count integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.match_pages_f2llm(query_embedding public.vector, match_threshold double precision, match_count integer) TO service_role;

-- ACL FUNCTION match_pages_gemini(query_embedding public.halfvec, match_threshold double precision, match_count integer)

REVOKE ALL ON FUNCTION public.match_pages_gemini(query_embedding public.halfvec, match_threshold double precision, match_count integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.match_pages_gemini(query_embedding public.halfvec, match_threshold double precision, match_count integer) TO service_role;

-- ACL FUNCTION match_pages_hybrid(query_embedding public.vector, query_text text, match_threshold double precision, match_count integer)

REVOKE ALL ON FUNCTION public.match_pages_hybrid(query_embedding public.vector, query_text text, match_threshold double precision, match_count integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.match_pages_hybrid(query_embedding public.vector, query_text text, match_threshold double precision, match_count integer) TO service_role;

-- ACL FUNCTION match_pages_phash(query_phash bit, max_distance integer, match_count integer)

REVOKE ALL ON FUNCTION public.match_pages_phash(query_phash bit, max_distance integer, match_count integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.match_pages_phash(query_phash bit, max_distance integer, match_count integer) TO service_role;

-- ACL FUNCTION match_pages_visual(query_embedding public.vector, match_threshold double precision, match_count integer)

REVOKE ALL ON FUNCTION public.match_pages_visual(query_embedding public.vector, match_threshold double precision, match_count integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.match_pages_visual(query_embedding public.vector, match_threshold double precision, match_count integer) TO service_role;

-- ACL FUNCTION match_phash(query_phash text, threshold double precision)

REVOKE ALL ON FUNCTION public.match_phash(query_phash text, threshold double precision) FROM PUBLIC;
GRANT ALL ON FUNCTION public.match_phash(query_phash text, threshold double precision) TO service_role;

-- ACL FUNCTION moderate_proposed_bubble(p_actor_id uuid, p_bubble_id bigint, p_decision text, p_comment text)

REVOKE ALL ON FUNCTION public.moderate_proposed_bubble(p_actor_id uuid, p_bubble_id bigint, p_decision text, p_comment text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.moderate_proposed_bubble(p_actor_id uuid, p_bubble_id bigint, p_decision text, p_comment text) TO service_role;

-- ACL FUNCTION normalize_ocr_search_text(p_value text)

GRANT ALL ON FUNCTION public.normalize_ocr_search_text(p_value text) TO anon;
GRANT ALL ON FUNCTION public.normalize_ocr_search_text(p_value text) TO authenticated;
GRANT ALL ON FUNCTION public.normalize_ocr_search_text(p_value text) TO service_role;

-- ACL FUNCTION ocr_batch_baseline(p_page bigint)

REVOKE ALL ON FUNCTION public.ocr_batch_baseline(p_page bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ocr_batch_baseline(p_page bigint) TO service_role;

-- ACL FUNCTION ocr_batch_require_actor(p_actor uuid)

REVOKE ALL ON FUNCTION public.ocr_batch_require_actor(p_actor uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.ocr_batch_require_actor(p_actor uuid) TO service_role;

-- ACL FUNCTION queue_chapter_import(p_job_id uuid, p_actor_id uuid)

REVOKE ALL ON FUNCTION public.queue_chapter_import(p_job_id uuid, p_actor_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.queue_chapter_import(p_job_id uuid, p_actor_id uuid) TO service_role;

-- ACL FUNCTION read_ocr_batch(p_actor uuid, p_job uuid)

REVOKE ALL ON FUNCTION public.read_ocr_batch(p_actor uuid, p_job uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.read_ocr_batch(p_actor uuid, p_job uuid) TO service_role;

-- ACL FUNCTION reap_stale_chapter_imports(p_limit integer)

REVOKE ALL ON FUNCTION public.reap_stale_chapter_imports(p_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reap_stale_chapter_imports(p_limit integer) TO service_role;

-- ACL FUNCTION remember_published_bubble()

GRANT ALL ON FUNCTION public.remember_published_bubble() TO anon;
GRANT ALL ON FUNCTION public.remember_published_bubble() TO authenticated;
GRANT ALL ON FUNCTION public.remember_published_bubble() TO service_role;

-- ACL FUNCTION reorder_bubbles(bubbles_data jsonb)

REVOKE ALL ON FUNCTION public.reorder_bubbles(bubbles_data jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reorder_bubbles(bubbles_data jsonb) TO service_role;

-- ACL FUNCTION reorder_page_bubbles(p_page_id bigint, p_actor_id uuid, p_bubbles jsonb)

REVOKE ALL ON FUNCTION public.reorder_page_bubbles(p_page_id bigint, p_actor_id uuid, p_bubbles jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reorder_page_bubbles(p_page_id bigint, p_actor_id uuid, p_bubbles jsonb) TO service_role;

-- ACL FUNCTION save_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint, p_revision integer, p_payload jsonb, p_patch jsonb, p_operation uuid, p_hash text, p_type text)

REVOKE ALL ON FUNCTION public.save_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint, p_revision integer, p_payload jsonb, p_patch jsonb, p_operation uuid, p_hash text, p_type text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.save_ocr_batch(p_actor uuid, p_job uuid, p_owner uuid, p_fence bigint, p_revision integer, p_payload jsonb, p_patch jsonb, p_operation uuid, p_hash text, p_type text) TO service_role;

-- ACL FUNCTION search_bulles(search_term text)

REVOKE ALL ON FUNCTION public.search_bulles(search_term text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.search_bulles(search_term text) TO service_role;

-- ACL FUNCTION search_bulles(search_term text, page_limit integer, page_offset integer)

REVOKE ALL ON FUNCTION public.search_bulles(search_term text, page_limit integer, page_offset integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.search_bulles(search_term text, page_limit integer, page_offset integer) TO service_role;

-- ACL FUNCTION search_ocr_page_candidates(p_terms jsonb, p_manga_slug text, p_tome_numero integer, p_characters text[], p_arc text, p_per_term_limit integer, p_global_limit integer)

REVOKE ALL ON FUNCTION public.search_ocr_page_candidates(p_terms jsonb, p_manga_slug text, p_tome_numero integer, p_characters text[], p_arc text, p_per_term_limit integer, p_global_limit integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.search_ocr_page_candidates(p_terms jsonb, p_manga_slug text, p_tome_numero integer, p_characters text[], p_arc text, p_per_term_limit integer, p_global_limit integer) TO service_role;

-- ACL FUNCTION set_llm_prompt_updated_at()

GRANT ALL ON FUNCTION public.set_llm_prompt_updated_at() TO anon;
GRANT ALL ON FUNCTION public.set_llm_prompt_updated_at() TO authenticated;
GRANT ALL ON FUNCTION public.set_llm_prompt_updated_at() TO service_role;

-- ACL FUNCTION set_training_updated_at()

GRANT ALL ON FUNCTION public.set_training_updated_at() TO anon;
GRANT ALL ON FUNCTION public.set_training_updated_at() TO authenticated;
GRANT ALL ON FUNCTION public.set_training_updated_at() TO service_role;

-- ACL FUNCTION submit_page_for_review(p_actor_id uuid, p_page_id bigint)

REVOKE ALL ON FUNCTION public.submit_page_for_review(p_actor_id uuid, p_page_id bigint) FROM PUBLIC;
GRANT ALL ON FUNCTION public.submit_page_for_review(p_actor_id uuid, p_page_id bigint) TO service_role;

-- ACL FUNCTION update_chapter_import_progress(p_job_id uuid, p_worker_id text, p_processed_pages integer, p_manifest jsonb, p_lease_seconds integer)

REVOKE ALL ON FUNCTION public.update_chapter_import_progress(p_job_id uuid, p_worker_id text, p_processed_pages integer, p_manifest jsonb, p_lease_seconds integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_chapter_import_progress(p_job_id uuid, p_worker_id text, p_processed_pages integer, p_manifest jsonb, p_lease_seconds integer) TO service_role;

-- ACL FUNCTION update_editable_bubble(p_actor_id uuid, p_bubble_id bigint, p_patch jsonb)

REVOKE ALL ON FUNCTION public.update_editable_bubble(p_actor_id uuid, p_bubble_id bigint, p_patch jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_editable_bubble(p_actor_id uuid, p_bubble_id bigint, p_patch jsonb) TO service_role;

-- ACL TABLE admin_bubble_audit

GRANT ALL ON TABLE public.admin_bubble_audit TO service_role;

-- ACL TABLE app_settings

GRANT ALL ON TABLE public.app_settings TO anon;
GRANT ALL ON TABLE public.app_settings TO authenticated;
GRANT ALL ON TABLE public.app_settings TO service_role;

-- ACL TABLE banned_ips

GRANT ALL ON TABLE public.banned_ips TO anon;
GRANT ALL ON TABLE public.banned_ips TO authenticated;
GRANT ALL ON TABLE public.banned_ips TO service_role;

-- ACL TABLE bubble_history

GRANT ALL ON TABLE public.bubble_history TO anon;
GRANT ALL ON TABLE public.bubble_history TO authenticated;
GRANT ALL ON TABLE public.bubble_history TO service_role;

-- ACL TABLE bulles

GRANT INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE public.bulles TO anon;
GRANT INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE public.bulles TO authenticated;
GRANT ALL ON TABLE public.bulles TO service_role;

-- ACL SEQUENCE bulles_id_seq

GRANT ALL ON SEQUENCE public.bulles_id_seq TO anon;
GRANT ALL ON SEQUENCE public.bulles_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.bulles_id_seq TO service_role;

-- ACL TABLE chapitres

GRANT ALL ON TABLE public.chapitres TO anon;
GRANT ALL ON TABLE public.chapitres TO authenticated;
GRANT ALL ON TABLE public.chapitres TO service_role;

-- ACL SEQUENCE chapitres_id_seq

GRANT ALL ON SEQUENCE public.chapitres_id_seq TO anon;
GRANT ALL ON SEQUENCE public.chapitres_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.chapitres_id_seq TO service_role;

-- ACL TABLE chapter_import_jobs

GRANT ALL ON TABLE public.chapter_import_jobs TO service_role;

-- ACL TABLE llm_prompts

GRANT ALL ON TABLE public.llm_prompts TO anon;
GRANT ALL ON TABLE public.llm_prompts TO authenticated;
GRANT ALL ON TABLE public.llm_prompts TO service_role;

-- ACL TABLE mangas

GRANT ALL ON TABLE public.mangas TO anon;
GRANT ALL ON TABLE public.mangas TO authenticated;
GRANT ALL ON TABLE public.mangas TO service_role;

-- ACL SEQUENCE mangas_id_seq

GRANT ALL ON SEQUENCE public.mangas_id_seq TO anon;
GRANT ALL ON SEQUENCE public.mangas_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.mangas_id_seq TO service_role;

-- ACL TABLE model_versions

GRANT ALL ON TABLE public.model_versions TO anon;
GRANT ALL ON TABLE public.model_versions TO authenticated;
GRANT ALL ON TABLE public.model_versions TO service_role;

-- ACL TABLE ocr_batch_attempts

GRANT ALL ON TABLE public.ocr_batch_attempts TO service_role;

-- ACL TABLE ocr_batch_decisions

GRANT ALL ON TABLE public.ocr_batch_decisions TO service_role;

-- ACL TABLE ocr_batch_events

GRANT ALL ON TABLE public.ocr_batch_events TO service_role;

-- ACL SEQUENCE ocr_batch_events_id_seq

GRANT ALL ON SEQUENCE public.ocr_batch_events_id_seq TO anon;
GRANT ALL ON SEQUENCE public.ocr_batch_events_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.ocr_batch_events_id_seq TO service_role;

-- ACL TABLE ocr_batch_jobs

GRANT ALL ON TABLE public.ocr_batch_jobs TO service_role;

-- ACL TABLE ocr_batch_pages

GRANT ALL ON TABLE public.ocr_batch_pages TO service_role;

-- ACL TABLE ocr_batch_predictions

GRANT ALL ON TABLE public.ocr_batch_predictions TO service_role;

-- ACL TABLE ocr_batch_publications

GRANT ALL ON TABLE public.ocr_batch_publications TO service_role;

-- ACL TABLE ocr_batch_regions

GRANT ALL ON TABLE public.ocr_batch_regions TO service_role;

-- ACL TABLE ocr_batch_tasks

GRANT ALL ON TABLE public.ocr_batch_tasks TO service_role;

-- ACL TABLE ocr_human_ground_truth

GRANT ALL ON TABLE public.ocr_human_ground_truth TO service_role;

-- ACL TABLE ocr_training_bubbles

GRANT ALL ON TABLE public.ocr_training_bubbles TO service_role;

-- ACL TABLE pages

GRANT INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE public.pages TO anon;
GRANT INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE public.pages TO authenticated;
GRANT ALL ON TABLE public.pages TO service_role;

-- ACL SEQUENCE pages_id_seq

GRANT ALL ON SEQUENCE public.pages_id_seq TO anon;
GRANT ALL ON SEQUENCE public.pages_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.pages_id_seq TO service_role;

-- ACL TABLE profiles

GRANT ALL ON TABLE public.profiles TO anon;
GRANT ALL ON TABLE public.profiles TO authenticated;
GRANT ALL ON TABLE public.profiles TO service_role;

-- ACL TABLE search_feedback

GRANT ALL ON TABLE public.search_feedback TO anon;
GRANT ALL ON TABLE public.search_feedback TO authenticated;
GRANT ALL ON TABLE public.search_feedback TO service_role;

-- ACL TABLE search_logs

GRANT ALL ON TABLE public.search_logs TO anon;
GRANT ALL ON TABLE public.search_logs TO authenticated;
GRANT ALL ON TABLE public.search_logs TO service_role;

-- ACL SEQUENCE search_logs_id_seq

GRANT ALL ON SEQUENCE public.search_logs_id_seq TO anon;
GRANT ALL ON SEQUENCE public.search_logs_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.search_logs_id_seq TO service_role;

-- ACL TABLE tomes

GRANT ALL ON TABLE public.tomes TO anon;
GRANT ALL ON TABLE public.tomes TO authenticated;
GRANT ALL ON TABLE public.tomes TO service_role;

-- ACL SEQUENCE tomes_id_seq

GRANT ALL ON SEQUENCE public.tomes_id_seq TO anon;
GRANT ALL ON SEQUENCE public.tomes_id_seq TO authenticated;
GRANT ALL ON SEQUENCE public.tomes_id_seq TO service_role;

-- ACL TABLE training_jobs

GRANT ALL ON TABLE public.training_jobs TO anon;
GRANT ALL ON TABLE public.training_jobs TO authenticated;
GRANT ALL ON TABLE public.training_jobs TO service_role;

-- DEFAULT ACL DEFAULT PRIVILEGES FOR SEQUENCES

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO service_role;

-- DEFAULT ACL DEFAULT PRIVILEGES FOR FUNCTIONS

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON FUNCTIONS TO service_role;

-- DEFAULT ACL DEFAULT PRIVILEGES FOR TABLES

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO service_role;

-- Creates the public profile of each new account.
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

commit;
