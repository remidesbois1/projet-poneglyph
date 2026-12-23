const PUBLIC_API_VERSIONS = Object.freeze({
  v2: Object.freeze({ status: 'stable', recommended: true }),
  v1: Object.freeze({ status: 'deprecated', recommended: false }),
});

const PUBLIC_API_ROUTE_PATHS = Object.freeze({
  v1: Object.freeze([
    '/v1/status',
    '/v1/tomes',
    '/v1/tomes/{tomeNumero}/chapters',
    '/v1/search',
    '/v1/stats',
    '/v1/quotes/random',
    '/v1/chapters/{numero}',
    '/v1/chapters/{chapterNo}/pages/{pageNo}',
  ]),
  v2: Object.freeze([
    '/v2/series',
    '/v2/series/{seriesSlug}/volumes',
    '/v2/series/{seriesSlug}/volumes/{volumeNumber}/chapters',
    '/v2/series/{seriesSlug}/chapters/{chapterNumber}/pages/{pageNumber}',
  ]),
});

const response = (description, schema, example) => ({
  description,
  content: { 'application/json': example === undefined ? { schema } : { schema, example } },
});
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const rateLimitHeaders = {
  'RateLimit-Limit': { description: 'Requests allowed per window.', schema: { type: 'integer' }, example: 500 },
  'RateLimit-Remaining': { description: 'Requests left in the current window.', schema: { type: 'integer' }, example: 499 },
  'RateLimit-Reset': { description: 'Seconds until the window resets.', schema: { type: 'integer' }, example: 900 },
};
const errorResponses = {
  400: response('Invalid route or query parameters.', ref('Error'), { error: 'page_size is outside the supported range.' }),
  403: response('This IP address is banned from the API.', ref('Error'), { error: 'Access denied.' }),
  404: response('Unknown or unpublished resource.', ref('Error'), { error: 'Volume not found.' }),
  429: {
    ...response(
      'Rate limit reached: 500 requests per 15 minutes per IP address, shared by v1, v2 and /openapi.json. Wait for Retry-After seconds.',
      ref('Error'),
      { error: 'Too many requests, please try again later.' }
    ),
    headers: {
      ...rateLimitHeaders,
      'Retry-After': { description: 'Seconds to wait before the next request.', schema: { type: 'integer' }, example: 900 },
    },
  },
  500: response('Internal server error.', ref('Error'), { error: 'Internal Server Error' }),
};
const seriesExample = { id: 1, slug: 'one-piece', title: 'One Piece' };
const volumeExample = { id: 11, number: 1, title: 'Romance Dawn', series_id: 1, series_slug: 'one-piece' };
const paginationExample = (path) => ({
  pagination: { page: 1, page_size: 50, total_items: 1, total_pages: 1 },
  links: {
    self: `${path}?page=1&page_size=50`,
    first: `${path}?page=1&page_size=50`,
    previous: null,
    next: null,
    last: `${path}?page=1&page_size=50`,
  },
});
const ok = (description, schema, example) => ({ ...response(description, schema, example), headers: rateLimitHeaders });
const pathParameter = (name, description) => ({
  name,
  in: 'path',
  required: true,
  description,
  example: name === 'seriesSlug' ? 'one-piece' : 1,
  schema: name === 'seriesSlug'
    ? { type: 'string', pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$', maxLength: 100 }
    : { type: 'integer', minimum: 1, maximum: 100000 },
});
const paginationParameters = [
  {
    name: 'page',
    in: 'query',
    description: 'One-based result page.',
    schema: { type: 'integer', minimum: 1, default: 1 },
  },
  {
    name: 'page_size',
    in: 'query',
    description: 'Number of results per page.',
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
  },
];

function legacyOperation(operationId, summary, { parameters = [] } = {}) {
  return {
    operationId,
    summary,
    deprecated: true,
    tags: ['Legacy v1'],
    parameters,
    responses: {
      200: {
        ...ok('Legacy response. Its shape is frozen for compatibility.', { type: 'object', additionalProperties: true }),
        headers: {
          ...rateLimitHeaders,
          Deprecation: { description: 'Date v1 was deprecated (RFC 9745).', schema: { type: 'string' } },
          Sunset: { description: 'Date after which v1 may be removed (RFC 8594).', schema: { type: 'string' } },
        },
      },
      ...errorResponses,
    },
  };
}

const publicApiSpec = Object.freeze({
  openapi: '3.1.0',
  info: {
    title: 'Projet Poneglyph Public API',
    version: '2.0.0',
    description: [
      'Read-only public access to validated manga indexing data. No key or account is needed.',
      'Start with `GET /v2/series` to discover the slugs, then list volumes, chapters and pages.',
      'Every relative URL in a response (`image_url`, `links.*`) is relative to the server root: prefix it with the server URL.',
      'Limit: 500 requests per 15 minutes per IP address. The `RateLimit-*` response headers tell what is left.',
      'Page images are blurred on purpose: only the validated bubbles stay readable.',
      'v1 only serves One Piece and is deprecated: see its `Sunset` header.',
      'Example: `curl https://api.poneglyph.fr/v2/series/one-piece/chapters/1/pages/3`',
    ].join('\n\n'),
  },
  servers: [{ url: 'https://api.poneglyph.fr', description: 'Production' }],
  tags: [
    { name: 'Public v2', description: 'Stable, series-scoped endpoints.' },
    { name: 'Legacy v1', description: 'Deprecated compatibility endpoints; no new integrations should depend on them.' },
  ],
  paths: {
    '/openapi.json': {
      get: {
        operationId: 'getPublicApiContract',
        summary: 'Download the public API contract',
        tags: ['Public v2'],
        responses: {
          200: ok('OpenAPI 3.1 document.', { type: 'object' }),
          403: errorResponses[403],
          429: errorResponses[429],
        },
      },
    },
    '/v1/status': { get: legacyOperation('getLegacyStatus', 'Get legacy API status') },
    '/v1/tomes': { get: legacyOperation('listLegacyVolumes', 'List One Piece volumes') },
    '/v1/tomes/{tomeNumero}/chapters': {
      get: legacyOperation('listLegacyVolumeChapters', 'List the chapters of a One Piece volume', {
        parameters: [pathParameter('tomeNumero', 'Legacy volume number.')],
      }),
    },
    '/v1/search': {
      get: legacyOperation('searchLegacyBubbles', 'Search validated One Piece bubbles', {
        parameters: [
          { name: 'q', in: 'query', required: true, schema: { type: 'string', minLength: 2, maxLength: 500 } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50, default: 20 } },
        ],
      }),
    },
    '/v1/stats': { get: legacyOperation('getLegacyStats', 'Get One Piece statistics') },
    '/v1/quotes/random': {
      get: legacyOperation('getLegacyRandomQuote', 'Get a random validated One Piece quote', {
        parameters: [{ name: 'min_length', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 500, default: 15 } }],
      }),
    },
    '/v1/chapters/{numero}': {
      get: legacyOperation('getLegacyChapter', 'Get a One Piece chapter', {
        parameters: [pathParameter('numero', 'Legacy chapter number.')],
      }),
    },
    '/v1/chapters/{chapterNo}/pages/{pageNo}': {
      get: legacyOperation('getLegacyChapterPage', 'Get a page of a One Piece chapter', {
        parameters: [
          pathParameter('chapterNo', 'Legacy chapter number.'),
          pathParameter('pageNo', 'Page number.'),
        ],
      }),
    },
    '/v2/series': {
      get: {
        operationId: 'listSeries',
        summary: 'List the published series and their slugs',
        tags: ['Public v2'],
        parameters: paginationParameters,
        responses: {
          200: ok('A paginated series collection.', ref('SeriesCollection'), {
            data: [seriesExample],
            ...paginationExample('/v2/series'),
          }),
          400: errorResponses[400],
          403: errorResponses[403],
          429: errorResponses[429],
          500: errorResponses[500],
        },
      },
    },
    '/v2/series/{seriesSlug}/volumes': {
      get: {
        operationId: 'listSeriesVolumes',
        summary: 'List the volumes of a series',
        tags: ['Public v2'],
        parameters: [pathParameter('seriesSlug', 'Stable series slug, from GET /v2/series.'), ...paginationParameters],
        responses: {
          200: ok('A paginated volume collection.', ref('VolumeCollection'), {
            series: seriesExample,
            data: [volumeExample],
            ...paginationExample('/v2/series/one-piece/volumes'),
          }),
          ...errorResponses,
        },
      },
    },
    '/v2/series/{seriesSlug}/volumes/{volumeNumber}/chapters': {
      get: {
        operationId: 'listSeriesVolumeChapters',
        summary: 'List chapters in a series volume',
        tags: ['Public v2'],
        parameters: [
          pathParameter('seriesSlug', 'Stable series slug.'),
          pathParameter('volumeNumber', 'Volume number inside the series.'),
          ...paginationParameters,
        ],
        responses: {
          200: ok('A paginated chapter collection.', ref('ChapterCollection'), {
            series: seriesExample,
            volume: volumeExample,
            data: [{
              id: 21,
              series_id: 1,
              series_slug: 'one-piece',
              volume_id: 11,
              volume_number: 1,
              chapter_number: 1,
              title: 'Romance Dawn',
            }],
            ...paginationExample('/v2/series/one-piece/volumes/1/chapters'),
          }),
          ...errorResponses,
        },
      },
    },
    '/v2/series/{seriesSlug}/chapters/{chapterNumber}/pages/{pageNumber}': {
      get: {
        operationId: 'getSeriesChapterPage',
        summary: 'Get a page and its validated bubbles inside a series',
        tags: ['Public v2'],
        parameters: [
          pathParameter('seriesSlug', 'Stable series slug.'),
          pathParameter('chapterNumber', 'Chapter number inside the series.'),
          pathParameter('pageNumber', 'Page number inside the chapter.'),
          ...paginationParameters,
        ],
        responses: {
          200: ok('A page with a paginated list of validated bubbles.', ref('PageResponse'), {
            data: {
              id: 31,
              series_id: 1,
              series_slug: 'one-piece',
              volume_id: 11,
              volume_number: 1,
              chapter_id: 21,
              chapter_number: 1,
              page_number: 3,
              image_url: '/api/pages/31/image',
              metadata: { arc: 'Romance Dawn', characters: ['Luffy', 'Shanks'] },
              bubbles: [{ id: 41, content: 'Je serai le roi des pirates !', order: 1 }],
            },
            ...paginationExample('/v2/series/one-piece/chapters/1/pages/3'),
          }),
          409: response('The chapter number is duplicated inside the requested series.', ref('Error'), {
            error: 'Chapter number is ambiguous inside this series.',
            code: 'AMBIGUOUS_CHAPTER_NUMBER',
          }),
          ...errorResponses,
        },
      },
    },
  },
  components: {
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: { type: 'string' },
          code: { type: 'string' },
        },
        additionalProperties: false,
      },
      Pagination: {
        type: 'object',
        required: ['page', 'page_size', 'total_items', 'total_pages'],
        properties: {
          page: { type: 'integer', minimum: 1 },
          page_size: { type: 'integer', minimum: 1, maximum: 100 },
          total_items: { type: 'integer', minimum: 0 },
          total_pages: { type: 'integer', minimum: 0 },
        },
        additionalProperties: false,
      },
      PaginationLinks: {
        type: 'object',
        required: ['self', 'first', 'previous', 'next', 'last'],
        properties: {
          self: { type: ['string', 'null'], description: 'Links are paths relative to the server root.' },
          first: { type: ['string', 'null'] },
          previous: { type: ['string', 'null'] },
          next: { type: ['string', 'null'] },
          last: { type: ['string', 'null'] },
        },
        additionalProperties: false,
      },
      Series: {
        type: 'object',
        required: ['id', 'slug', 'title'],
        properties: {
          id: { type: 'integer' },
          slug: { type: 'string' },
          title: { type: 'string' },
        },
        additionalProperties: false,
      },
      Volume: {
        type: 'object',
        required: ['id', 'number', 'series_id', 'series_slug'],
        properties: {
          id: { type: 'integer' },
          number: { type: 'integer' },
          title: { type: ['string', 'null'] },
          series_id: { type: 'integer' },
          series_slug: { type: 'string' },
        },
        additionalProperties: false,
      },
      SeriesCollection: {
        type: 'object',
        required: ['data', 'pagination', 'links'],
        properties: {
          data: { type: 'array', items: ref('Series') },
          pagination: ref('Pagination'),
          links: ref('PaginationLinks'),
        },
        additionalProperties: false,
      },
      VolumeCollection: {
        type: 'object',
        required: ['series', 'data', 'pagination', 'links'],
        properties: {
          series: ref('Series'),
          data: { type: 'array', items: ref('Volume') },
          pagination: ref('Pagination'),
          links: ref('PaginationLinks'),
        },
        additionalProperties: false,
      },
      Chapter: {
        type: 'object',
        required: ['id', 'series_id', 'series_slug', 'volume_id', 'volume_number', 'chapter_number'],
        properties: {
          id: { type: 'integer' },
          series_id: { type: 'integer' },
          series_slug: { type: 'string' },
          volume_id: { type: 'integer' },
          volume_number: { type: 'integer' },
          chapter_number: { type: 'integer' },
          title: { type: ['string', 'null'] },
        },
        additionalProperties: false,
      },
      ChapterCollection: {
        type: 'object',
        required: ['series', 'volume', 'data', 'pagination', 'links'],
        properties: {
          series: ref('Series'),
          volume: ref('Volume'),
          data: { type: 'array', items: ref('Chapter') },
          pagination: ref('Pagination'),
          links: ref('PaginationLinks'),
        },
        additionalProperties: false,
      },
      PublicMetadata: {
        type: 'object',
        required: ['arc', 'characters'],
        properties: {
          arc: { type: ['string', 'null'] },
          characters: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
      Bubble: {
        type: 'object',
        required: ['id', 'content', 'order'],
        properties: {
          id: { type: 'integer' },
          content: { type: 'string' },
          order: { type: ['integer', 'null'] },
        },
        additionalProperties: false,
      },
      Page: {
        type: 'object',
        required: [
          'id', 'series_id', 'series_slug', 'volume_id', 'volume_number',
          'chapter_id', 'chapter_number', 'page_number', 'image_url', 'metadata', 'bubbles',
        ],
        properties: {
          id: { type: 'integer' },
          series_id: { type: 'integer' },
          series_slug: { type: 'string' },
          volume_id: { type: 'integer' },
          volume_number: { type: 'integer' },
          chapter_id: { type: 'integer' },
          chapter_number: { type: 'integer' },
          page_number: { type: 'integer' },
          image_url: {
            type: 'string',
            description: 'Path of the public AVIF image, relative to the server root. The artwork is blurred and only the validated bubbles stay sharp. Append /thumbnail?width=160, 320, 640 or 1280 for a smaller version.',
          },
          metadata: ref('PublicMetadata'),
          bubbles: { type: 'array', items: ref('Bubble') },
        },
        additionalProperties: false,
      },
      PageResponse: {
        type: 'object',
        required: ['data', 'pagination', 'links'],
        properties: {
          data: ref('Page'),
          pagination: ref('Pagination'),
          links: ref('PaginationLinks'),
        },
        additionalProperties: false,
      },
    },
  },
});

module.exports = { PUBLIC_API_ROUTE_PATHS, PUBLIC_API_VERSIONS, publicApiSpec };
