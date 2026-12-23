create role anon;
create role authenticated;
create role service_role;
create schema auth;
create function auth.role() returns text language sql as $$ select coalesce(nullif(current_setting('request.jwt.claim.role',true),''),'service_role') $$;
create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
create type public.role_type as enum ('Admin','Modo','User');
create type public.page_status as enum ('not_started','in_progress','pending_review','completed');
create type public.statut_bulle as enum ('Proposé','Validé','Rejeté');
create table public.profiles(id uuid primary key,role public.role_type);
create table public.chapitres(id bigint primary key);
create table public.pages(id bigint primary key,id_chapitre bigint references public.chapitres(id),numero_page integer,
  url_image text not null,statut public.page_status not null default 'not_started',commentaire_moderation text);
create table public.bulles(id bigint generated always as identity primary key,id_page bigint references public.pages(id),
  id_user_createur uuid references public.profiles(id),x integer,y integer,w integer,h integer,
  texte_ocr_brut text,texte_propose text,"order" integer,statut public.statut_bulle default 'Proposé',
  created_at timestamptz default now(),validated_at timestamptz,commentaire_moderation text,
  fts tsvector generated always as (to_tsvector('french'::regconfig,coalesce(texte_propose,''))) stored);
create table public.bubble_history(id uuid primary key default gen_random_uuid(),bubble_id bigint,user_id uuid,
  action text,old_data jsonb,new_data jsonb,comment text,created_at timestamptz default now());
create function public.reorder_bubbles(jsonb) returns void language plpgsql as $$ begin end $$;
