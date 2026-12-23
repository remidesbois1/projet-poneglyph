const { z } = require('zod');
const { parseTrustedProxyCidrs } = require('./trustedProxy');

const optionalText = z.string().optional();
const optionalUrl = z.url({ protocol: /^https?$/ }).optional();

const envSchema = z.object({
  NODE_ENV: optionalText,
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  SOURCE_COMMIT: optionalText,
  SUPABASE_URL: z.url({ protocol: /^https?$/ }),
  SUPABASE_ANON_KEY: z.string(),
  SUPABASE_SERVICE_ROLE_KEY: z.string(),
  R2_ENDPOINT: optionalUrl,
  R2_ACCESS_KEY_ID: optionalText,
  R2_SECRET_ACCESS_KEY: optionalText,
  R2_BUCKET_NAME: optionalText,
  R2_PAGES_BUCKET_NAME: optionalText,
  R2_PUBLIC_URL: optionalUrl,
  GOOGLE_API_KEY: optionalText,
  VOYAGE_API_KEY: optionalText,
  ALLOWED_ORIGINS: optionalText,
  TRUSTED_PROXY_CIDRS: optionalText,
  CHAPTER_IMPORT_WORKER_ENABLED: optionalText,
});

const REQUIRED_IN_PRODUCTION = [
  'R2_ENDPOINT',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
  'R2_BUCKET_NAME',
  'R2_PAGES_BUCKET_NAME',
  'R2_PUBLIC_URL',
];
// Search degrades without these keys, but the API can still serve the rest.
const RECOMMENDED = ['GOOGLE_API_KEY', 'VOYAGE_API_KEY'];

class InvalidEnvironmentError extends Error {
  constructor(problems) {
    super(`Invalid environment: ${problems.join('; ')}`);
    this.name = 'InvalidEnvironmentError';
    this.code = 'INVALID_ENVIRONMENT';
    this.problems = problems;
  }
}

// Problems name the variables, never their values.
function loadEnv(source = process.env) {
  const values = {};
  for (const name of Object.keys(envSchema.shape)) {
    // A variable left blank in Coolify or in .env counts as missing.
    if (source[name]?.trim()) values[name] = source[name];
  }

  const parsed = envSchema.safeParse(values);
  const problems = parsed.success ? [] : parsed.error.issues.map((issue) => {
    const name = issue.path.join('.');
    return values[name] === undefined ? `${name} is missing` : `${name} is invalid (${issue.message})`;
  });

  const isProduction = values.NODE_ENV === 'production';
  if (isProduction) {
    for (const name of REQUIRED_IN_PRODUCTION) {
      if (values[name] === undefined) problems.push(`${name} is missing`);
    }
  }

  let trustedProxies = null;
  try {
    trustedProxies = parseTrustedProxyCidrs(values.TRUSTED_PROXY_CIDRS) || null;
  } catch (error) {
    problems.push(`TRUSTED_PROXY_CIDRS is invalid (${error.message})`);
  }
  if (problems.length > 0) throw new InvalidEnvironmentError(problems);

  return Object.freeze({
    isProduction,
    port: parsed.data.PORT,
    commit: values.SOURCE_COMMIT || null,
    allowedOrigins: (values.ALLOWED_ORIGINS || '').split(',').map((origin) => origin.trim()).filter(Boolean),
    trustedProxies,
    chapterImportWorkerEnabled: values.CHAPTER_IMPORT_WORKER_ENABLED !== 'false',
    missingRecommended: RECOMMENDED.filter((name) => values[name] === undefined),
  });
}

module.exports = { InvalidEnvironmentError, loadEnv };
