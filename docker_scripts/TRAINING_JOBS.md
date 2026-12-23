# Training job tracking

Fine-tuning pipelines can record their job state in Supabase.

## Database schema

Apply this migration to Supabase before tracking training jobs:

```text
backend/sql/2026-07-01_add_training_jobs.sql
```

You can verify the migration from the backend package:

```powershell
cd backend
npm run db:check
```

The training helpers in `common_training` update the matching `training_jobs` row. Model versions are not recorded there: `packages/shared/src/model-registry.json` is the reference. Each pipeline records the provider it runs on (`local` or `runpod`), read from the `TRAINING_PROVIDER` environment variable.
