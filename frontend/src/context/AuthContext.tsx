import React, { createContext, useContext, useEffect, useState } from 'react';
import { User, Session } from '@supabase/supabase-js';
import { supabase, isSupabaseConfigured } from '../lib/supabase';
import { normalizePhoneNumber, looksLikePhoneNumber } from '../lib/phone';
import { LocalStore } from '../lib/storage';

const API_URL = (
  import.meta.env.VITE_API_URL ||
  import.meta.env.VITE_BACKEND_URL ||
  import.meta.env.VITE_BACKEND_API_URL ||
  'http://localhost:5000'
).replace(/\/api\/?$/, '').replace(/\/+$/, '').trim();
import { UserProfile } from '../types';

export const AUTH_EXPIRED_EVENT = 'trippilot:auth-expired';

export interface SignUpPayload {
  fullName: string;
  phone?: string;
  email: string;
  password: string;
  termsAccepted: boolean;
}

interface AuthContextType {
  user: User | null;
  profile: UserProfile | null;
  session: Session | null;
  loading: boolean;
  isDemoMode: boolean;
  isAuthenticated: boolean;
  hasCloudSession: boolean;
  signInWithDemo: () => Promise<void>;
  signInWithEmail: (email: string, password: string) => Promise<{ error?: string }>;
  signUpWithDetails: (payload: SignUpPayload) => Promise<{ error?: string; message?: string }>;
  signOut: () => Promise<void>;
}

function getOrCreateDemoDeviceId(): string {
  try {
    const existing = localStorage.getItem('trippilot_demo_device_id');
    if (existing) return existing;
    const id =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem('trippilot_demo_device_id', id);
    return id;
  } catch {
    return 'shared-demo-device';
  }
}

function isDemoUserRecord(user: User | null | undefined): boolean {
  if (!user) return false;
  return Boolean(
    user.id.startsWith('demo-') ||
    (user.user_metadata as any)?.is_demo === true ||
    user.email?.endsWith('@trippilot-demo.com')
  );
}

const createDemoProfile = (): UserProfile => {
  const now = new Date().toISOString();
  return {
    id: 'demo-local-user',
    email: 'demo@trippilot.ai',
    full_name: 'Demo Traveler',
    preferred_currency: 'INR',
    terms_accepted: true,
    terms_accepted_at: now,
    created_at: now,
    updated_at: now,
  };
};

