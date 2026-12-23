# Lots OCR de chapitre — implémentation du 24 octobre 2026

## Périmètre livré

La route d’administration existante compose maintenant une configuration, un exécuteur local, une revue de transcriptions et un contrôle de couverture. L’inférence ne crée aucune bulle définitive. Les preuves et décisions sont enregistrées dans PostgreSQL ; seule l’application explicite d’une page publie ses annotations dans une transaction.

Base inspectée : `master`, `cda6ceee95a4b0aaa6a36383a17d4e718c57bc86`, conforme à la spécification. Les travaux préexistants dans `docker_scripts/train_bubble_detector/` et `output/` ont été préservés. Après la validation initiale, l’utilisateur a explicitement autorisé la migration sur la base Supabase configurée et demandé le lancement de l’application ainsi que le chargement et le test des modèles. La migration a été appliquée le 24 octobre 2026. Aucun déploiement distant ni PR n’a été effectué.

Le plan suivi était : inspecter les contrats et protections existants ; construire le domaine et la persistance ; brancher les vrais moteurs et la revue française ; vérifier le parcours complet, les exports et les limites.

## Parcours simplifié après essai utilisateur

Le lancement se limite au choix du chapitre et à « Lancer l’analyse ». Les cinq modèles par défaut sont préparés automatiquement. La configuration complète reste dans « Options avancées ». L’écran d’analyse montre les pages analysées, la pause et la reprise ; les tâches, versions et sorties restent dans les détails.

Après l’analyse, « Vérifier les résultats » prépare l’échantillon aléatoire configuré (aucun contrôle à 0 %). La relecture montre un texte à la fois avec son image, puis une sélection sans écriture et une validation explicite. Les problèmes de cadre et les échecs sont prioritaires, suivis des désaccords et des contrôles aléatoires ; les reports passent en fin de file. Les textes déjà traités restent accessibles. Le choix ou la correction humaine est restauré à la réouverture.

Les onglets suivants présentent les pages entières, leurs cadres et leur ordre, puis l’envoi explicite par page en modération. Un accord automatique n’est jamais présenté comme une confirmation humaine. Le bilan complet est replié. L’historique des analyses annulées est consultable sans reprendre ni modifier le lot. Les 34 tests ciblés de la refonte et son essai réel ont réussi.

## Architecture et contrats

| Responsabilité | Source |
| --- | --- |
| Égalité, vote, association géométrique, décisions, audit, bilan | `packages/shared/src/ocr-batch/` |
| Catalogue et identités | `packages/shared/src/model-registry.json`, complété sans remplacer les entrées existantes |
| Réducteur autoritaire, versions, tentatives, idempotence | `backend/src/services/ocrBatchService.js` |
| Stockage privé, instantanés, RPC | `backend/src/services/ocrBatchRepository.js` |
| Schémas Zod et API | `backend/src/validation/ocrBatchSchemas.js`, `backend/src/routes/ocrBatchRoutes.js` |
| Exécution, adaptateurs, ressources | `frontend/src/lib/ocrBatch*.js`, `ocrResourceOwnership.js` |
| Orchestration et composants de revue | `frontend/src/hooks/useOcrBatch.js`, `frontend/src/components/ocr-batch/` |
| Migration additive | `backend/sql/2026-10-24_add_ocr_batches.sql` |

Le navigateur envoie un résultat d’adaptateur validé, jamais un booléen d’acceptation. Express recalcule les votes avec le même module que la prévisualisation et l’évaluation hors ligne. Les preuves locales portent `provenance: client-reported` : l’API vérifie appartenance, tentative, versions et politique, mais ne prouve pas cryptographiquement l’exécution du modèle.

