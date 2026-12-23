# Base de données

Poneglyph utilise PostgreSQL chez Supabase. Le SQL est dans `backend/sql/` :

| Fichier | Rôle |
| --- | --- |
| `baseline/public_schema.sql` | Schéma de départ d’une base neuve (état au 2026-11-04) |
| `AAAA-MM-JJ_*.sql` | Migrations |
| `migrations.json` | Ordre officiel des migrations, et celles qui sont remplacées |
| `schema_dump.sql` | Archive de mars 2026, conservée pour les tests. Ne pas l’exécuter |

## Règles d’accès

- L’API utilise la clé `service_role`. Elle seule écrit, et vérifie elle-même la session et le rôle.
- Les rôles publics `anon` et `authenticated` lisent les séries actives, leurs tomes, leurs chapitres et leur propre profil. Rien d’autre, et aucune écriture.
- Une nouvelle table ou fonction est fermée par défaut. Pour l’ouvrir, la migration doit écrire le `grant` et la policy.
- Une série désactivée (`mangas.enabled = false`) est dépubliée : seul le staff la voit encore.

## Créer une base neuve

1. Créer un projet Supabase vide. Dans **Authentication > Sign In / Providers**, désactiver les inscriptions publiques.
2. Dans **SQL Editor**, exécuter `backend/sql/baseline/public_schema.sql`.
3. Exécuter ensuite, dans l’ordre, les cinq fichiers `2026-12-23_01` à `2026-12-23_05`, puis toute migration plus récente. Ne pas s’arrêter avant : le schéma de départ garde les anciens droits publics.
4. Renseigner `backend/.env` à partir de `backend/.env.example`, puis lancer depuis `backend/` :

   ```bash
   npm run db:check
   ```

   La commande lit seulement. Elle échoue s’il manque une migration ou si la clé publique accède à une table privée.

### Premier administrateur

Créer le compte dans **Authentication > Users > Add user**. Son profil est créé automatiquement avec le rôle `User`. Le promouvoir :

```sql
update public.profiles set role = 'Admin'
where id = (select id from auth.users where email = 'vous@example.com');
```

Les rôles possibles sont `User`, `Modo` et `Admin`.

### Première série

```sql
insert into public.mangas (slug, titre, description)
values ('one-piece', 'One Piece', 'Description affichée sur l’accueil');
```

Le `slug` sert d’adresse (`/one-piece/dashboard`). Les tomes et les chapitres s’ajoutent ensuite dans l’administration.

## Ajouter une migration

1. Créer `backend/sql/AAAA-MM-JJ_NN_sujet.sql` et l’ajouter à la fin de `migrations.json`.
2. Placer tout le contenu entre `begin;` et `commit;`, et le rendre rejouable (`if not exists`, `create or replace`).
3. Avant `commit;`, inscrire le fichier au registre :

   ```sql
   insert into public.schema_migrations (filename) values ('AAAA-MM-JJ_NN_sujet.sql')
   on conflict (filename) do nothing;
   ```

4. Lancer `npm test` dans `backend/`. Les tests appliquent tout le SQL à un PostgreSQL embarqué et comparent une base neuve à la production mise à jour.
5. Exécuter le fichier dans Supabase, puis `npm run db:check`.

**Ne jamais modifier ni rejouer une migration antérieure au 2026-12-23 déjà appliquée.** Plusieurs remettent une ancienne version :

| Fichier | Effet si on le rejoue |
| --- | --- |
| `2026-06-28_add_f2llm_embeddings` | Rouvre `match_pages_f2llm` au public |
| `2026-08-01_lock_moderated_bubble_mutations`, `2026-08-01_secure_bubble_reordering`, `2026-09-06_review_bubble_order`, `2026-10-25_admin_ocr_workflow` | Échoue, ou retire aux administrateurs la correction des bulles validées |
| `2026-08-01_optimize_ocr_candidate_search` | Voir ci-dessous |
| `2026-10-01_astra_semantic_rebuild` | Écrase le prompt de description personnalisé |

**Ne pas exécuter `2026-08-01_optimize_ocr_candidate_search.sql` seule.** Elle ajoute la colonne calculée `bulles.texte_recherche`. La protection des bulles du 2026-10-25 ne connaît pas cette colonne et refuse alors toute correction d’un administrateur sur une bulle validée. `2026-12-23_03_indexes_and_search.sql` crée la même recherche et corrige la protection.

## État de la production au 2026-12-23

Lecture par l’API REST, sans accès SQL. « Déduite » : l’objet lui-même n’est pas visible par REST.

