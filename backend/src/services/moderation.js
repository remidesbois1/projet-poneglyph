const { supabaseAdmin } = require('../config/supabaseClient');
const { chunkArray } = require('../utils/supabaseQueries');
const { iterateById } = require('../utils/keysetPagination');
const { logger } = require('../utils/logger');

const PROPOSED_BUBBLE_STATUS = 'Proposé';
const RPC_CONCURRENCY = 8;
const WRITE_CHUNK_SIZE = 200;
// The bubble was moderated or deleted by someone else in the meantime.
const ALREADY_HANDLED_CODES = new Set(['55000', 'P0002']);

async function listProposedBubbles({ mangaSlug, pageIds }, client = supabaseAdmin) {
  const build = (chunk) => {
    let query = client
      .from('bulles')
      .select('id, id_page, pages!inner(chapitres!inner(tomes!inner(mangas!inner(slug))))')
      .eq('statut', PROPOSED_BUBBLE_STATUS);
    if (mangaSlug) query = query.eq('pages.chapitres.tomes.mangas.slug', mangaSlug);
    if (chunk) query = query.in('id_page', chunk);
    return query;
  };
  if (!pageIds) return Array.fromAsync(iterateById(() => build()));
  const rows = [];
  for (const chunk of chunkArray(pageIds, WRITE_CHUNK_SIZE)) {
    for await (const row of iterateById(() => build(chunk))) rows.push(row);
  }
  return rows;
}

// Each bubble goes through the same checked RPC as a single validation, and leaves the same history row.
async function validateBubbles({ bubbles, actorId, comment }, client = supabaseAdmin) {
  const outcome = { validated: 0, skipped: 0, failed: 0, failedPageIds: new Set() };
  for (const chunk of chunkArray(bubbles, WRITE_CHUNK_SIZE)) {
    const history = [];
    const queue = chunk.values();
    await Promise.all(Array.from({ length: RPC_CONCURRENCY }, async () => {
      for (const bubble of queue) {
        const { data, error } = await client.rpc('moderate_proposed_bubble', {
          p_actor_id: actorId,
          p_bubble_id: bubble.id,
          p_decision: 'validate',
          p_comment: null,
        });
        if (!error) {
          outcome.validated += 1;
          history.push({
            bubble_id: bubble.id,
            user_id: actorId,
            action: 'validate',
            old_data: data?.before ?? null,
            new_data: data?.after ?? null,
            comment,
          });
        } else if (ALREADY_HANDLED_CODES.has(error.code)) {
          outcome.skipped += 1;
        } else {
          outcome.failed += 1;
          outcome.failedPageIds.add(bubble.id_page);
          logger.error('bulk_bubble_validation_failed', { bubble_id: bubble.id, error_code: error.code });
        }
      }
    }));
    if (history.length) {
      const { error } = await client.from('bubble_history').insert(history);
      if (error) logger.error('bubble_history_write_failed', { rows: history.length, error_code: error.code });
    }
  }
  return outcome;
}

// Publishes the proposed bubbles of the pages, then completes only the pages without a failed bubble.
async function approvePages({ pageIds, actorId }, client = supabaseAdmin) {
  const bubbles = await listProposedBubbles({ pageIds }, client);
  const outcome = await validateBubbles({ bubbles, actorId, comment: 'Validée avec sa page' }, client);
  const readyIds = pageIds.filter((id) => !outcome.failedPageIds.has(id));
  const approvedIds = [];
  for (const chunk of chunkArray(readyIds, WRITE_CHUNK_SIZE)) {
    const { data, error } = await client
      .from('pages')
      .update({ statut: 'completed', commentaire_moderation: null })
      .in('id', chunk)
      .eq('statut', 'pending_review')
      .select('id');
    if (error) throw error;
    for (const page of data || []) approvedIds.push(page.id);
  }
  logger.info('pages_approved', { actor_id: actorId, page_ids: approvedIds, published_bubbles: outcome.validated });
  return { approvedIds, publishedBubbles: outcome.validated, failedBubbles: outcome.failed };
}

module.exports = { PROPOSED_BUBBLE_STATUS, approvePages, listProposedBubbles, validateBubbles };