Chaque preuve conserve l’identité du modèle, révision, tâche/tentative, image SHA-256, crop SHA-256 lorsque disponible, texte extrait, sortie brute disponible, clé de comparaison, traitements, paramètres gelés/effectifs, timing, issue, troncature et erreur. La clé stable de tâche inclut l’image, la géométrie/version, le prétraitement, le prompt et le décodage. Les URL temporaires et images encodées ne sont pas enregistrées dans ces lignes. L’accès aux images et miniatures passe par l’API privée autorisée, avec `private, no-store`.

## Moteurs réellement branchés

Les révisions sont immuables ; les limites ci-dessous proviennent des manifestes disponibles dans le checkout et sont contrôlées au préflight/exécution.

| Clé d’exécution | Artefact | Rôle et runtime |
| --- | --- | --- |
| `lighton3BubbleWebgpu` | `dd066c12c4dcc990d71ebc78136e9c7c21c36522` | Crop, WebGPU, 256 tokens |
| `suryaWebgpu` | `24a589633c9c4b57663bfc019b132f11b45f9eb8` | Crop, WebGPU, 256 tokens |
| `falconWebgpu` | `abd33103ab9fef627d89ef430e1ecb1c15fb7194` | Crop, WebGPU, 256 tokens |
| `ppocrv6Line` | `a6dddec384c76a1ac3c2125f92403e775a3929d7` | Crop, worker ONNX, décodage CTC littéral |
| `poneglyphLocal` | `3d5181ce138e7d92132a741f1e54c3a9e602e129` | Crop, Tauri/FastAPI, limite/dtype/backend issus du diagnostic chargé |
| `suryaLocal` | `24a589633c9c4b57663bfc019b132f11b45f9eb8` | Même checkpoint et même votant que `suryaWebgpu`, exécution native |
| `lighton3Webgpu` | `b3ae1dac8ae48a0f43a7b78dcc7aa8d48b97a63d` | Page entière, découverte seule, une tâche par page |
| `readernet-yolo` | `0f3cc90737d90d8c3810b7397c923a2fc7be24e9` | Détection de bulles/panneaux et suggestions d’ordre, WASM |

La sélection par défaut contient les cinq premiers reconnaisseurs, ReaderNet et LightOnOCR 3 page. Un navigateur sans runtime Tauri ne peut pas satisfaire cette sélection par défaut : le préflight donne une erreur et demande de préparer le modèle natif. Surya WebGPU et Surya natif partagent le même checkpoint d’octobre et ne comptent que pour un seul votant. LightOnOCR 3 et Surya WebGPU utilisent tous deux `Qwen3_5ForConditionalGeneration` et partagent la famille `qwen3.5-vl`. Des fine-tunes distincts restent corrélés. La famille est une protection conservatrice, jamais une certification d’indépendance.

Les options de développement remplaçant les URLs des modèles WebGPU sont ignorées pour un lot : les URLs sont construites depuis le registre gelé. Les chemins natifs non vérifiés sont refusés. Indra OCR, disponible dans l’éditeur d’annotation, n’est pas proposé comme votant du lot. Les services payants/remote ne sont pas pris en charge dans cette première version ; aucun repli implicite ne leur envoie les images.

Le bouton « Lancer l’analyse » est accompagné d’une information visible sur le chargement automatique et les téléchargements de plusieurs Go. L’utilisateur a explicitement autorisé le chargement et le test des modèles. Le modèle natif est préparé avant le préflight strict, sous la même propriété exclusive des ressources ; un modèle natif manquant est téléchargé avant chargement. L’annulation pendant cette préparation empêche tout lancement retardé. Le préflight ne récupère que des petits manifestes et en-têtes. Les prompts natifs sont littéraux et fixes ; les prompts/tokenisations WebGPU proviennent du manifeste épinglé. PP-OCR évite désormais la correction de casse et de ponctuation pour le lot. Les sorties des décodeurs natifs historiques peuvent déjà être trimées ; cette limitation est inscrite dans `processing`, sans inventer un texte brut antérieur. Une terminaison non exposée reste `null`.