| Migration | État | Indice |
| --- | --- | --- |
| `2026-06-28_add_f2llm_embeddings` | Appliquée | `pages.embedding_f2llm` |
| `2026-07-01_add_training_jobs` | **Absente** | Tables introuvables |
| `2026-07-31_protect_page_media` | **Absente** | `pages`, `bulles` et `match_pages` ouverts à la clé publique |
| `2026-08-01_add_resumable_chapter_imports` | **Absente** | Table et fonctions introuvables : l’import de chapitre échoue |
| `2026-08-01_lock_moderated_bubble_mutations` | Appliquée | Fonctions présentes |
| `2026-08-01_optimize_ocr_candidate_search` | **Absente** | Fonction introuvable : la recherche par image échoue |
| `2026-08-01_secure_bubble_reordering` | Appliquée | `reorder_bubbles` refusée à la clé publique |
| `2026-08-01_validate_bubble_inputs` | Inconnue | Deux anciennes bulles ont un `x` négatif |
| `2026-08-19_add_llm_prompts` | Appliquée | Table présente |
| `2026-08-19_optimize_ai_embedding_stats` | Remplacée | Par `2026-10-01_astra_semantic_rebuild` |
| `2026-08-19_remove_retired_prompts` | Sans objet | Aucun ancien prompt en base |
| `2026-09-05_allow_textless_page_review` | Déduite | Prérequis de la migration du 2026-10-24 |
| `2026-09-06_review_bubble_order` | Déduite | Remplacée par celles du 2026-10-25 |
| `2026-10-01_astra_semantic_rebuild` | Appliquée | `pages.description_model` |
| `2026-10-01_astra_rebuild_voyage_gemini` | Déduite | Même fonction que le fichier précédent |
| `2026-10-24_add_ocr_batches` | Appliquée | Tables `ocr_batch_*` |
| `2026-10-25_admin_ocr_workflow` | Appliquée | `admin_bubble_audit`, pages avec `appliedBaseline` |
| `2026-10-25_ocr_review_preferences` | Inconnue | Aucune trace visible |
| `2026-10-25_admin_annotation_permissions` | Appliquée | Audits `create` et `reorder` |
| `2026-11-04_remove_modal` | Sans objet | Aucune table Modal |

`2026-12-23_04_integrity.sql` crée le registre `schema_migrations`. Il inspecte alors les objets de la base et tranche les cas inconnus.

Deux fonctions de production ne viennent d’aucun fichier du dépôt : `record_search_feedback_v2` et `purge_expired_search_feedback`. La table `search_feedback` a disparu. Pour lire leur code avant de décider de leur sort :

```sql
select pg_get_functiondef(oid) from pg_proc
where proname in ('record_search_feedback_v2', 'purge_expired_search_feedback');
```

### Mettre la production à jour

Déployer d’abord l’API et le frontend, puis exécuter dans cet ordre :

1. `2026-12-23_01_lock_profiles.sql` : indépendant, à faire tout de suite, même avant le déploiement.
2. `2026-07-01_add_training_jobs.sql`
3. `2026-08-01_add_resumable_chapter_imports.sql`
4. `2026-12-23_02_lock_client_writes.sql`
5. `2026-12-23_03_indexes_and_search.sql`
6. `2026-12-23_04_integrity.sql`
7. `2026-12-23_05_privacy.sql`

Le test `migrationsDatabase.test.js` part de l’état de la production, applique cette liste et vérifie que le résultat est identique à une base neuve.

## Supprimer un chapitre ou un tome

Ses pages, ses bulles et ses lots OCR partent avec lui. L’historique et les audits des bulles restent. La base refuse tant qu’un lot OCR est ouvert dans un navigateur (jusqu’à 90 secondes après sa fermeture).

## Supprimer un compte

Supprimer un contributeur depuis le tableau de bord échoue : ses bulles le référencent. Utiliser la fonction prévue :

```sql
select public.anonymize_and_delete_user(
  (select id from auth.users where email = 'personne@example.com')
);
```

Elle attribue les contributions au compte technique « Compte supprimé », remplace l’identifiant dans l’historique, les audits et les lots OCR, puis supprime le compte et son journal de connexion. Le tout est annulé en cas d’erreur. Elle refuse de supprimer le dernier administrateur. Les sauvegardes gardent le compte jusqu’à leur expiration.

Une nouvelle table qui désigne une personne doit déclarer une clé étrangère vers `auth.users` ou `profiles` : la fonction la prendra alors en compte.

## Prompts personnalisés

`llm_prompts` ne contient que les textes modifiés dans l’administration ; les autres viennent de `packages/shared/src/llm-prompts.json`. Dans `page_description` et `search_rerank`, écrire `{{series_title}}` à la place du nom de la série.

## Sauvegarder

La base et les images se sauvegardent séparément. Le faire chaque semaine et avant toute migration. Vérifier aussi dans **Database > Backups** ce que l’offre Supabase conserve ; l’offre gratuite ne fournit pas de sauvegarde automatique.

