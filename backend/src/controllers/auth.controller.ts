import { Request, Response } from 'express';
import { getAdminSupabase } from '../db/supabase.js';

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
}
