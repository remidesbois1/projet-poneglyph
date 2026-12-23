-- Local audit corrections do not impose chapter-wide rereading.
-- Only case comparison and sampling preferences may change; evidence and model configuration remain immutable.
begin;
create or replace function public.save_ocr_batch(p_actor uuid,p_job uuid,p_owner uuid,p_fence bigint,p_revision integer,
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

commit;
