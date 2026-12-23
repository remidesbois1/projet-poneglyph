-- Additive staging schema. Apply only after the existing bubble guards/order/textless migrations.
begin;

create table public.ocr_batch_jobs (
  id uuid primary key, chapter_id bigint not null references public.chapitres(id),
  created_by uuid not null references public.profiles(id), operation_key uuid not null,
  request_hash text not null, status text not null check(status in ('running','paused','cancelled')),
  revision integer not null default 1, fence bigint not null default 0,
  lease_owner uuid, lease_until timestamptz, payload jsonb not null check(octet_length(payload::text)<131072),
  created_at timestamptz not null default now(), unique(created_by,operation_key)
);
create index ocr_batch_jobs_open on public.ocr_batch_jobs(created_by,created_at desc) where status <> 'cancelled';
create table public.ocr_batch_pages (
  id uuid primary key, job_id uuid not null references public.ocr_batch_jobs(id) on delete cascade,
  source_page_id bigint not null references public.pages(id), image_ref text not null,
  baseline jsonb not null, baseline_status public.page_status not null,
  payload jsonb not null check(octet_length(payload::text)<524288),
  unique(job_id,source_page_id), unique(job_id,id)
);
create table public.ocr_batch_regions (
  id uuid primary key, job_id uuid not null, page_id uuid not null,
  payload jsonb not null check(octet_length(payload::text)<262144),
  unique(job_id,id), foreign key(job_id,page_id) references public.ocr_batch_pages(job_id,id) on delete cascade
);
create table public.ocr_batch_tasks (
  id uuid primary key, job_id uuid not null, page_id uuid not null, region_id uuid,
  payload jsonb not null check(octet_length(payload::text)<65536),
  unique(job_id,id), foreign key(job_id,page_id) references public.ocr_batch_pages(job_id,id) on delete cascade,
  foreign key(job_id,region_id) references public.ocr_batch_regions(job_id,id)
);
create unique index ocr_batch_task_identity on public.ocr_batch_tasks(job_id,(payload->>'identity'));
create table public.ocr_batch_attempts (
  id uuid primary key, job_id uuid not null, page_id uuid not null, region_id uuid, task_id uuid not null,
  payload jsonb not null check(octet_length(payload::text)<16384), unique(job_id,id),
  foreign key(job_id,page_id) references public.ocr_batch_pages(job_id,id) on delete cascade,
  foreign key(job_id,region_id) references public.ocr_batch_regions(job_id,id),
  foreign key(job_id,task_id) references public.ocr_batch_tasks(job_id,id)
);
create unique index ocr_batch_attempt_number on public.ocr_batch_attempts(task_id,((payload->>'attempt')::integer));
create table public.ocr_batch_predictions (
  id uuid primary key, job_id uuid not null, page_id uuid not null, region_id uuid, task_id uuid not null, attempt_id uuid not null,
  payload jsonb not null check(octet_length(payload::text)<524288), unique(attempt_id),
  foreign key(job_id,page_id) references public.ocr_batch_pages(job_id,id) on delete cascade,
  foreign key(job_id,region_id) references public.ocr_batch_regions(job_id,id),
  foreign key(job_id,task_id) references public.ocr_batch_tasks(job_id,id),
  foreign key(job_id,attempt_id) references public.ocr_batch_attempts(job_id,id)
);
create table public.ocr_batch_decisions (
  id uuid primary key, job_id uuid not null, page_id uuid not null, region_id uuid not null,
  payload jsonb not null check(octet_length(payload::text)<65536),
  foreign key(job_id,page_id) references public.ocr_batch_pages(job_id,id) on delete cascade,
  foreign key(job_id,region_id) references public.ocr_batch_regions(job_id,id)
);
create table public.ocr_batch_events (
  id bigint generated always as identity primary key, job_id uuid not null references public.ocr_batch_jobs(id) on delete cascade,
  operation_key uuid not null, request_hash text not null, actor_id uuid not null references public.profiles(id),
  event_type text not null, revision integer not null, created_at timestamptz not null default now(), unique(job_id,operation_key)
);
create table public.ocr_batch_publications (
  job_id uuid not null, page_id uuid not null, region_id uuid not null, bubble_id bigint not null references public.bulles(id),
  provenance text not null check(provenance in ('auto','confirmed','corrected','legacy')),
  primary key(job_id,region_id), foreign key(job_id,page_id) references public.ocr_batch_pages(job_id,id),
  foreign key(job_id,region_id) references public.ocr_batch_regions(job_id,id)
);
-- Unknown legacy provenance is deliberately not upgraded to human verification.
alter table public.bulles add column if not exists transcription_provenance text not null default 'legacy_unknown'
  check(transcription_provenance in ('legacy_unknown','consensus_only','human_confirmed','human_corrected'));

create function public.ocr_batch_require_actor(p_actor uuid) returns void language plpgsql security definer
set search_path=pg_catalog,public as $$
begin
  if not exists(select 1 from public.profiles where id=p_actor and role='Admin'::public.role_type) then
    raise exception using errcode='42501',message='Le lot OCR est réservé aux administrateurs.';
  end if;
end $$;

create function public.ocr_batch_baseline(p_page bigint) returns jsonb language sql stable security definer
set search_path=pg_catalog,public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'id_page',id_page,'id_user_createur',id_user_createur,
    'x',x,'y',y,'w',w,'h',h,'texte_propose',texte_propose,'texte_ocr_brut',texte_ocr_brut,
    'order',"order",'statut',statut,'validated_at',validated_at,'commentaire_moderation',commentaire_moderation,
    'transcription_provenance',transcription_provenance) order by id),'[]'::jsonb)
  from public.bulles where id_page=p_page;
$$;

