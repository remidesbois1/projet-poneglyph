const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseKey) {
  throw new Error("Supabase URL or Key not found. Please check your .env file.");
}

// Server clients are shared by every request: they must never hold a user session.
const STATELESS_AUTH = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };

const supabase = createClient(supabaseUrl, supabaseKey, STATELESS_AUTH);

const supabaseAdmin = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
  STATELESS_AUTH
);

// signInWithPassword keeps the session in memory even without persistence, so each login gets its own client.
function createLoginClient() {
  return createClient(supabaseUrl, supabaseKey, STATELESS_AUTH);
}

module.exports = { supabase, supabaseAdmin, createLoginClient };