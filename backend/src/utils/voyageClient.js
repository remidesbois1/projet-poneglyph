const axios = require('axios');
const { logger } = require('./logger');

const VOYAGE_API_URL_EMBED = 'https://api.voyageai.com/v1/embeddings';
const VOYAGE_API_URL_RERANK = 'https://api.voyageai.com/v1/rerank';
const VOYAGE_MODEL_EMBED = 'voyage-4-large';
const VOYAGE_MODEL_RERANK = 'rerank-2.5';
const VOYAGE_TIMEOUT_MS = 10_000;

// Axios errors carry the Authorization header and the user's query: never let them reach a log.
function toSafeVoyageError(error, operation) {
    const status = error?.response?.status;
    const safeError = new Error(`Voyage ${operation} failed${status ? ` with status ${status}` : ''}.`);
    safeError.code = error?.code || 'VOYAGE_REQUEST_FAILED';
    if (status) safeError.response = { status };
    return safeError;
}

async function generateVoyageEmbedding(text, inputType = null, { signal } = {}) {
    const apiKey = process.env.VOYAGE_API_KEY;
    if (!apiKey) {
        throw new Error('VOYAGE_API_KEY is not defined in environment variables.');
    }

    try {
        const payload = {
            model: VOYAGE_MODEL_EMBED,
            input: [text],
            output_dimension: 1024
        };

        if (inputType) {
            payload.input_type = inputType;
        }

        const response = await axios.post(
            VOYAGE_API_URL_EMBED,
            payload,
            {
                timeout: VOYAGE_TIMEOUT_MS,
                signal,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`
                }
            }
        );

        if (response.data && response.data.data && response.data.data.length > 0) {
            return response.data.data[0].embedding;
        } else {
            throw new Error('No embedding returned from Voyage AI.');
        }
    } catch (error) {
        if (signal?.aborted) throw signal.reason;
        logger.error('voyage_embedding_failed', {
            error_code: error?.code || error?.response?.status || error?.name || 'VOYAGE_EMBEDDING_FAILED',
        });
        throw toSafeVoyageError(error, 'embedding');
    }
}


/**
 * Reranks a list of documents using Voyage AI.
 * @param {string} query - The search query.
 * @param {Array<string>} documents - The list of document texts to rerank.
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<Array<{index: number, relevance_score: number}>>} - The reranked results.
 */
async function rerankVoyage(query, documents, { signal } = {}) {
    const apiKey = process.env.VOYAGE_API_KEY;
    if (!apiKey) {
        throw new Error('VOYAGE_API_KEY is not defined in environment variables.');
    }

    try {
        const payload = {
            model: VOYAGE_MODEL_RERANK,
            query: query,
            documents: documents,
            top_k: documents.length
        };

        const response = await axios.post(
            VOYAGE_API_URL_RERANK,
            payload,
            {
                timeout: VOYAGE_TIMEOUT_MS,
                signal,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${apiKey}`
                }
            }
        );

        if (response.data && response.data.data) {
            return response.data.data;
        } else {
            throw new Error('No reranking results returned from Voyage AI.');
        }
    } catch (error) {
        if (signal?.aborted) throw signal.reason;
        logger.error('voyage_reranking_failed', {
            error_code: error?.code || error?.response?.status || error?.name || 'VOYAGE_RERANK_FAILED',
        });
        throw toSafeVoyageError(error, 'reranking');
    }
}

module.exports = { generateVoyageEmbedding, rerankVoyage };