### Base

Il faut les outils clients PostgreSQL, de version égale ou supérieure à celle du serveur. Copier l’adresse « Session pooler » du bouton **Connect** de Supabase, puis, dans Git Bash :

```bash
read -rs DB_URL && export DB_URL   # coller l’adresse, puis Entrée
JOUR=$(date +%F)
pg_dump "$DB_URL" --format=custom --no-owner --schema=public --file="public-$JOUR.dump"
pg_dump "$DB_URL" --format=custom --data-only --table=auth.users --table=auth.identities --file="comptes-$JOUR.dump"
pg_restore --list "public-$JOUR.dump" | grep -c "TABLE DATA"
gpg --symmetric --cipher-algo AES256 "public-$JOUR.dump"
gpg --symmetric --cipher-algo AES256 "comptes-$JOUR.dump"
rm "public-$JOUR.dump" "comptes-$JOUR.dump"
```

La troisième commande doit afficher au moins 20 tables. Garder les fichiers `.gpg` hors de Supabase et hors de Cloudflare, et le mot de passe ailleurs que les fichiers. `comptes` contient les adresses et les mots de passe hachés.

### Images R2

Créer un second bucket privé, sur un autre compte si possible, avec une règle de verrouillage (**Settings > Bucket lock rules**) qui empêche la suppression. Déclarer les deux accès avec `rclone config` (type `s3`, fournisseur `Cloudflare`) : `pages` avec une clé en lecture seule, `copie` avec la clé du second bucket. Puis, pour chacun des deux buckets du site (`R2_PAGES_BUCKET_NAME` et `R2_BUCKET_NAME`) :

```bash
rclone copy pages:NOM_DU_BUCKET copie:poneglyph-copie/NOM_DU_BUCKET --immutable --progress
rclone check pages:NOM_DU_BUCKET copie:poneglyph-copie/NOM_DU_BUCKET --one-way
```

Utiliser `copy`, jamais `sync` : `sync` reporterait une suppression accidentelle sur la copie. Pour le bucket des couvertures, retirer `--immutable` : elles peuvent être remplacées.

## Restaurer

Restaurer dans un **nouveau** projet Supabase, contrôler, puis changer les variables de l’API et du frontend. Ne pas écraser la base en service.

1. Déchiffrer les fichiers :

   ```bash
   gpg --output public.dump --decrypt public-AAAA-MM-JJ.dump.gpg
   gpg --output comptes.dump --decrypt comptes-AAAA-MM-JJ.dump.gpg
   ```

2. Préparer les extensions, sans charger le schéma de départ :

   ```bash
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -c 'create extension if not exists vector with schema public' \
     -c 'create extension if not exists pgcrypto with schema extensions' \
     -c 'create extension if not exists pg_trgm with schema extensions'
   ```

3. Charger les comptes, puis les données. L’ordre compte : les bulles référencent les comptes.

   ```bash
   pg_restore --dbname="$NEW_DB_URL" --data-only --single-transaction comptes.dump
   pg_restore --list public.dump | grep -vE ' SCHEMA - public ' > contenu.txt
   pg_restore --dbname="$NEW_DB_URL" --no-owner --single-transaction --use-list=contenu.txt public.dump
   ```

4. Recréer le déclencheur des comptes, qui appartient au schéma `auth` et n’est pas dans la sauvegarde :

   ```bash
   psql "$NEW_DB_URL" -c 'create trigger on_auth_user_created after insert on auth.users for each row execute function public.handle_new_user()'
   ```

5. **Obligatoire : rejouer `2026-12-23_02_lock_client_writes.sql`.** Un projet Supabase neuf ouvre toute nouvelle table à la clé publique, et une sauvegarde ne contient pas la fermeture.

   ```bash
   psql "$NEW_DB_URL" -v ON_ERROR_STOP=1 -f backend/sql/2026-12-23_02_lock_client_writes.sql
   ```

6. Désactiver les inscriptions publiques, renseigner les nouvelles clés dans `backend/.env`, puis lancer `npm run db:check`.
7. Comparer les totaux avec ceux de l’ancienne base :

   ```sql
   select (select count(*) from public.pages) as pages, (select count(*) from public.bulles) as bulles,
     (select count(*) from public.bubble_history) as historique, (select count(*) from public.profiles) as profils;
   ```

8. Pour les images, inverser la copie : `rclone copy copie:poneglyph-copie/NOM_DU_BUCKET pages:NOM_DU_BUCKET --progress`, avec une clé autorisée à écrire.

Les membres devront se reconnecter. Faire cette restauration une fois à blanc : une sauvegarde jamais restaurée n’est pas une garantie.
