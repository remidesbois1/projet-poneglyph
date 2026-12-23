const util = require('node:util');
const { requestContext } = require('./requestContext');

const REDACTED = '[REDACTED]';
const MAX_DEPTH = 5;
const MAX_KEYS = 50;
const MAX_ARRAY_ITEMS = 25;
const MAX_STRING_LENGTH = 512;
const MAX_STACK_LENGTH = 4_000;
// Redaction runs on a longer excerpt than the one kept, so a cut never exposes half a secret.
const REDACTION_MARGIN = 2_048;
const SECRET_ENV_NAME = /(?:KEY|KEY_ID|SECRET|TOKEN|PASSWORD)$/i;

const SENSITIVE_KEYS = new Set([
  'authorization',
  'cookie',
  'set-cookie',
  'password',
  'passphrase',
  'secret',
  'token',
  'access_token',
  'refresh_token',
  'api_key',
  'apikey',
  'email',
  'user_email',
  'query',
  'raw_query',
  'normalized_query',
  'doc_text',
  'image_url',
  'imageurl',
  'url',
  'originalurl',
  'headers',
  'config',
  'request',
  'response',
]);

function normalizeKey(key) {
  return String(key || '').replace(/[-\s]/g, '_').toLowerCase();
}

function isSensitiveKey(key) {
  const normalized = normalizeKey(key);
  return SENSITIVE_KEYS.has(normalized)
    || normalized.endsWith('_password')
    || normalized.endsWith('_secret')
    || normalized.endsWith('_token')
    || normalized.endsWith('_api_key');
}

let configuredSecrets = null;
function getConfiguredSecrets() {
  configuredSecrets ||= Object.entries(process.env)
    .filter(([name, value]) => SECRET_ENV_NAME.test(name) && value.length >= 12)
    .map(([, value]) => value);
  return configuredSecrets;
}

function redactString(value, maxLength = MAX_STRING_LENGTH) {
  let redacted = value.length > maxLength + REDACTION_MARGIN ? value.slice(0, maxLength + REDACTION_MARGIN) : value;
  for (const secret of getConfiguredSecrets()) {
    if (redacted.includes(secret)) redacted = redacted.replaceAll(secret, REDACTED);
  }
  redacted = redacted
    .replace(/\bBearer\s+[A-Za-z0-9._~+\/-]+=*/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:[\w-]*(?:key|token|secret|password|signature|credential)|code)=)[^&#\s]*/gi, '$1[REDACTED]')
    // JWT, Google, Voyage, OpenAI and Supabase keys, including those sent by users.
    .replace(/\beyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?/g, REDACTED)
    .replace(/\b(?:AIza[\w-]{20,}|AQ\.[\w-]{20,}|(?:sk|pa|sbp|sb_secret|sb_publishable)[-_][\w-]{16,})/g, REDACTED)
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED_EMAIL]');
  return value.length > maxLength && redacted.length > maxLength
    ? `${redacted.slice(0, maxLength)}...[TRUNCATED]`
    : redacted;
}

// The first lines of a stack repeat the message, which has its own field.
function getStackFrames(error) {
  const start = typeof error.stack === 'string' ? error.stack.search(/^\s+at /m) : -1;
  return start === -1 ? undefined : redactString(error.stack.slice(start), MAX_STACK_LENGTH);
}

function sanitizeLogValue(value, options = {}, state = null) {
  const depth = options.depth || 0;
  const key = options.key || '';
  const currentState = state || { seen: new WeakSet() };

  if (isSensitiveKey(key)) return REDACTED;
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactString(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (depth >= MAX_DEPTH) return '[MAX_DEPTH]';

  if (typeof value === 'object') {
    if (currentState.seen.has(value)) return '[CIRCULAR]';
    currentState.seen.add(value);

    if (value instanceof Error) {
      const status = value.status ?? value.statusCode;
      return {
        name: redactString(value.name || 'Error'),
        code: redactString(String(value.code || 'UNEXPECTED_ERROR')),
        status: Number.isInteger(status) ? status : undefined,
        message: redactString(String(value.message || '')),
        stack: getStackFrames(value),
        cause: value.cause === undefined
          ? undefined
          : sanitizeLogValue(value.cause, { depth: depth + 1 }, currentState),
      };
    }

    if (Array.isArray(value)) {
      return value.slice(0, MAX_ARRAY_ITEMS).map((entry) => sanitizeLogValue(
        entry,
        { depth: depth + 1 },
        currentState
      ));
    }

    const sanitized = {};
    for (const [entryKey, entryValue] of Object.entries(value).slice(0, MAX_KEYS)) {
      const safeValue = sanitizeLogValue(
        entryValue,
        { depth: depth + 1, key: entryKey },
        currentState
      );
      if (safeValue !== undefined) sanitized[entryKey] = safeValue;
    }
    return sanitized;
  }

  return redactString(String(value));
}

// Where the shared logger writes. captureConsole() swaps it for the original console methods.
let output = console;
const defaultSink = {
  log: (line) => output.log(line),
  warn: (line) => output.warn(line),
  error: (line) => output.error(line),
};

function createLogger({ sink = defaultSink } = {}) {
  function write(level, event, fields = {}) {
    const record = {
      timestamp: new Date().toISOString(),
      level,
      event: redactString(String(event || 'application_event')),
      request_id: requestContext.getStore()?.requestId,
      ...sanitizeLogValue(fields),
    };
    const writer = level === 'error' ? sink.error : level === 'warn' ? sink.warn : sink.log;
    writer.call(sink, JSON.stringify(record));
    return record;
  }

  return {
    debug: (event, fields) => write('debug', event, fields),
    info: (event, fields) => write('info', event, fields),
    warn: (event, fields) => write('warn', event, fields),
    error: (event, fields) => write('error', event, fields),
  };
}

const logger = createLogger();

/** Turns console.* calls into structured, redacted lines carrying the request id. */
function captureConsole() {
  output = {
    log: console.log.bind(console),
    warn: console.warn.bind(console),
    error: console.error.bind(console),
  };
  for (const [method, level] of [['log', 'info'], ['info', 'info'], ['warn', 'warn'], ['error', 'error']]) {
    console[method] = (...values) => {
      const error = values.find((value) => value instanceof Error);
      const message = values.filter((value) => value !== error)
        .map((value) => (typeof value === 'string' ? value : util.inspect(sanitizeLogValue(value), { breakLength: Infinity })))
        .join(' ');
      logger[level]('console', { message, error });
    };
  }
}

module.exports = {
  REDACTED,
  captureConsole,
  createLogger,
  isSensitiveKey,
  logger,
  redactString,
  sanitizeLogValue,
};