Un défaut préexistant bloquait l’import Python : l’ancre SHA-256 correspondait à une ancienne version du registre natif. Elle a été recalculée sur le fichier déjà suivi par Git (`b7504bc2…`), sans modifier les poids, révisions ni contrôles de fichiers. Le test de pin BBox a également été aligné sur son entrée déjà présente (`fb35b7f4…`). Le test de falsification de registre continue de refuser une modification.

## Politique de transcription

`nfc-whitespace-v1` applique uniquement Unicode NFC, le remplacement des suites de blancs Unicode par un espace et le trim. Accents, apostrophes, ponctuation, répétitions et fautes restent significatifs. Pour les nouveaux lots, `ignoreCase: true` compare les clés en minuscules et choisit la proposition réelle contenant le plus de lettres Unicode majuscules ; les égalités sont départagées de façon déterministe. Les réponses brutes restent intactes. L’option est désactivable ; les anciens lots conservent leur réglage initial jusqu’à une modification explicite. `comparisonVersion` distingue cette préférence du texte normalisé stocké. Le texte publié provient toujours d’une proposition réelle, jamais d’une composition mot par mot.

`N` est le nombre gelé de reconnaisseurs logiques distincts. Un alias/runtime/tentative ne l’augmente pas. Avec 2–4 votants, unanimité obligatoire ; à partir de 5, seuil par défaut `ceil(0.8*N)`, configurable dans le contrat API entre 0,8 et 1. L’interface propose supermajorité, unanimité et revue seule. Un modèle seul ne peut jamais accepter automatiquement. Il faut au moins deux familles connues parmi les soutiens.

Les cinq résultats non vides et éligibles `A,A,A,A,B` acceptent A en préparation. `A,A,A,B,B`, un échec, une abstention, une troncature, une association incertaine ou des preuves périmées bloquent l’automatisme. Une absence de confiance facultative ne bloque pas. Le bilan distingue votes, réponses, abstentions et erreurs. La politique est **non calibrée** ; 4/5 ne signifie pas 80 % de probabilité de justesse.

La confirmation humaine peut assumer une preuve manquante avec une case dédiée ; l’échec reste conservé et la décision devient humaine. Les contrôles d’appartenance, de version et d’application ne sont pas contournables.

## Couverture, géométrie et ordre

L’union inclut les annotations existantes, YOLO et toutes les zones des moteurs de page, y compris les zones présentes dans une seule source et les crops entièrement vides. Une sortie zéro zone et une erreur de découverte ont des états distincts.

L’association compare géométrie avant texte : IoU, inclusion, distance des centres et échelle. Compatibilité : IoU ≥ 0,35 ou inclusion ≥ 0,9 avec distance normalisée ≤ 0,35 et rapport d’aires ≥ 0,04. Le score pondéré est `0.5*IoU + 0.3*inclusion + 0.15*(1-distance) + 0.05*échelle`. Les composantes avec plusieurs concurrents deviennent des conflits explicites ; une affectation hongroise traite les cas simples avec possibilité de non-appariement. Aucune union/moyenne automatique des rectangles. Priorité canonique : annotation existante, détecteur, moteur de page. Les sources conservent coordonnées et transformations.

Les suggestions ReaderNet et leurs contradictions ne valent pas approbation. La revue exige un ordre complet, unique et contigu sur les zones conservées, incluant l’existant. Une planche de six miniatures à la fois et la page originale permettent le contrôle des omissions. La couverture est enregistrée séparément des transcriptions ; une page vide exige une confirmation explicite.

L’éditeur de rectangles permet ajout, correction, scission et fusion avec coordonnées numériques. Une correction simple conserve l’ID et augmente la version ; scission/fusion retirent les anciennes régions et créent des IDs liés à leur origine. Ces changements invalident les crops, décisions, couverture et audit. Une reprise de découverte exige une confirmation de remise à zéro de la préparation de la page. L’historique reste consultable ; les annotations publiées sont protégées.

## Persistance, reprise et publication

