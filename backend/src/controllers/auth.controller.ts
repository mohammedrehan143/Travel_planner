import { Request, Response } from 'express';
import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import { getAdminSupabase } from '../db/supabase.js';
import { env } from '../config/env.js';

function createEphemeralAnonSupabase() {
  const url = process.env.SUPABASE_URL || env.SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY;
  return createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}

export class AuthController {
  /**
   * POST /api/auth/register
   * Registers a new user with auto-confirmation so they can sign in immediately
   * without waiting for email verification.
   */
  static async register(req: Request, res: Response): Promise<void> {
    try {
      const { email, password, fullName, phone, termsAccepted } = req.body;
      if (!email || !password) {
        res.status(400).json({ error: 'Email and password are required.' });
        return;
      }

      const cleanEmail = email.trim().toLowerCase();
      const admin = getAdminSupabase();

      // Check if profile already exists to prevent account takeover via password overwrite
      const { data: existingProfile } = await (admin.from('profiles') as any)
        .select('id')
        .eq('email', cleanEmail)
        .maybeSingle();

      if (existingProfile) {
        res.status(409).json({ error: 'An account with this email already exists. Please sign in instead.' });
        return;
      }

      // Create new user only (never overwrite existing user passwords)
      const { data: newUser, error: createErr } = await admin.auth.admin.createUser({
        email: cleanEmail,
        password,
        email_confirm: process.env.NODE_ENV !== 'production',
        user_metadata: {
          full_name: fullName || 'Traveler',
          phone: phone || null,
          terms_accepted: termsAccepted ?? true
        }
      });

      if (createErr || !newUser?.user) {
        const msg = createErr?.message || 'Failed to create user.';
        const isDuplicate = /already|exists|registered/i.test(msg);
        res.status(isDuplicate ? 409 : 400).json({
          error: isDuplicate ? 'An account with this email already exists. Please sign in instead.' : msg
        });
        return;
      }

      const userId = newUser.user.id;

      // Upsert profile row into public.profiles
      const nowIso = new Date().toISOString();
      const profileData: Record<string, any> = {
        id: userId,
        email: cleanEmail,
        full_name: fullName || 'Traveler',
        preferred_currency: 'INR',
        terms_accepted: termsAccepted ?? true,
        terms_accepted_at: nowIso,
        last_login_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso
      };
      if (phone) {
        profileData.phone = phone;
        profileData.mobile_number = phone;
      }

      const { data: savedProfile, error: profileErr } = await (admin.from('profiles') as any)
        .upsert(profileData)
        .select('*')
        .single();

      if (profileErr) {
        console.warn('Profile upsert warning:', profileErr.message);
      }

      res.status(200).json({
        success: true,
        user: {
          id: userId,
          email: cleanEmail,
          fullName: fullName || 'Traveler',
          phone: phone || null
        },
        profile: savedProfile || profileData
      });
    } catch (err: any) {
      console.error('AuthController.register error:', err);
      res.status(500).json({ error: 'Internal server error.' });
    }
  }

