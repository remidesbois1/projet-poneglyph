-- Admin annotation overrides on every page; non-Admin permissions stay unchanged.
-- Apply after 2026-10-25_admin_ocr_workflow.sql.
begin;
alter table public.admin_bubble_audit drop constraint admin_bubble_audit_operation_check;
alter table public.admin_bubble_audit add constraint admin_bubble_audit_operation_check
  check(operation in ('create','update','delete','reorder'));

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

create or replace function public.create_editable_bubble(
  p_actor_id uuid,
  p_page_id bigint,
  p_x integer,
  p_y integer,
  p_w integer,
  p_h integer,
  p_text text,
  p_order integer default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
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

create or replace function public.reorder_page_bubbles(
  p_page_id bigint,
  p_actor_id uuid,
  p_bubbles jsonb
) returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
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
$$;

revoke all on function public.create_editable_bubble(uuid,bigint,integer,integer,integer,integer,text,integer) from public,anon,authenticated;
grant execute on function public.create_editable_bubble(uuid,bigint,integer,integer,integer,integer,text,integer) to service_role;
revoke all on function public.reorder_page_bubbles(bigint,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.reorder_page_bubbles(bigint,uuid,jsonb) to service_role;
commit;
