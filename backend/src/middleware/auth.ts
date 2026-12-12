import { Request, Response, NextFunction } from 'express';
import { getAdminSupabase } from '../db/supabase.js';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email?: string;
    accessToken?: string;
  };
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Authentication Middleware
 * Enforces Supabase Auth JWT tokens in production.
 * Demo/mock fallbacks are strictly restricted to test/local-mock environments.
 */
export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  const nodeEnv = process.env.NODE_ENV || 'development';
  const isTestEnv = nodeEnv === 'test';
  const isLocalMockDev =
    nodeEnv === 'development' &&
    (!process.env.SUPABASE_URL || process.env.SUPABASE_URL.includes('localhost') || process.env.SUPABASE_URL.includes('mock'));

  // 1. Test-only x-user-id override (never honored in production or live dev)
  const devUserIdHeader = req.headers['x-user-id'] as string | undefined;
  if (isTestEnv && devUserIdHeader && UUID_REGEX.test(devUserIdHeader)) {
    req.user = { id: devUserIdHeader };
    return next();
  }

  // 2. Validate Bearer JWT token
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    if (isTestEnv || isLocalMockDev) {
      req.user = {
        id: '00000000-0000-0000-0000-000000000001'
      };
      return next();
    }

    console.warn(`[Security][Auth] Missing Bearer token: ${req.method} ${req.originalUrl} from ${req.ip}`);
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Authentication token is missing. Please provide "Authorization: Bearer <token>".'
    });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Authentication token is empty.'
    });
    return;
  }

  // Mock token only allowed in test or local mock dev
  if ((isTestEnv || isLocalMockDev) && (token === 'mock-test-token' || token === 'mock-anon-key-for-development')) {
    req.user = {
      id: '00000000-0000-0000-0000-000000000001'
    };
    return next();
  }

  try {
    const supabase = getAdminSupabase();
    const { data: { user }, error } = await supabase.auth.getUser(token);

    if (error || !user) {
      console.warn(`[Security][Auth] Invalid/expired token: ${req.method} ${req.originalUrl} from ${req.ip}`);
      res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid or expired authentication token.'
      });
      return;
    }

    req.user = {
      id: user.id,
      email: user.email,
      accessToken: token
    };
    next();
  } catch (err: any) {
    console.warn(`[Security][Auth] Verification error: ${req.method} ${req.originalUrl} from ${req.ip} - ${err?.message}`);
    res.status(401).json({
      error: 'Unauthorized',
      message: 'Authentication failed.'
    });
  }
}