Les commandes de tâche peuvent aussi réutiliser au plus un instantané serveur de 8 Mio pendant deux secondes, sans prolongation. La lecture de l’événement idempotent reste systématique ; quand un état frais est nécessaire, les deux lectures sont parallèles. Chaque écriture contrôle toujours la révision, le rôle et le bail SQL réels. Un conflit, une commande de revue ou une pause élimine l’instantané.

Les tables normalisées `ocr_batch_jobs/pages/regions/tasks/attempts/predictions/decisions/events/publications` utilisent des clés étrangères d’appartenance, contraintes d’unicité, index et limites de payload. Les mises à jour n’écrivent que les entités modifiées. L’API charge toutefois encore un instantané complet des métadonnées du lot ; la pagination serveur de cette lecture reste une optimisation pour les très gros lots.

Limites opérationnelles : 300 pages, 500 findings par moteur/page, 500 annotations existantes/page, 20 clés de votants, 3 moteurs de découverte, 10 000 caractères par transcription, 120 000 caractères de brut et 100 mégapixels par image. Les métadonnées SQL ont des bornes supplémentaires (16 à 512 Kio selon l’entité). La revue affiche 20 régions à la fois. Aucun buffer image de chapitre entier n’est conservé.

Un bail de 90 secondes et un heartbeat de 20 secondes protègent les mutations. Les transitions utilisent une révision CAS et un jeton de fencing ; pause/annulation invalident les tentatives actives. Un autre onglet attend l’expiration du bail. Une nouvelle tentative ne réutilise pas les preuves d’une tentative obsolète comme votes courants. Les tâches terminées survivent au rechargement. La fermeture de l’application arrête l’exécution locale, pas la conservation du lot.

L’exécuteur travaille par fenêtres de 16 pages sur CUDA ≥30 Gio (8 sur les autres configurations). Il dispose de six workers navigateur sur 32 Go, quatre à partir de 24 Gio et deux à partir de 16 Gio ; sans diagnostic ou en dessous, une seule voie GPU est utilisée. Deux répliques indépendantes d’un même reconnaisseur peuvent lire des pages différentes à partir de 24 Gio ; chaque tâche ne possède qu’un seul claim et chaque reconnaisseur ne compte toujours qu’un vote. La découverte peut aussi utiliser deux répliques sur 32 Go. Une estimation conservative par modèle borne la résidence à 80 % de la VRAM totale, avec 4 Gio réservés à la voie native lorsqu’elle est active ; cette estimation n’est pas une mesure de mémoire disponible. Les workers inactifs libèrent leurs modèles si nécessaire. Une voie native indépendante s’ajoute à partir de 24 Gio, avec un seul modèle Python actif à la fois. ReaderNet WASM dispose de sa propre voie CPU.

Au plus trois téléchargements d’originaux sont simultanés et chaque voie conserve au plus un bitmap décodé pour ses crops PNG sans perte. Une réservation locale synchrone empêche de réclamer deux fois la même tâche. Chaque worker reçoit une seule inférence à la fois ; les répliques de page ont des états de décodeur et modèles séparés. La progression affiche la liste réelle des modèles/pages en cours. L’ownership commun exclut les inférences d’annotation concurrentes au lot. Pause et annulation arrêtent toutes les voies et invalident leurs résultats tardifs ; un appel natif déjà envoyé est attendu jusqu’à sa fin. Une erreur fatale propage également l’annulation aux signaux des workers pairs. Les commandes de tâche renvoient l’état CAS déjà calculé, sans relire toutes les tables du chapitre après chaque preuve. Une fenêtre de collecte de 20 ms regroupe jusqu’à six commandes indépendantes (environ 500 Ko maximum) dans une transaction CAS idempotente. Une pause vide la file avant de révoquer le bail ; un membre invalide annule tout le groupe. Chaque worker attend la validation durable de son démarrage et de son résultat.

