# Recherche locale F2LLM

Le mode local de la recherche calcule le vecteur de la requête dans le navigateur, sans envoyer le texte à Voyage AI ni à Google. Il est **expérimental** : la majorité des pages n’a pas de vecteur F2LLM, et ses résultats sont donc incomplets.

## Modèle

[`Remidesbois/poneglyph-f2llm-v2-160m-retrieval`](https://huggingface.co/Remidesbois/poneglyph-f2llm-v2-160m-retrieval) est un ajustement de `codefuse-ai/F2LLM-v2-160M` (637 Mo, vecteurs de 640 valeurs). Sa révision et l’empreinte du fichier sont dans le registre, à l’entrée `f2llm-retrieval`.

Selon sa fiche, il a été entraîné sur 1 060 pages et 4 432 paires, dont une partie vient des anciennes recherches du site et des avis des utilisateurs. Les données d’entraînement ne sont pas publiées. La fiche annonce un Hit@10 de 0,944 sur 485 requêtes de test, mais aucun fichier de résultats ne permet de le vérifier.

## Fonctionnement

1. Un worker charge le modèle et ajoute le préfixe du prompt `embedding_query_f2llm`. Ce préfixe fait partie de l’entraînement : ne pas le modifier.
2. Le vecteur est envoyé à `POST /api/search/f2llm-local`.
3. La base compare ce vecteur à `pages.embedding_f2llm`.

## Installer le modèle pour l’API

L’API en a besoin seulement pour calculer les vecteurs des pages. L’image Docker ne le contient pas ; sans lui, l’API ignore F2LLM.

```bash
pip install huggingface_hub
hf download Remidesbois/poneglyph-f2llm-v2-160m-retrieval \
  --revision e895f568e643935a602b92be0302729dbbd2ab3e \
  --local-dir backend/models/f2llm-v2-160m-one-piece-retrieval
```

`F2LLM_MODEL_PATH` permet un autre emplacement. Calculer ensuite les vecteurs manquants, ce qui écrit dans la base configurée dans `backend/.env` :

```bash
npm run backfill:f2llm --workspace=backend
```

La [reconstruction Astra](reconstruction-astra.md) efface le vecteur F2LLM des pages qu’elle traite, car il décrit l’ancienne description. Relancer le calcul après elle.

## Critère de sortie

Garder ce mode s’il retrouve la bonne page presque aussi souvent que Voyage et Gemini sur un même jeu de requêtes, avec toutes les pages indexées. Sinon, retirer l’option, la route et la colonne ensemble.
