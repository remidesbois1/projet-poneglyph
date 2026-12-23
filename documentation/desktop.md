# Application desktop

Poneglyph Desktop affiche le site `https://poneglyph.fr` dans une fenêtre Tauri et lui ajoute deux capacités : l'OCR local et la connexion ChatGPT. Le site évolue à chaque déploiement ; l'application installée ne change qu'avec une nouvelle version.

| Élément | Rôle |
| --- | --- |
| `frontend/src-tauri/src/navigation.rs` | Pages autorisées dans la fenêtre, liens externes |
| `frontend/src-tauri/src/backend_process.rs` | Démarrage, surveillance et arrêt du serveur Python |
| `frontend/src-tauri/src/local_ocr.rs` | Commandes OCR appelées par le site |
| `frontend/src-tauri/src/chatgpt.rs` | Connexion et appels ChatGPT |
| `desktop_backend/` | Serveur OCR local ([README](../desktop_backend/README.md)) |
| `frontend/src/lib/desktopShell.js` | Accès au shell et contrôle de version, côté site |
| `frontend/src/hooks/useTauriLocalOcr.js` | État des modèles et actions, côté site |

## Contrat entre le site et l'application

`get_desktop_info` renvoie la version de l'application et celle du protocole.

| Protocole | Application | Différences |
| --- | --- | --- |
| 1 | 1.0.x | Pas de `get_desktop_info`. `prompt` obligatoire pour toutes les lectures. Aucun moyen de libérer un modèle. |
| 2 | 1.1.0 | `get_desktop_info` et `unload_local_ocr_models` (avec `model_key` facultatif). `prompt` facultatif : sans lui, le serveur utilise le prompt d'entraînement du modèle. `account_id` n'est plus renvoyé. |

Règles à suivre :

- Le site doit fonctionner avec toutes les versions à partir de `MIN_DESKTOP_PROTOCOL` (`desktopShell.js`). Une commande plus récente que la 1.0.1 est facultative : cacher le bouton ou afficher « Mettez l'application à jour ».
- Changer une commande, un argument ou un résultat impose d'augmenter `PROTOCOL_VERSION` (`src/main.rs`) et de compléter ce tableau.
- Augmenter `MIN_DESKTOP_PROTOCOL` bloque les anciennes applications avec un message en français. Publier d'abord la nouvelle version.
- Une nouvelle commande se déclare dans `src/command_names.rs`, dans `generate_handler!` (`src/main.rs`) et dans les deux fichiers de `capabilities/`. Un test compare la liste et les capabilities.
- Les six commandes `*_local_text_model*` et `*_local_surya_model*` servent uniquement au site déployé avant la 1.1.0. Elles peuvent disparaître dans la version suivante.

Le prompt d'un modèle affiné fait partie du modèle. Le site l'envoie depuis `packages/shared/src/llm-prompts.json`, jamais depuis les prompts modifiables de l'administration.

## Sécurité

- Seuls `https://poneglyph.fr` et `https://www.poneglyph.fr` peuvent appeler les commandes natives. Les origines `localhost:3000` n'existent que dans les builds de développement.
- La fenêtre reste sur ces origines. Les autres liens `https` et `mailto` s'ouvrent dans le navigateur du système.
- Aucune permission des plugins de base de Tauri n'est accordée au site.
- Chaque lancement crée un jeton aléatoire que le serveur Python exige sur toutes ses routes. Il refuse aussi les requêtes venant d'une page web ou d'un autre nom d'hôte.
- Un script injecté sur le site garderait l'accès aux commandes OCR et ChatGPT. Les familles de modèles, le nombre d'appels simultanés (4) et leur rythme (30 par minute) sont bornés, et la connexion ChatGPT demande une confirmation native.

## Démarrage et diagnostic

L'application choisit le premier Python complet parmi `PONEGLYPH_PYTHON`, `python`, `python3` et `py -3`. Si aucun ne convient, l'interface affiche les modules manquants et la commande d'installation. Après un échec, elle attend 20 secondes avant un nouvel essai.

