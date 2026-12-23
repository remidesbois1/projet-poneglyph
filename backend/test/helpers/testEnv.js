// Preloaded before every test file. dotenv never overrides existing variables,
// so a developer's real backend/.env cannot reach the test suite.
Object.assign(process.env, {
  NODE_ENV: 'test',
  SUPABASE_URL: 'http://127.0.0.1:9',
  SUPABASE_ANON_KEY: 'test-anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-key',
  R2_ENDPOINT: 'http://127.0.0.1:9',
  R2_ACCESS_KEY_ID: 'test-access-key',
  R2_SECRET_ACCESS_KEY: 'test-secret-key',
  R2_BUCKET_NAME: 'test-public',
  R2_PAGES_BUCKET_NAME: 'test-pages',
  R2_PUBLIC_URL: 'https://media.example.test',
  VOYAGE_API_KEY: 'test-voyage-key',
  GOOGLE_API_KEY: 'test-google-key',
});
