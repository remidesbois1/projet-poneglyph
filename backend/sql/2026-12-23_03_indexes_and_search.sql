-- Indexes of the hot paths, OCR (image) search, and semantic search filtered in SQL.
-- Replaces 2026-08-01_optimize_ocr_candidate_search.sql, never applied to production
-- (image search answered 500). Do NOT run that older file: its generated column makes
-- the bubble guard of 2026-10-25 refuse every Admin correction; this file has the fix.
-- The tables are small, plain CREATE INDEX locks writes for a few seconds only. On a
-- large table, run the same statements one by one outside a transaction (psql) with
-- CREATE INDEX CONCURRENTLY, then this file: IF NOT EXISTS skips them.
begin;

-- 1. Indexes -----------------------------------------------------------------
create index if not exists bulles_id_page_order_idx on public.bulles (id_page, "order");
create index if not exists bulles_creator_created_at_idx on public.bulles (id_user_createur, created_at desc);
create index if not exists bulles_pending_created_at_idx on public.bulles (created_at)
  where statut = 'Proposé'::public.statut_bulle;
-- Two copies of the same full-text index that no query uses, and a prefix of the
-- unique constraint tomes_manga_unique.
drop index if exists public.bulles_fts_idx;
drop index if exists public.idx_bulles_texte_fts;
drop index if exists public.idx_tomes_manga_id;

-- 2. OCR (image) search ------------------------------------------------------
create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

create or replace function public.normalize_ocr_search_text(p_value text)
returns text
language sql
immutable
parallel safe
strict
set search_path = pg_catalog
as $$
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

alter table public.bulles
  add column if not exists texte_recherche text
  generated always as (public.normalize_ocr_search_text(texte_propose)) stored;

create index if not exists idx_bulles_validated_texte_recherche_trgm
  on public.bulles using gin (texte_recherche extensions.gin_trgm_ops)
  where statut = 'Validé' and texte_recherche <> '';

-- Same rules as 2026-10-25_admin_annotation_permissions.sql. Generated columns are not
-- computed yet in a BEFORE trigger, so texte_recherche is ignored like fts.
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
     and (to_jsonb(old)-array['x','y','w','h','texte_propose','transcription_provenance','fts','texte_recherche'])
       = (to_jsonb(new)-array['x','y','w','h','texte_propose','transcription_provenance','fts','texte_recherche']) then
    return new;
  end if;

  -- The checked RPC permits Admin order-only changes on every page.
  -- Moderators retain their existing pending-review exception.
  if auth.role() = 'service_role'
     and nullif(current_setting('app.review_reorder_actor', true), '') is not null
     and (to_jsonb(old) - array['order','fts','texte_recherche']) = (to_jsonb(new) - array['order','fts','texte_recherche'])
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