  /**
   * POST /api/auth/confirm-user
   * Auto-confirms an existing user's email if they were created with email_confirm: false
   */
  static async confirmUser(req: Request, res: Response): Promise<void> {
    if (process.env.NODE_ENV !== 'development' || process.env.ALLOW_DEV_USER_CONFIRM !== 'true') {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Email confirmation must be completed via the verification link.'
      });
      return;
    }
    try {
      const { email } = req.body;
      if (!email) {
        res.status(400).json({ error: 'Email is required.' });
        return;
      }

      const cleanEmail = email.trim().toLowerCase();
      const admin = getAdminSupabase();

      const { data: prof } = await (admin.from('profiles') as any).select('id').eq('email', cleanEmail).maybeSingle();
      if (!prof?.id) {
        res.status(404).json({ error: 'User not found.' });
        return;
      }

      // Confirm email for targeted user ID without listing all users
      await admin.auth.admin.updateUserById(prof.id, {
        email_confirm: true
      });

      res.status(200).json({ success: true, message: 'User confirmed successfully.' });
    } catch (err: any) {
      console.error('AuthController.confirmUser error:', err);
      res.status(500).json({ error: 'Failed to confirm user.' });
    }
  }

  /**
   * POST /api/auth/lookup-identifier
   * Disabled in production to prevent unauthenticated phone-to-email PII enumeration.
   */
  static async lookupIdentifier(req: Request, res: Response): Promise<void> {
    if (process.env.NODE_ENV === 'production') {
      res.status(403).json({
        error: 'Forbidden',
        message: 'Phone identifier lookup is disabled in production. Please sign in with your email.'
      });
      return;
    }
    try {
      const { identifier } = req.body;
      if (!identifier) {
        res.status(400).json({ error: 'Identifier is required.' });
        return;
      }

      const clean = identifier.trim();
      const admin = getAdminSupabase();

      // If it looks like a phone number
      const digits = clean.replace(/\D/g, '');
      if (digits.length >= 10) {
        const phoneVariants = [
          clean,
          `+${digits}`,
          digits.length === 10 ? `+91${digits}` : null
        ].filter(Boolean) as string[];

        for (const p of phoneVariants) {
          const { data } = await (admin.from('profiles') as any).select('email').eq('phone', p).limit(1);
          if (data && data.length > 0 && data[0]?.email) {
            res.status(200).json({ email: data[0].email });
            return;
          }
        }
      }

      // Return the identifier as is if not matched
      res.status(200).json({ email: clean });
    } catch (err: any) {
      console.error('AuthController.lookupIdentifier error:', err);
      res.status(500).json({ error: 'Lookup failed.' });
    }
  }

  /**
   * POST /api/auth/demo
   * Provisions or signs into a confirmed Supabase demo account so demo users have
   * full access to AI chat, trip generation, voice assistant, and persistence.
   */
  static async demoSession(req: Request, res: Response): Promise<void> {
    const configuredUrl = process.env.SUPABASE_URL || env.SUPABASE_URL;
    const isMockOrTest =
      process.env.NODE_ENV === 'test' ||
      !configuredUrl ||
      configuredUrl.includes('localhost') ||
      configuredUrl.includes('mock');

    const rawDeviceId = typeof req.body?.deviceId === 'string' ? req.body.deviceId.trim() : 'shared';
    const tag = crypto
      .createHash('sha256')
      .update(rawDeviceId || 'shared')
      .digest('hex')
      .slice(0, 12);
    const demoEmail = `demo.${tag}@trippilot-demo.com`;
    const nowIso = new Date().toISOString();

    if (isMockOrTest) {
      res.status(200).json({
        success: true,
        demoMode: true,
        session: null,
        user: {
          id: '00000000-0000-0000-0000-000000000001',
          email: demoEmail,
          user_metadata: { full_name: 'Demo Traveler', is_demo: true }
        },
        profile: {
          id: '00000000-0000-0000-0000-000000000001',
          email: demoEmail,
          full_name: 'Demo Traveler',
          preferred_currency: 'INR',
          terms_accepted: true,
          terms_accepted_at: nowIso,
          created_at: nowIso,
          updated_at: nowIso
        }
      });
      return;
    }

    try {
      const secret = process.env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
      const demoPassword =
        crypto.createHmac('sha256', secret).update(`trippilot-demo:${tag}`).digest('hex').slice(0, 32) + 'Aa1!';

      const anonClient = createEphemeralAnonSupabase();
      const admin = getAdminSupabase();

      // 1. Try signing in directly if this browser's demo account already exists
      let { data: signInData, error: signInErr } = await anonClient.auth.signInWithPassword({
        email: demoEmail,
        password: demoPassword
      });

      // 2. Otherwise provision confirmed demo user via Admin API and sign in
      if (signInErr || !signInData?.session?.access_token || !signInData?.user) {
        let userId: string | undefined;

        const { data: created, error: createErr } = await admin.auth.admin.createUser({
          email: demoEmail,
          password: demoPassword,
          email_confirm: true,
          user_metadata: {
            full_name: 'Demo Traveler',
            terms_accepted: true,
            is_demo: true
          }
        });

        if (created?.user) {
          userId = created.user.id;
        } else if (createErr && /already|exists|registered/i.test(createErr.message || '')) {
          const { data: existingProfile } = await (admin.from('profiles') as any)
            .select('id')
            .eq('email', demoEmail)
            .maybeSingle();
          if (existingProfile?.id) {
            const existingId = String(existingProfile.id);
            userId = existingId;
            await admin.auth.admin.updateUserById(existingId, {
              password: demoPassword,
              email_confirm: true,
              user_metadata: {
                full_name: 'Demo Traveler',
                terms_accepted: true,
                is_demo: true
              }
            });
          }
        } else if (createErr) {
          console.warn('[Auth] Demo createUser failed:', createErr.message);
          res.status(503).json({
            error: 'Demo provisioning unavailable',
            message: createErr.message
          });
          return;
        }

        if (userId) {
          await (admin.from('profiles') as any).upsert({
            id: userId,
            email: demoEmail,
            full_name: 'Demo Traveler',
            preferred_currency: 'INR',
            terms_accepted: true,
            terms_accepted_at: nowIso,
            last_login_at: nowIso,
            created_at: nowIso,
            updated_at: nowIso
          });
        }

        const retry = await anonClient.auth.signInWithPassword({
          email: demoEmail,
          password: demoPassword
        });
        signInData = retry.data;
        signInErr = retry.error;
      }

      if (signInErr || !signInData?.session?.access_token || !signInData?.user) {
        console.warn('[Auth] Demo signInWithPassword failed:', signInErr?.message || 'No session returned');
        res.status(503).json({
          error: 'Demo session failed',
          message: signInErr?.message || 'Could not obtain demo session.'
        });
        return;
      }

      const demoUser = signInData.user;
      await (admin.from('profiles') as any)
        .update({ last_login_at: nowIso, updated_at: nowIso })
        .eq('id', demoUser.id);

      const { data: profileRow } = await (admin.from('profiles') as any)
        .select('*')
        .eq('id', demoUser.id)
        .maybeSingle();

      res.status(200).json({
        success: true,
        demoMode: true,
        session: {
          access_token: signInData.session.access_token,
          refresh_token: signInData.session.refresh_token,
          expires_at: signInData.session.expires_at
        },
        user: demoUser,
        profile: profileRow || {
          id: demoUser.id,
          email: demoEmail,
          full_name: 'Demo Traveler',
          preferred_currency: 'INR',
          terms_accepted: true,
          terms_accepted_at: nowIso,
          created_at: nowIso,
          updated_at: nowIso
        }
      });
    } catch (err: any) {
      console.error('AuthController.demoSession error:', err);
      res.status(500).json({ error: 'Failed to create demo session.' });
    }
  }
}