Le journal du serveur se trouve dans `%LOCALAPPDATA%\fr.poneglyph.desktop\logs\ocr-local.log`. Au-delà de 2 Mo, il est archivé au démarrage suivant ; trois archives sont conservées.

Windows arrête le serveur Python avec l'application, même après un plantage. Ouvrir l'application une seconde fois affiche la fenêtre existante.

Un téléchargement interrompu reprend au point d'arrêt. Il faut 512 Mo libres en plus de la taille restante du modèle.

## Accès ChatGPT : fonction expérimentale

La connexion réutilise l'identité du client Codex (`client_id`, en-tête `Originator: codex_cli_rs`) et appelle `https://chatgpt.com/backend-api/codex/responses`. OpenAI ne documente pas cette adresse comme une API publique : elle peut fermer sans préavis, et son usage par une autre application peut être contraire aux conditions d'OpenAI. L'OCR ChatGPT et la reconstruction des descriptions Astra en dépendent.

Pour retirer la fonction de toutes les applications installées, reconstruire et déployer le site avec `NEXT_PUBLIC_CHATGPT_DESKTOP_ENABLED=false`. Les autres moteurs OCR ne sont pas touchés. Un remplacement durable passerait par une clé API OpenAI officielle.

## Développement et tests

```powershell
cd frontend
npm run tauri dev
```

```powershell
# Python : sans PyTorch ni modèle, Python 3.11 ou plus récent
python -m pip install fastapi==0.135.3 uvicorn==0.42.0 pydantic==2.12.5 Pillow==12.2.0 httpx
cd desktop_backend
python -m unittest

# Rust ; --include-ignored démarre aussi le vrai serveur Python
cd ../frontend/src-tauri
cargo clippy --all-targets -- -D warnings
cargo test -- --include-ignored
```

## Publier une version

1. Changer `version` dans `frontend/src-tauri/Cargo.toml`. C'est la seule source : `tauri.conf.json` n'en contient pas.
2. Lancer `.\build_desktop.ps1`. Le script échoue si l'installateur dépasse 20 Mo : des poids ou des données se seraient glissés dans la liste `bundle.resources`.
3. Installer le fichier `Poneglyph_<version>_x64-setup.exe` sur une machine propre, puis tester une lecture et la connexion ChatGPT.
4. Créer la release GitHub avec le tag `desktop-v<version>`.

`.\build_desktop.ps1 -PyInstaller` embarque Python et PyTorch. Le script démarre le serveur obtenu et arrête tout s'il ne répond pas. Ce mode n'a pas encore été validé avec un vrai modèle.

### Mises à jour automatiques et signature

Elles ne sont pas en place : aujourd'hui, chaque utilisateur réinstalle l'application à la main. Elles demandent deux secrets que seul le propriétaire du projet doit créer.

**Mise à jour automatique (gratuite)**

1. Créer la paire de clés, hors du dépôt : `npm run tauri signer generate -- -w "$HOME\.tauri\poneglyph.key"`.
2. Sauvegarder la clé privée et son mot de passe dans un gestionnaire de secrets. Leur perte empêcherait toute mise à jour des applications installées.
3. Ajouter `tauri-plugin-updater` à `Cargo.toml`, puis la clé **publique** et l'adresse du manifeste dans `plugins.updater` de `tauri.conf.json`, avec `bundle.createUpdaterArtifacts` à `true`.
4. Construire avec `TAURI_SIGNING_PRIVATE_KEY` et `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, puis publier l'installateur, sa signature `.sig` et `latest.json` dans la release GitHub.

La vérification doit partir du code Rust au démarrage, sans permission donnée au site. Les versions 1.0.x et 1.1.0 ne se mettront pas à jour seules : la première version avec cette fonction devra être installée à la main.

**Signature Authenticode (payante)**

Sans certificat, Windows SmartScreen peut afficher un avertissement à l'installation. Un certificat de signature de code se configure dans `bundle.windows` (`certificateThumbprint` ou `signCommand`).