create function public.begin_ocr_batch(p_actor uuid,p_chapter bigint,p_operation uuid,p_hash text,p_job jsonb,p_pages jsonb,p_tasks jsonb)
returns uuid language plpgsql security definer set search_path=pg_catalog,public as $$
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

create function public.read_ocr_batch(p_actor uuid,p_job uuid) returns jsonb language plpgsql security definer
set search_path=pg_catalog,public as $$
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
end $$;

create function public.lease_ocr_batch(p_actor uuid,p_job uuid,p_owner uuid,p_fence bigint default null)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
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

create function public.save_ocr_batch(p_actor uuid,p_job uuid,p_owner uuid,p_fence bigint,p_revision integer,
  p_payload jsonb,p_patch jsonb,p_operation uuid,p_hash text,p_type text)
returns void language plpgsql security definer set search_path=pg_catalog,public as $$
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
  if p_payload->'config' is distinct from j.payload->'config' or p_payload->'auditSeed' is distinct from j.payload->'auditSeed' then
    raise exception using errcode='22023',message='La configuration gelée est immuable.'; end if;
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

create function public.apply_ocr_batch_page(p_actor uuid,p_job uuid,p_page uuid,p_owner uuid,p_fence bigint,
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
      and payload->'revision'=r->'revision' and payload->'geometry'=r->'geometry' and not coalesce((payload->>'retired')::boolean,false)) then
      raise exception using errcode='22023',message='Zone étrangère ou périmée.'; end if;
    decision=r->'decision'; geometry=r->'geometry';
    if decision->>'kind'='rejected' then
      if r->>'existingBubbleId' is not null then raise exception using errcode='55000',message='Une annotation existante ne peut pas être supprimée par le lot.'; end if;
      continue;
    end if;
    if coalesce(decision->>'kind','') not in ('auto','confirmed','corrected') or coalesce(length(trim(decision->>'text')),0)=0 then
      raise exception using errcode='55000',message='Transcription non résolue.'; end if;
    count_retained=count_retained+1;
    if r->>'existingBubbleId' is not null then
      select * into bubble from public.bulles where id=(r->>'existingBubbleId')::bigint and id_page=page.id;
      if not found or bubble.texte_propose is distinct from decision->>'text' or bubble.statut='Rejeté'::public.statut_bulle
        or row(bubble.x,bubble.y,bubble.w,bubble.h) is distinct from row((geometry->>'x')::integer,(geometry->>'y')::integer,(geometry->>'w')::integer,(geometry->>'h')::integer) then
        raise exception using errcode='55000',message='Annotation existante incompatible : correction autorisée nécessaire.'; end if;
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
    'appliedBy',p_actor,'moderationStatus','pending_review');
  update public.ocr_batch_pages set payload=result where id=p_page;
  update public.ocr_batch_jobs set revision=revision+1 where id=p_job;
  insert into public.ocr_batch_events(job_id,operation_key,request_hash,actor_id,event_type,revision)
    values(p_job,p_operation,p_page::text,p_actor,'apply',p_revision+1);
  return result;
end $$;

-- Gold export is deliberately strict. Pseudo-label and legacy inclusion require explicit opt-in.
create view public.ocr_human_ground_truth as select * from public.bulles
  where statut='Validé'::public.statut_bulle and transcription_provenance in ('human_confirmed','human_corrected');
-- Legacy training paths may retain legacy/unknown data, but never silently learn from
-- consensus-only text. Exclude the entire page to avoid incomplete full-page labels.
create view public.ocr_training_bubbles as select b.* from public.bulles b where not exists (
  select 1 from public.bulles candidate where candidate.id_page=b.id_page and candidate.transcription_provenance='consensus_only'
);
create function public.guard_bubble_transcription_provenance() returns trigger language plpgsql
set search_path=pg_catalog,public as $$ begin
  if auth.role() is distinct from 'service_role' and (
    (tg_op='INSERT' and new.transcription_provenance<>'legacy_unknown') or
    (tg_op='UPDATE' and old.transcription_provenance is distinct from new.transcription_provenance)) then
    raise exception using errcode='42501',message='La provenance est attribuée par le service de transcription.';
  end if;
  return new;
end $$;
create trigger guard_bubble_transcription_provenance before insert or update on public.bulles
  for each row execute function public.guard_bubble_transcription_provenance();

do $$ declare t text; f record; begin
  foreach t in array array['jobs','pages','regions','tasks','attempts','predictions','decisions','events','publications'] loop
    execute format('alter table public.ocr_batch_%I enable row level security',t);
    execute format('revoke all on public.ocr_batch_%I from public,anon,authenticated',t);
    execute format('grant all on public.ocr_batch_%I to service_role',t);
    if t in ('regions','tasks','attempts','predictions','decisions') then
      execute format('create index on public.ocr_batch_%I(job_id,page_id)',t);
    end if;
  end loop;
  for f in select oid::regprocedure as signature from pg_proc where pronamespace='public'::regnamespace
    and proname in ('ocr_batch_require_actor','ocr_batch_baseline','begin_ocr_batch','read_ocr_batch','lease_ocr_batch','save_ocr_batch','apply_ocr_batch_page') loop
    execute format('revoke all on function %s from public,anon,authenticated',f.signature);
    execute format('grant execute on function %s to service_role',f.signature);
  end loop;
end $$;
grant usage,select on sequence public.ocr_batch_events_id_seq to service_role;
revoke all on public.ocr_human_ground_truth from public,anon,authenticated;
grant select on public.ocr_human_ground_truth to service_role;
revoke all on public.ocr_training_bubbles from public,anon,authenticated;
grant select on public.ocr_training_bubbles to service_role;
comment on table public.ocr_batch_predictions is 'Client-reported local evidence, not cryptographic attestation. Retain with publication provenance; never log images or secrets.';
commit;