const createDemoUser = (profile: UserProfile): User => ({
  id: profile.id,
  email: profile.email,
  app_metadata: {},
  user_metadata: { full_name: profile.full_name || 'Demo Traveler', is_demo: true },
  aud: 'authenticated',
  created_at: profile.created_at,
} as unknown as User);

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [isDemoMode, setIsDemoMode] = useState<boolean>(false);

  const applyDemoSession = (customProfile?: UserProfile) => {
    const demoProfile = customProfile || createDemoProfile();
    localStorage.setItem('trippilot_demo_user', 'true');
    localStorage.removeItem('trippilot_current_user_id');
    setSession(null);
    setProfile(demoProfile);
    setUser(createDemoUser(demoProfile));
    setIsDemoMode(true);
  };

  useEffect(() => {
    let isMounted = true;

    // If Supabase is not configured in this environment, fall back to local demo mode
    if (!isSupabaseConfigured) {
      applyDemoSession();
      setLoading(false);
      return;
    }

    // Listen for unrecoverable 401/expired-session events from TripPilotAPI
    const handleAuthExpired = () => {
      if (!isMounted) return;
      if (localStorage.getItem('trippilot_demo_user') === 'true') {
        // Keep demo users signed in seamlessly
        applyDemoSession();
        return;
      }
      console.warn('[Auth] Session invalidated after 401/refresh failure; clearing local Supabase session.');
      localStorage.removeItem('trippilot_current_user_id');
      localStorage.removeItem('trippilot_demo_user');
      supabase.auth.signOut({ scope: 'local' }).catch(() => {});
      setSession(null);
      setUser(null);
      setProfile(null);
      setIsDemoMode(false);
    };
    window.addEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);

    // Always subscribe to Supabase auth state changes so real login/refresh works even from demo mode
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, currentSession) => {
      if (!isMounted) return;

      const nextUser = currentSession?.user ?? null;
      const hasValidSession = Boolean(nextUser && currentSession?.access_token);
      const prevStoredUid = localStorage.getItem('trippilot_current_user_id');

      if (hasValidSession && nextUser) {
        // Detect account switch: if previous user ID existed and new user is different
        if (prevStoredUid && prevStoredUid !== nextUser.id) {
          console.log(`[Auth] Switched account from ${prevStoredUid} to ${nextUser.id}. Purging previous account cache.`);
          LocalStore.resetAll();
        }

        const isDemoAccount = isDemoUserRecord(nextUser);
        localStorage.setItem('trippilot_current_user_id', nextUser.id);
        if (isDemoAccount) {
          localStorage.setItem('trippilot_demo_user', 'true');
        } else {
          localStorage.removeItem('trippilot_demo_user');
        }

        if (event === 'TOKEN_REFRESHED') {
          console.info('[Auth] Supabase session token refreshed.');
        }

        setSession(currentSession);
        setUser(nextUser);
        setIsDemoMode(isDemoAccount);
        fetchProfile(nextUser.id);
        if (event === 'SIGNED_IN') {
          const nowIso = new Date().toISOString();
          supabase.from('profiles').update({ last_login_at: nowIso, updated_at: nowIso }).eq('id', nextUser.id).then();
        }
        setLoading(false);
        return;
      }

      // Preserve explicit local demo user during initial empty Supabase check
      if (event === 'INITIAL_SESSION' && localStorage.getItem('trippilot_demo_user') === 'true') {
        setLoading(false);
        return;
      }

      localStorage.removeItem('trippilot_current_user_id');
      setSession(null);
      setUser(null);
      setProfile(null);
      if (event === 'SIGNED_OUT') {
        setIsDemoMode(false);
      }
      setLoading(false);
    });

    // Check if a real Supabase session exists first; otherwise restore demo state if requested
    supabase.auth.getSession().then(async ({ data: { session: currentSession }, error }) => {
      if (!isMounted) return;

      if (error) {
        console.warn('[Auth] Initial Supabase getSession error:', error.message);
      }

      if (currentSession?.user && currentSession.access_token) {
        const isDemoAccount = isDemoUserRecord(currentSession.user);
        if (isDemoAccount) {
          localStorage.setItem('trippilot_demo_user', 'true');
        } else {
          localStorage.removeItem('trippilot_demo_user');
        }
        localStorage.setItem('trippilot_current_user_id', currentSession.user.id);
        setSession(currentSession);
        setUser(currentSession.user);
        setIsDemoMode(isDemoAccount);
        fetchProfile(currentSession.user.id);
      } else if (localStorage.getItem('trippilot_demo_user') === 'true') {
        applyDemoSession();
        // Attempt transparent upgrade to a real Supabase demo session
        try {
          const resp = await fetch(`${API_URL}/api/auth/demo`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ deviceId: getOrCreateDemoDeviceId() }),
          });
          if (resp.ok && isMounted) {
            const json = await resp.json();
            if (json?.session?.access_token && json?.session?.refresh_token) {
              await supabase.auth.setSession({
                access_token: json.session.access_token,
                refresh_token: json.session.refresh_token,
              });
            }
          }
        } catch {
          // Stay cleanly in local demo fallback
        }
      } else {
        setSession(null);
        setUser(null);
        setProfile(null);
        setIsDemoMode(false);
      }
      if (isMounted) setLoading(false);
    });

    return () => {
      isMounted = false;
      window.removeEventListener(AUTH_EXPIRED_EVENT, handleAuthExpired);
      subscription.unsubscribe();
    };
  }, []);

  const fetchProfile = async (userId: string) => {
    try {
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', userId)
        .single();

      if (data && !error) {
        setProfile(data as UserProfile);
      }
    } catch (e) {
      console.warn('Could not fetch Supabase profile:', e);
    }
  };

  const signInWithDemo = async () => {
    setLoading(true);
    localStorage.setItem('trippilot_demo_user', 'true');

    if (isSupabaseConfigured) {
      try {
        await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
        const resp = await fetch(`${API_URL}/api/auth/demo`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ deviceId: getOrCreateDemoDeviceId() }),
        });

        if (resp.ok) {
          const json = await resp.json();
          if (json?.session?.access_token && json?.session?.refresh_token) {
            const { data, error } = await supabase.auth.setSession({
              access_token: json.session.access_token,
              refresh_token: json.session.refresh_token,
            });
            if (!error && data?.session && data?.user) {
              localStorage.setItem('trippilot_current_user_id', data.user.id);
              localStorage.setItem('trippilot_demo_user', 'true');
              setSession(data.session);
              setUser(data.user);
              if (json.profile) {
                setProfile(json.profile as UserProfile);
              } else {
                await fetchProfile(data.user.id);
              }
              setIsDemoMode(true);
              setLoading(false);
              return;
            }
          }
        }
      } catch (err) {
        console.warn('[Auth] Backend demo provisioning unavailable, using local demo session:', err);
      }
    }

    applyDemoSession();
    setLoading(false);
  };

  const signInWithEmail = async (identifier: string, password: string) => {
    let cleanIdentifier = identifier.trim();

    // If identifier is a phone number, look up corresponding email via backend lookup (dev only)
    if (looksLikePhoneNumber(cleanIdentifier) && !cleanIdentifier.includes('@')) {
      try {
        const resp = await fetch(`${API_URL}/api/auth/lookup-identifier`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ identifier: cleanIdentifier }),
        });
        if (resp.status === 403) {
          return { error: 'Phone number sign-in is disabled in production. Please sign in with your email address.' };
        }
        if (resp.ok) {
          const json = await resp.json();
          if (json.email) {
            cleanIdentifier = json.email;
          }
        }
      } catch (e) {
        console.warn('Lookup identifier failed:', e);
      }
    }

    const cleanEmail = cleanIdentifier.toLowerCase();

    if (!isSupabaseConfigured) {
      const now = new Date().toISOString();
      const demoProfile: UserProfile = {
        id: `demo-${Date.now()}`,
        email: cleanEmail,
        preferred_currency: 'INR',
        terms_accepted: true,
        terms_accepted_at: now,
        created_at: now,
        updated_at: now,
      };
      applyDemoSession(demoProfile);
      setLoading(false);
      return {};
    }

    let { data, error } = await supabase.auth.signInWithPassword({ email: cleanEmail, password });

    // In local development only, auto-confirm unconfirmed accounts via backend dev helper
    if (
      import.meta.env.DEV &&
      error &&
      (error.message.includes('Email not confirmed') || (error as any).code === 'email_not_confirmed')
    ) {
      try {
        const confirmRes = await fetch(`${API_URL}/api/auth/confirm-user`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: cleanEmail }),
        });
        if (confirmRes.ok) {
          const retry = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
          data = retry.data;
          error = retry.error;
        }
      } catch (confirmErr) {
        console.warn('Auto-confirm retry failed:', confirmErr);
      }
    }

    if (error) {
      return { error: error.message };
    }

    if (!data?.user || !data?.session?.access_token) {
      console.warn('[Auth] Sign-in returned no active Supabase session/access token.');
      return {
        error: 'Sign-in did not produce an active session. Please verify your email address and try again.'
      };
    }

    localStorage.removeItem('trippilot_demo_user');
    localStorage.setItem('trippilot_current_user_id', data.user.id);
    setUser(data.user);
    setSession(data.session);
    setIsDemoMode(false);
    const nowIso = new Date().toISOString();
    supabase.from('profiles').update({ last_login_at: nowIso, updated_at: nowIso }).eq('id', data.user.id).then();
    await fetchProfile(data.user.id);
    return {};
  };

  const signUpWithDetails = async ({ fullName, phone, email, password, termsAccepted }: SignUpPayload) => {
    const rawPhone = phone?.trim() ?? '';
    const formattedPhone = rawPhone ? normalizePhoneNumber(rawPhone) : '';
    if (rawPhone && !formattedPhone) {
      return { error: 'Please enter a valid 10-digit mobile number or standard international format (+91...).' };
    }

    const cleanEmail = email.trim().toLowerCase();

    if (!isSupabaseConfigured) {
      const now = new Date().toISOString();
      const customProfile: UserProfile = {
        id: `demo-${Date.now()}`,
        email: cleanEmail,
        ...(formattedPhone ? { phone: formattedPhone, mobile_number: formattedPhone } : {}),
        full_name: fullName.trim(),
        preferred_currency: 'INR',
        terms_accepted: termsAccepted,
        terms_accepted_at: now,
        created_at: now,
        updated_at: now,
      };
      localStorage.setItem('trippilot_demo_user', 'true');
      setSession(null);
      setProfile(customProfile);
      setUser({
        id: customProfile.id,
        email: customProfile.email,
        phone: customProfile.phone,
        app_metadata: {},
        user_metadata: {
          full_name: customProfile.full_name,
          phone: customProfile.phone,
          terms_accepted: termsAccepted,
        },
        aud: 'authenticated',
        created_at: customProfile.created_at,
      } as unknown as User);
      setIsDemoMode(true);
      return {};
    }

    // In local development, try dev backend registration helper (auto-confirms in non-production)
    if (import.meta.env.DEV) {
      try {
        const resp = await fetch(`${API_URL}/api/auth/register`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: cleanEmail,
            password,
            fullName: fullName.trim(),
            phone: formattedPhone || undefined,
            termsAccepted,
          }),
        });

        if (resp.status === 409) {
          const errJson = await resp.json().catch(() => ({}));
          return { error: errJson.error || 'An account with this email already exists. Please sign in instead.' };
        }

        if (resp.ok) {
          const { data: signinData, error: signinErr } = await supabase.auth.signInWithPassword({
            email: cleanEmail,
            password,
          });

          if (!signinErr && signinData?.user && signinData?.session?.access_token) {
            localStorage.removeItem('trippilot_demo_user');
            localStorage.setItem('trippilot_current_user_id', signinData.user.id);
            setUser(signinData.user);
            setSession(signinData.session);
            setIsDemoMode(false);
            const nowIso = new Date().toISOString();
            supabase.from('profiles').update({ last_login_at: nowIso, updated_at: nowIso }).eq('id', signinData.user.id).then();
            await fetchProfile(signinData.user.id);
            return {};
          }
        }
      } catch (apiErr) {
        console.warn('Backend dev registration failed, using direct client sign up:', apiErr);
      }
    }

    // Direct Supabase client signUp (sends confirmation email or grants session immediately)
    const { data, error } = await supabase.auth.signUp({
      email: cleanEmail,
      password,
      options: {
        data: {
          full_name: fullName.trim(),
          ...(formattedPhone ? { phone: formattedPhone, mobile_number: formattedPhone } : {}),
          terms_accepted: termsAccepted,
        },
      },
    });

    if (error) {
      if (error.message.includes('Database error') || error.message.includes('unexpected_failure')) {
        return {
          error: 'Supabase Database Error: The auth trigger requires missing schema columns. Please run the script in supabase/QUICK_FIX.sql in your Supabase SQL editor.'
        };
      }
      return { error: error.message };
    }

    if (!data.user) {
      return { error: 'Supabase did not return a new user. Please check your registration settings and try again.' };
    }

    if (Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      return { error: 'An account with this email already exists. Please sign in instead.' };
    }

    if (!data.session?.access_token) {
      if (import.meta.env.DEV) {
        try {
          const confirmRes = await fetch(`${API_URL}/api/auth/confirm-user`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: cleanEmail }),
          });
          if (confirmRes.ok) {
            const retry = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
            if (retry.data?.user && retry.data?.session?.access_token) {
              localStorage.removeItem('trippilot_demo_user');
              localStorage.setItem('trippilot_current_user_id', retry.data.user.id);
              setUser(retry.data.user);
              setSession(retry.data.session);
              setIsDemoMode(false);
              await fetchProfile(retry.data.user.id);
              return {};
            }
          }
        } catch (e) {}
      }

      return {
        message: 'Account created! Please check your email and confirm your address before signing in.',
      };
    }

    localStorage.removeItem('trippilot_demo_user');
    localStorage.setItem('trippilot_current_user_id', data.user.id);

    // Create/update profile row under authenticated session
    const { data: savedProfile } = await supabase
      .from('profiles')
      .upsert({
        id: data.user.id,
        ...(formattedPhone ? { phone: formattedPhone, mobile_number: formattedPhone } : {}),
        email: cleanEmail,
        full_name: fullName.trim(),
        terms_accepted: termsAccepted,
        terms_accepted_at: new Date().toISOString(),
        preferred_currency: 'INR',
      })
      .select('*')
      .single();

    setSession(data.session);
    setUser(data.user);
    if (savedProfile) setProfile(savedProfile as UserProfile);
    setIsDemoMode(false);
    return {};
  };

  const signOut = async () => {
    // Completely purge all local storage cached data, conversations, and trip records
    LocalStore.resetAll();
    localStorage.removeItem('trippilot_current_user_id');
    localStorage.removeItem('trippilot_demo_user');
    localStorage.removeItem('trippilot_active_conversation_id');
    localStorage.removeItem('trippilot_user_location');

    if (isSupabaseConfigured) {
      try {
        await supabase.auth.signOut();
      } catch (e) {
        console.warn('Supabase signOut error:', e);
      }
    }
    setUser(null);
    setProfile(null);
    setSession(null);
    setIsDemoMode(false);
  };

  const hasCloudSession = Boolean(
    isSupabaseConfigured &&
    user &&
    !user.id.startsWith('demo-') &&
    session?.access_token
  );

  // Demo account users have full access identically to signed-in users
  const isAuthenticated = Boolean(user || isDemoMode);

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        session,
        loading,
        isDemoMode,
        isAuthenticated,
        hasCloudSession,
        signInWithDemo,
        signInWithEmail,
        signUpWithDetails,
        signOut,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
};
