const { isIP } = require('node:net');
const { z } = require('zod');
const inputLimits = require('@poneglyph/shared/input-limits.json');
const { positiveIdSchema } = require('./requestSchemas');

const MAX_NUMBER = 100_000;
const catalogNumberSchema = z.coerce.number().int().positive().max(MAX_NUMBER);
const titleSchema = z.string().trim().min(1).max(inputLimits.chapterTitleLength);

const tomeCreateSchema = z.object({ numero: catalogNumberSchema, titre: titleSchema }).strict();

const catalogPatchSchema = z.object({
  numero: catalogNumberSchema.optional(),
  titre: titleSchema.optional(),
}).strict().refine((value) => Object.keys(value).length > 0, { message: 'Indiquez un numéro ou un titre.' });

const catalogDeleteQuerySchema = z.object({
  force: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
});

function hasUniqueValues(items, key) {
  return new Set(items.map((item) => item[key])).size === items.length;
}

const batchPagesSchema = z.object({
  tome_id: positiveIdSchema,
  chapters: z.array(z.object({
    numero: catalogNumberSchema,
    titre: titleSchema,
    pages: z.array(z.object({
      numero_page: z.number().int().positive().max(MAX_NUMBER),
      url_image: z.string().min(1).max(2_048),
    }).strict()).min(1).max(inputLimits.chapterArchivePages)
      .refine((pages) => hasUniqueValues(pages, 'numero_page'), { message: 'Un numéro de page est présent deux fois.' })
      .refine((pages) => hasUniqueValues(pages, 'url_image'), { message: 'Une image est utilisée par deux pages.' }),
  }).strict()).min(1).max(200)
    .refine((chapters) => hasUniqueValues(chapters, 'numero'), { message: 'Un numéro de chapitre est présent deux fois.' }),
}).strict();

const pageUploadBodySchema = z.object({
  key: z.string().min(1).max(900),
  import_id: z.uuid().optional(),
}).strict();

const coverBodySchema = z.object({
  type: z.enum(['manga', 'tome']),
  id: positiveIdSchema,
}).strict();

const ipSchema = z.string().trim().refine((value) => isIP(value) !== 0, { message: 'Adresse IP invalide.' });
const bannedIpSchema = z.object({ ip: ipSchema, reason: z.string().trim().max(500).nullish() }).strict();
const bannedIpParamsSchema = z.object({ ip: z.string().trim().min(1).max(100) }).strict();

// `description` is validated by normalizePageDescription, which also reads JSON strings.
const descriptionSchema = z.union([z.string().min(1), z.looseObject({})]);
const pageDescriptionBodySchema = z.object({ id_page: positiveIdSchema, description: descriptionSchema });
const backfillParamsSchema = z.object({ provider: z.enum(['voyage', 'gemini', 'f2llm']) }).strict();

module.exports = {
  backfillParamsSchema,
  bannedIpParamsSchema,
  bannedIpSchema,
  batchPagesSchema,
  catalogDeleteQuerySchema,
  catalogPatchSchema,
  coverBodySchema,
  pageDescriptionBodySchema,
  pageUploadBodySchema,
  tomeCreateSchema,
};