create or replace function public.search_ocr_page_candidates(
  p_terms jsonb,
  p_manga_slug text default null,
  p_tome_numero integer default null,
  p_characters text[] default null,
  p_arc text default null,
  p_per_term_limit integer default 160,
  p_global_limit integer default 600
) returns table(
  page_id bigint,
  candidate_score double precision,
  matched_terms integer
)
language plpgsql
stable
security definer
set search_path = pg_catalog, public, extensions
as $$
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
                where strpos(lower(listed.character_name), lower(requested.character_name)) > 0
              )
            )
          )
          and (
            p_arc is null
            or strpos(lower(coalesce(p.description #>> '{metadata,arc}', '')), lower(p_arc)) > 0
          )
          and (
            (
              char_length(t.term) between 3 and 4
              -- position() cannot use the trigram index; LIKE can, and lets the OR use it.
              and b.texte_recherche like '%' || t.term || '%'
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

-- 3. Semantic search filtered in SQL ------------------------------------------
-- match_pages* only return the 50 best pages of the whole site, filtered afterwards by
-- the API: a volume outside this top 50 gave no result.
-- Without filter: HNSW index, reading 200 neighbours (default 40).
-- With a filter: exact distances on the filtered pages, because an approximate index
-- scan filtered afterwards would miss results. Linear in the size of the series.
create or replace function public.match_pages_by_embedding(
  p_column text,
  p_query anyelement,
  p_threshold double precision,
  p_count integer,
  p_manga_slug text,
  p_tome_numero integer,
  p_characters text[],
  p_arc text,
  p_enabled_only boolean
) returns table (
  id bigint, url_image text, description jsonb, numero_page integer, chapitre_numero integer,
  tome_numero integer, id_tome bigint, manga_slug text, similarity double precision
)
language plpgsql volatile
set search_path = pg_catalog, public
as $$
declare
  v_count integer := least(greatest(coalesce(p_count, 50), 1), 200);
  v_characters text[] := nullif(p_characters, '{}');
  v_arc text := nullif(btrim(p_arc), '');
  v_candidates text;
begin
  if p_column not in ('embedding_voyage', 'embedding_gemini', 'embedding_f2llm') then
    raise exception using errcode = '22023', message = 'Unknown embedding column.';
  end if;

  if p_manga_slug is null and p_tome_numero is null and v_characters is null and v_arc is null then
    perform set_config('hnsw.ef_search', '200', true);
    v_candidates := format(
      'select p.id, p.%1$I <=> $1 as distance from public.pages p
       where p.%1$I is not null order by p.%1$I <=> $1 limit 200', p_column);
  else
    v_candidates := format(
      'select p.id, p.%1$I <=> $1 as distance
       from public.pages p
       join public.chapitres c on c.id = p.id_chapitre
       join public.tomes t on t.id = c.id_tome
       join public.mangas m on m.id = t.manga_id
       where p.%1$I is not null
         and ($4 is null or m.slug = $4)
         and ($5 is null or t.numero = $5)
         and ($6 is null or (
           jsonb_typeof(p.description #> ''{metadata,characters}'') = ''array''
           and exists (
             select 1
             from jsonb_array_elements_text(p.description #> ''{metadata,characters}'') listed(name)
             join unnest($6) requested(name) on strpos(lower(listed.name), lower(requested.name)) > 0
           )
         ))
         and ($7 is null or strpos(lower(coalesce(p.description #>> ''{metadata,arc}'', '''')), lower($7)) > 0)',
      p_column);
  end if;

  return query execute format(
    'with candidates as materialized (%s)
     select p.id, p.url_image, p.description, p.numero_page, c.numero, t.numero, c.id_tome, m.slug,
       1 - found.distance
     from candidates found
     join public.pages p on p.id = found.id
     join public.chapitres c on c.id = p.id_chapitre
     join public.tomes t on t.id = c.id_tome
     join public.mangas m on m.id = t.manga_id
     where 1 - found.distance > $2 and (m.enabled or not $8)
     order by found.distance, p.id
     limit $3', v_candidates)
  using p_query, coalesce(p_threshold, 0), v_count, p_manga_slug, p_tome_numero, v_characters, v_arc,
    coalesce(p_enabled_only, true);
end;
$$;

create or replace function public.match_pages_filtered(
  query_embedding public.vector,
  match_threshold double precision default 0.35,
  match_count integer default 50,
  p_manga_slug text default null,
  p_tome_numero integer default null,
  p_characters text[] default null,
  p_arc text default null,
  p_enabled_only boolean default true
) returns table (
  id bigint, url_image text, description jsonb, numero_page integer, chapitre_numero integer,
  tome_numero integer, id_tome bigint, manga_slug text, similarity double precision
)
language sql volatile
set search_path = pg_catalog, public
as $$
  select * from public.match_pages_by_embedding('embedding_voyage', query_embedding, match_threshold, match_count,
    p_manga_slug, p_tome_numero, p_characters, p_arc, p_enabled_only);
$$;

create or replace function public.match_pages_gemini_filtered(
  query_embedding public.halfvec,
  match_threshold double precision default 0.30,
  match_count integer default 50,
  p_manga_slug text default null,
  p_tome_numero integer default null,
  p_characters text[] default null,
  p_arc text default null,
  p_enabled_only boolean default true
) returns table (
  id bigint, url_image text, description jsonb, numero_page integer, chapitre_numero integer,
  tome_numero integer, id_tome bigint, manga_slug text, similarity double precision
)
language sql volatile
set search_path = pg_catalog, public
as $$
  select * from public.match_pages_by_embedding('embedding_gemini', query_embedding, match_threshold, match_count,
    p_manga_slug, p_tome_numero, p_characters, p_arc, p_enabled_only);
$$;

create or replace function public.match_pages_f2llm_filtered(
  query_embedding public.vector,
  match_threshold double precision default 0.30,
  match_count integer default 50,
  p_manga_slug text default null,
  p_tome_numero integer default null,
  p_characters text[] default null,
  p_arc text default null,
  p_enabled_only boolean default true
) returns table (
  id bigint, url_image text, description jsonb, numero_page integer, chapitre_numero integer,
  tome_numero integer, id_tome bigint, manga_slug text, similarity double precision
)
language sql volatile
set search_path = pg_catalog, public
as $$
  select * from public.match_pages_by_embedding('embedding_f2llm', query_embedding, match_threshold, match_count,
    p_manga_slug, p_tome_numero, p_characters, p_arc, p_enabled_only);
$$;

do $$
declare
  routine regprocedure;
begin
  for routine in
    select oid::regprocedure from pg_proc
    where pronamespace = 'public'::regnamespace and proname in (
      'normalize_ocr_search_text', 'guard_bubble_content_mutations', 'search_ocr_page_candidates',
      'match_pages_by_embedding', 'match_pages_filtered', 'match_pages_gemini_filtered', 'match_pages_f2llm_filtered')
  loop
    execute format('revoke all on function %s from public, anon, authenticated', routine);
    execute format('grant execute on function %s to service_role', routine);
  end loop;
end $$;

commit;

-- PostgREST must see the new functions at once.
notify pgrst, 'reload schema';

-- Expected: 4 rows.
select oid::regprocedure as new_function from pg_proc
where pronamespace = 'public'::regnamespace
  and proname in ('search_ocr_page_candidates', 'match_pages_filtered', 'match_pages_gemini_filtered', 'match_pages_f2llm_filtered');
