-- Admin-only corrections, durable deletion audit and chapter-scoped final validation.
begin;
create table public.admin_bubble_audit(
  id uuid primary key default gen_random_uuid(), actor_id uuid not null references public.profiles(id),
  bubble_id bigint not null, page_id bigint not null, operation text not null check(operation in ('update','delete')),
  before_data jsonb not null, after_data jsonb, created_at timestamptz not null default now()
);
alter table public.admin_bubble_audit enable row level security;
revoke all on public.admin_bubble_audit from public,anon,authenticated;
grant select,insert on public.admin_bubble_audit to service_role;
-- Retain the publication identity when an Admin removes its live annotation.
alter table public.ocr_batch_publications add column published_bubble_id bigint;
update public.ocr_batch_publications set published_bubble_id=bubble_id;
alter table public.ocr_batch_publications alter column bubble_id drop not null;
alter table public.ocr_batch_publications drop constraint ocr_batch_publications_bubble_id_fkey;
alter table public.ocr_batch_publications add foreign key(bubble_id) references public.bulles(id) on delete set null;
create function public.remember_published_bubble() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin new.published_bubble_id=new.bubble_id; return new; end $$;
create trigger remember_published_bubble before insert on public.ocr_batch_publications
  for each row execute function public.remember_published_bubble();


create or replace function public.can_edit_bubble(
  p_actor_id uuid,
  p_bubble_id bigint,
  p_page_id bigint default null
) returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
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
      when actor.role = 'Admin'::public.role_type and target.bubble_id is not null then true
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

create or replace function public.guard_bubble_content_mutations()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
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

  -- Keep text, geometry and moderation status immutable. The exception only
  -- covers an order-only update on a page under review, through the checked RPC.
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
    if v_page_status = 'pending_review'::public.page_status then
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

create or replace function public.update_editable_bubble(
  p_actor_id uuid,
  p_bubble_id bigint,
  p_patch jsonb
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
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
  delete from public.bulles
  where id = p_bubble_id;

  return jsonb_build_object('before', to_jsonb(v_before));
end;
$$;

create or replace function public.apply_ocr_batch_page(p_actor uuid,p_job uuid,p_page uuid,p_owner uuid,p_fence bigint,
  p_revision integer,p_operation uuid,p_regions jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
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
  if (coalesce((j.payload->>'auditFailureDetected')::boolean,false) or exists(select 1 from public.ocr_batch_regions where job_id=p_job and payload#>>'{decision,auditOutcome}'='fail')) and
    (not coalesce((j.payload->>'expandedReview')::boolean,false) or exists(select 1 from public.ocr_batch_regions where job_id=p_job
      and not coalesce((payload->>'retired')::boolean,false) and coalesce(payload#>>'{decision,kind}','') not in ('confirmed','corrected','rejected'))) then
    raise exception using errcode='55000',message='Échec d’audit : revue étendue requise.'; end if;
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

create function public.approve_ocr_batch(p_actor uuid,p_job uuid,p_owner uuid,p_fence bigint,p_revision integer,p_operation uuid)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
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
revoke all on function public.approve_ocr_batch(uuid,uuid,uuid,bigint,integer,uuid) from public,anon,authenticated;
grant execute on function public.approve_ocr_batch(uuid,uuid,uuid,bigint,integer,uuid) to service_role;


commit;