Les échecs transitoires de crops (`timeout`, crash du worker) ont au plus trois tentatives automatiques, avec backoff exponentiel et jitter. Les mutations API idempotentes ont également au plus trois essais pour réseau/429/502/503/504, en respectant `Retry-After` ; une attente supérieure à 30 secondes est présentée au lieu d’être raccourcie. Authentification, permissions, données invalides et conflits ne sont pas réessayés automatiquement. Les erreurs de découverte nécessitent une reprise explicite car elles peuvent remplacer des zones déjà revues. Les reprises manuelles restent disponibles après intervention.

Avant toute publication, toutes les inférences planifiées doivent être terminées et l’audit gelé. Un classement déterministe par graine sélectionne par défaut 5 % des accords, avec au moins un item si le taux est positif. À 0 %, aucun item n’est sélectionné. Les contrôles sélectionnés doivent être terminés ; une correction d’accord reste enregistrée comme accord incorrect mais ne déclenche aucune relecture intégrale. Aucun changement de plan ou de préférences n’est autorisé après la première page appliquée.

Un échec d’audit observé reste un diagnostic historique sans bloquer les autres accords. Les options de vérification permettent de modifier la casse et le taux de contrôle avant envoi en conservant les prédictions, corrections et historiques humains ; seuls les contrôles encore nécessaires sont reconstruits. La migration `2026-10-25_ocr_review_preferences.sql` enlève aussi la garde SQL de relecture intégrale et limite les modifications de configuration à ces deux préférences. Les modèles, paramètres de génération et graine restent immuables.

L’application utilise `apply_ocr_batch_page` : verrou du lot, chapitre et page, vérification de la liste des pages, du statut, de la référence image, du baseline et des versions ; création par les fonctions autorisées ; soumission de page en `pending_review` ; réordonnancement par le RPC existant ; validation des nouvelles transcriptions ; historique et mappings. Tout est dans une transaction. Une perte de réponse après commit est récupérable avec la clé d’opération stable de la page. L’application ne termine pas la modération de page.

L’existant n’est réutilisé automatiquement que si texte et rectangle sont exactement compatibles. Une divergence avec une annotation existante exige une décision humaine ; un consensus ne la remplace jamais seul. Un Admin peut corriger explicitement une annotation existante ou rejeter un faux cadre pendant la revue du lot. L’application utilise les RPC contrôlés de modification/suppression et conserve un audit avant/après. Les décisions de préparation offrent annuler/rétablir.

La fin de revue propose « Envoyer toutes les pages », puis « Valider toutes les pages » avec confirmation. L’envoi reprend seulement les pages restantes après un échec partiel. La validation finale est un RPC transactionnel réservé au créateur Admin, limité aux pages appliquées du lot : pages exclues et autres chapitres ne sont jamais validés. Elle vérifie bail, révision et baseline appliqué, puis termine la modération sans transformer les consensus en labels humains.

La migration `2026-10-25_admin_ocr_workflow.sql` autorise également l’Admin à modifier et supprimer les bulles validées, même sur une page terminée. Aucun droit correspondant n’est ajouté aux Modos. Les gardes SQL bornent l’exception à la bulle et à l’acteur du RPC ; les écritures directes restent interdites. Le champ généré `fts` est exclu de la comparaison BEFORE UPDATE, car PostgreSQL ne le calcule qu’après ce trigger. `admin_bubble_audit` est privé avec RLS ; la suppression conserve l’identifiant historique des publications tout en mettant leur FK vivante à NULL.

La migration complémentaire `2026-10-25_admin_annotation_permissions.sql` autorise la création et le réordonnancement Admin dans l’interface d’annotation pour les quatre états de page, y compris en présence de bulles validées ou rejetées. Le dessin se fonde sur la permission centralisée, sans second verrou de statut. Les RPC contrôlent le rôle dans la base et bornent leurs exceptions à l’acteur et à la page ; créations et déplacements sont également journalisés avant/après. Une page terminée reste terminée après une correction Admin. Le tri met à jour les numéros locaux et le cache, envoie une seule requête, puis recharge les données autoritatives si l’enregistrement échoue. Les permissions des autres rôles sont conservées.

