import { createClient } from '@supabase/supabase-js';

const rawSupabaseUrl = (import.meta.env.VITE_SUPABASE_URL || '').trim();
const rawSupabaseAnonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY || '').trim();

function isValidHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export const isSupabaseConfigured = Boolean(
  rawSupabaseUrl &&
  rawSupabaseAnonKey &&
  isValidHttpUrl(rawSupabaseUrl) &&
  !rawSupabaseUrl.includes('mock') &&
  !rawSupabaseUrl.includes('your-project') &&
  !rawSupabaseAnonKey.includes('mock') &&
  !rawSupabaseAnonKey.includes('your-') &&
  rawSupabaseAnonKey.length >= 20
);

if (!isSupabaseConfigured) {
  console.warn(
    '[Auth] Supabase client is not configured with real VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY; falling back to local demo mode.'
  );
}

const supabaseUrl = isSupabaseConfigured ? rawSupabaseUrl : 'https://mock-trippilot.supabase.co';
const supabaseAnonKey = isSupabaseConfigured ? rawSupabaseAnonKey : 'mock-anon-key';

/**
 * Extracts the safe Supabase project host/ref (never exposes API keys).
 */
export function getSupabaseProjectRef(): string | null {
  if (!isSupabaseConfigured) return null;
  try {
    const host = new URL(rawSupabaseUrl).hostname;
    return host.split('.')[0] || host;
  } catch {
    return null;
  }
}

/**
 * Checks whether a token matches the configured Supabase anon key so it is never
 * accidentally sent as a user Bearer access token.
 */
export function isConfiguredAnonKey(token: string): boolean {
  const trimmed = token.trim();
  if (!trimmed) return false;
  return Boolean(rawSupabaseAnonKey && trimmed === rawSupabaseAnonKey);
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});
