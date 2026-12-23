const { supabaseAdmin } = require('../config/supabaseClient');

function throwOnError(error) {
  if (error) throw error;
}

const ACTIVE_STATUSES = ['receiving', 'queued', 'processing'];

function createChapterImportRepository({ client = supabaseAdmin } = {}) {
  async function closeJob({ jobId, actorId, from }, values) {
    const now = new Date().toISOString();
    const { data, error } = await client
      .from('chapter_import_jobs')
      .update({ ...values, lease_owner: null, lease_expires_at: null, finished_at: now, updated_at: now })
      .eq('id', jobId)
      .eq('created_by', actorId)
      .in('status', from)
      .select()
      .maybeSingle();
    throwOnError(error);
    return data;
  }

  return {
    async begin(input) {
      const { data, error } = await client.rpc('begin_chapter_import', {
        p_idempotency_key: input.idempotencyKey,
        p_request_hash: input.requestHash,
        p_actor_id: input.actorId,
        p_tome_id: input.tomeId,
        p_chapter_number: input.chapterNumber,
        p_chapter_title: input.chapterTitle,
        p_archive_bucket: input.archiveBucket,
        p_archive_sha256: input.archiveSha256,
        p_archive_bytes: input.archiveBytes,
        p_total_entries: input.totalEntries,
        p_total_pages: input.totalPages,
      });
      throwOnError(error);
      return data;
    },

    async queue(jobId, actorId) {
      const { data, error } = await client.rpc('queue_chapter_import', {
        p_job_id: jobId,
        p_actor_id: actorId,
      });
      throwOnError(error);
      return data;
    },

    async claim(workerId, leaseSeconds) {
      const { data, error } = await client.rpc('claim_chapter_import', {
        p_worker_id: workerId,
        p_lease_seconds: leaseSeconds,
      });
      throwOnError(error);
      return data;
    },

    async updateProgress(jobId, workerId, manifest, leaseSeconds) {
      const { data, error } = await client.rpc('update_chapter_import_progress', {
        p_job_id: jobId,
        p_worker_id: workerId,
        p_processed_pages: manifest.length,
        p_manifest: manifest,
        p_lease_seconds: leaseSeconds,
      });
      throwOnError(error);
      return data;
    },

    async heartbeat(jobId, workerId, leaseSeconds) {
      const { error } = await client.rpc('heartbeat_chapter_import', {
        p_job_id: jobId,
        p_worker_id: workerId,
        p_lease_seconds: leaseSeconds,
      });
      throwOnError(error);
    },

    async finalize(jobId, workerId, manifest) {
      const { data, error } = await client.rpc('finalize_chapter_import', {
        p_job_id: jobId,
        p_worker_id: workerId,
        p_pages: manifest,
      });
      throwOnError(error);
      return data;
    },

    async fail(jobId, workerId, failure) {
      const { data, error } = await client.rpc('fail_chapter_import', {
        p_job_id: jobId,
        p_worker_id: workerId,
        p_error_code: failure.code,
        p_error_message: failure.message,
        p_retryable: failure.retryable,
      });
      throwOnError(error);
      return data;
    },

    async get(jobId, actorId) {
      const { data, error } = await client
        .from('chapter_import_jobs')
        .select('*')
        .eq('id', jobId)
        .eq('created_by', actorId)
        .maybeSingle();
      throwOnError(error);
      return data;
    },

    async findActive({ tomeId, chapterNumber, actorId }) {
      const { data, error } = await client
        .from('chapter_import_jobs')
        .select('*')
        .eq('tome_id', tomeId)
        .eq('chapter_number', chapterNumber)
        .eq('created_by', actorId)
        .in('status', ACTIVE_STATUSES)
        .maybeSingle();
      throwOnError(error);
      return data;
    },

    // The archive never reached the storage: free the chapter now instead of waiting for the expiry.
    async failReception(jobId, actorId) {
      return closeJob({ jobId, actorId, from: ['receiving'] }, {
        status: 'failed',
        error_code: 'RECEPTION_FAILED',
        error_message: 'L’archive n’a pas pu être enregistrée dans le stockage. Relancez l’import.',
      });
    },

    // Returns null when the job is already finished. A worker holding the job loses its lease,
    // so its next checkpoint is refused by the database.
    async cancel(jobId, actorId) {
      return closeJob({ jobId, actorId, from: ACTIVE_STATUSES }, { status: 'cancelled' });
    },

    // Gives a job back when the process stops, without using one of its attempts.
    async release(job, workerId) {
      const { error } = await client
        .from('chapter_import_jobs')
        .update({
          status: 'queued',
          lease_owner: null,
          lease_expires_at: null,
          attempt_count: Math.max(0, Number(job.attempt_count) - 1),
          next_attempt_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', job.id)
        .eq('status', 'processing')
        .eq('lease_owner', workerId);
      throwOnError(error);
    },

    async listCleanupJobs(limit = 10) {
      const { data, error } = await client
        .from('chapter_import_jobs')
        .select('id, status, archive_bucket, archive_key')
        .in('status', ['completed', 'failed', 'cancelled'])
        .is('source_deleted_at', null)
        .order('finished_at', { ascending: true })
        .limit(limit);
      throwOnError(error);
      return data || [];
    },

    async reapStale(limit = 25) {
      const { data, error } = await client.rpc('reap_stale_chapter_imports', { p_limit: limit });
      throwOnError(error);
      return Number(data) || 0;
    },

    async markSourceDeleted(jobId) {
      const { error } = await client.rpc('mark_chapter_import_source_deleted', { p_job_id: jobId });
      throwOnError(error);
    },
  };
}

// Until 2026-08-01_add_resumable_chapter_imports.sql is applied, the table and its functions are absent.
function isMissingChapterImportSchema(error) {
  return ['PGRST202', 'PGRST205', '42P01', '42883'].includes(error?.code);
}

module.exports = { createChapterImportRepository, isMissingChapterImportSchema };