## Provenance et exports

`bulles.transcription_provenance` vaut `legacy_unknown` par défaut, puis `consensus_only`, `human_confirmed` ou `human_corrected` pour une création par le lot. La couverture n’élève pas un transcript au statut humain. Le service seul peut attribuer cette provenance.

`ocr_human_ground_truth` contient seulement les nouvelles transcriptions validées et explicitement confirmées/corrigées par un humain. Cela ne garantit pas un étiquetage indépendant de calibration : un réviseur a pu voir les candidats. `ocr_training_bubbles` exclut toute page contenant une transcription `consensus_only`, pour éviter aussi des labels de page tronqués. Les sélections des exporteurs LightOn, Surya, Falcon, PP-OCR et de l’export générique utilisent cette vue ; les données historiques conservées restent de provenance inconnue. Le benchmark de confiance utilise la vue stricte.

`GET /api/ocr-batches/:id/export` exclut les pseudo-labels par défaut. `?includePseudoLabels=true` est un opt-in explicite. Chaque enregistrement distingue preuves courantes et tentatives diagnostiques, porte sa provenance, et indique `independentlyLabeled:false`. Aucun dataset n’a été régénéré ni envoyé à Hugging Face.

## Migration et mise en service

1. Sauvegarder et appliquer la migration additive dans un environnement de test après les migrations existantes des gardes de bulles, de l’ordre autorisé et des pages sans texte. Ne pas supprimer ces protections. La migration est conçue pour une application unique par le système de migrations existant.
2. Rafraîchir le cache de schéma PostgREST et vérifier les jointures existantes des exporteurs sur `ocr_training_bubbles`. Cette vérification propre à Supabase n’est pas couverte par PostgreSQL embarqué.
3. Déployer ensemble backend, frontend et runtime natif mis à jour. Sans migration, l’API échoue avec `migration_required`, sans fallback vers des écritures directes. Les exporteurs nécessitent aussi les vues de migration.
4. Activer **`OCR_BATCH_ENABLED=true` côté backend** seulement après vérification. Le défaut est désactivé. L’accès reste réservé aux Admins et au créateur du lot, conformément à la route existante. Aucun accès Modo supplémentaire n’est accordé.
5. Sur un chapitre de test privé, préparer les modèles installés dans Tauri, créer un lot en politique revue seule, exécuter, recharger, reprendre, vérifier la couverture/audit et appliquer une page. Contrôler séparément sa modération.
6. Pour désactiver : retirer le flag, arrêter les exécuteurs et conserver les tables/provenances. Ne pas restaurer l’ancien batch d’écritures directes ni supprimer la colonne de provenance après publication. Les annotations appliquées suivent le processus normal de correction.

La rétention n’est pas automatisée : conserver les preuves et mappings des lots appliqués avec leurs annotations. Une purge des lots annulés sans publication, après une durée administrative définie (par exemple 90 jours), doit être un travail explicite et audité. Les clés étrangères empêchent la suppression accidentelle d’un lot encore référencé par des publications. Aucun nettoyage destructif n’a été exécuté.

## Évaluation hors ligne et validation

```sh
npm test --workspace backend
npm test --workspace frontend -- --reporter=dot
npm run build --workspace frontend
cargo test --locked --offline --manifest-path frontend/src-tauri/Cargo.toml
python -m unittest discover -s desktop_backend -p "test_*.py"
node backend/scripts/evaluate_ocr_batch.js --synthetic --out documentation/ocr_batch_synthetic_report.json
node backend/scripts/evaluate_ocr_batch.js independent-labels.json --out report.json
```

L’entrée réelle est `{records, trainingOverlap, coverage?, readingOrder?}`. Chaque record fournit `id`, `chapterId`, `pageId`, `split` (`calibration`/`test`), `groundTruth`, `independentlyLabeled:true`, `config`, `region` et `predictions` du schéma partagé. `characteristics` et `reviewSeconds` sont facultatifs. Le CLI refuse la fuite de chapitres/pages entre calibration et test. Des labels indépendants doivent être recueillis avant d’appeler un export humain « gold ».

Le rapport compare unanimité/supermajorité : exactitude, CER/WER, couverture automatique, erreurs parmi les accords automatiques, rappel des désaccords, non résolus, cas minorité correcte et unanimité fausse, ventilés par ensemble/politique/pattern/coalition/caractéristiques. Couverture de régions, ordre et temps humain sont des mesures séparées. À partir de cinq chapitres, un bootstrap par chapitre donne un intervalle descriptif ; zéro erreur observée ne certifie pas la sécurité.

Le rapport fourni est **synthétique, sans calibration réelle** : quatre cas construits, dont une minorité correcte et une unanimité fausse. Il ne mesure aucun CER de production. Le rapport historique LightOn/Surya ne certifie pas cet ensemble : son intersection réellement tenue à l’écart est petite et la comparaison élargie peut être contaminée par l’entraînement. Aucun seuil de ce rapport n’est réutilisé.

Résultats de la vérification locale :

- Backend (25 octobre) : **221 réussis, 1 ignoré** (ancien test nécessitant PostgreSQL externe). Les tests SQL exécutent les fonctions/transactions PL/pgSQL dans PGlite et couvrent rollback forcé, replay sans doublon, baux, droits, conflits de baseline/liste de pages, ordre, protection des Modos et exclusion des pseudo-labels. Ils couvrent aussi les corrections/suppressions Admin, le rejet d’un faux positif existant, la conservation de l’audit et la validation finale atomique limitée au lot.
- Frontend (25 octobre) : **504 réussis / 74 fichiers**. Le scénario intégré simule trois pages, cinq reconnaisseurs, 4/5 sain, minorité correcte, région trouvée seulement par OCR page, troncature, timeout avec reprises bornées, page vide et interruption/rechargement. Les tests UI couvrent groupes, diff aligné, clavier, saisie, incomplet, textless, suppression de cadre et confirmation groupée. Les tests d’exécution vérifient la résidence des modèles, les voies CPU/navigateur/natif, le seuil VRAM et l’annulation sans preuve tardive.
- Python : **18 réussis**, smoke réel ignoré. Rust : **23 réussis**, `cargo check --locked --offline` réussi. Compilation Next de production réussie.
- ESLint global : **42 erreurs préexistantes** (21 dans des sources suivies, vérifiées par comparaison avec `git show HEAD`, et 21 dans des fichiers générés sous `src-tauri/target`). Aucun fichier source modifié/ajouté par cette fonctionnalité ne présente d’erreur ESLint. Les avertissements historiques ne sont pas corrigés dans ce périmètre.

Le smoke natif `desktop_backend/test_batch_real_smoke.py` est désactivé sans `PONEGLYPH_RUN_OCR_SMOKE=1`. Il demande un backend déjà démarré sur loopback, des poids déjà chargés et `PONEGLYPH_SMOKE_IMAGE` pointant vers un crop local explicitement autorisé. Aucun téléchargement n’est déclenché par ce test. Les résultats ci-dessus décrivent la validation initiale.

## Ajouter un moteur

Étendre l’entrée du registre existant avec identité logique, révision exacte, architecture/famille, tâche, convention de coordonnées, prétraitement, prompt/config et ressources. Une autre précision ou un alias du même checkpoint conserve le même `recognizerId`. Implémenter un adaptateur sur un runtime existant avec résultats bornés et métadonnées honnêtes ; ajouter le préflight et le mapping de worker fixe, jamais une URL arbitraire reçue du client. Tester succès/vide/erreur/troncature/version/cancellation avant de proposer la capacité. Un moteur de page reste découverte seule tant qu’une attribution univoque de ses preuves au vote n’est pas explicitement implémentée.
