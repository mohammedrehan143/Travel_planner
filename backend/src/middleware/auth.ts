import { Request, Response, NextFunction } from 'express';
import { getAdminSupabase } from '../db/supabase.js';
import { env } from '../config/env.js';

export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email?: string;
    accessToken?: string;
  };
}

export type BackendAuthErrorCode =
  | 'MISSING_TOKEN'
  | 'EMPTY_TOKEN'
  | 'MALFORMED_JWT'
  | 'NON_USER_KEY'
  | 'SUPABASE_PROJECT_MISMATCH'
  | 'TOKEN_EXPIRED'
  | 'INVALID_JWT'
  | 'AUTH_ERROR';

interface TokenDiagnostic {
  category: BackendAuthErrorCode;
  tokenIssHost?: string;
  backendHost?: string;
  expiredSecondsAgo?: number;
  role?: string;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function extractHostAndRef(urlStr?: string): { host?: string; ref?: string } {
  if (!urlStr) return {};
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return { host, ref: host.split('.')[0] };
  } catch {
    return {};
  }
}

/**
 * Safely inspects JWT metadata claims WITHOUT logging the token, signature, or any secrets.
 * Used exclusively to classify authentication failures for diagnostics.
 */
export function diagnoseBearerToken(token: string, configuredSupabaseUrl?: string): TokenDiagnostic {
  const { host: backendHost, ref: backendRef } = extractHostAndRef(configuredSupabaseUrl);
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) {
    return { category: 'MALFORMED_JWT', backendHost };
  }

  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    const role = typeof payload.role === 'string' ? payload.role : undefined;
    const hasSub = typeof payload.sub === 'string' && payload.sub.length > 0;
    const iss = typeof payload.iss === 'string' ? payload.iss : undefined;
    const { host: tokenIssHost, ref: issRef } = extractHostAndRef(iss);
    const tokenRef = typeof payload.ref === 'string' ? payload.ref.toLowerCase() : issRef;

    if ((role === 'anon' || role === 'service_role') && !hasSub) {
      return { category: 'NON_USER_KEY', tokenIssHost, backendHost, role };
    }

    if (
      (tokenIssHost && backendHost && tokenIssHost !== backendHost) ||
      (tokenRef && backendRef && tokenRef !== backendRef)
    ) {
      return { category: 'SUPABASE_PROJECT_MISMATCH', tokenIssHost, backendHost, role };
    }

    if (typeof payload.exp === 'number') {
      const expiredSecondsAgo = Math.floor((Date.now() - payload.exp * 1000) / 1000);
      if (expiredSecondsAgo >= 0) {
        return { category: 'TOKEN_EXPIRED', tokenIssHost, backendHost, expiredSecondsAgo, role };
      }
    }

    return { category: 'INVALID_JWT', tokenIssHost, backendHost, role };
  } catch {
    return { category: 'MALFORMED_JWT', backendHost };
  }
}

function getClientMessageForDiagnostic(category: BackendAuthErrorCode): string {
  switch (category) {
    case 'TOKEN_EXPIRED':
      return 'Authentication token has expired. Please refresh your session or sign in again.';
    case 'SUPABASE_PROJECT_MISMATCH':
      return 'Authentication token was issued by a different Supabase project than the backend.';
    case 'NON_USER_KEY':
      return 'User session access token is required; API keys cannot be used as user credentials.';
    case 'MALFORMED_JWT':
    case 'INVALID_JWT':
      return 'Invalid authentication token. Please sign in again.';
    default:
      return 'Invalid or expired authentication token.';
  }
}

/**
 * Authentication Middleware
 * Enforces Supabase Auth JWT tokens in production.
 * Demo/mock fallbacks are strictly restricted to test/local-mock environments.
 */
export async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers.authorization;
  const nodeEnv = process.env.NODE_ENV || 'development';
  const configuredSupabaseUrl = process.env.SUPABASE_URL || env.SUPABASE_URL;
  const isTestEnv = nodeEnv === 'test';
  const isLocalMockDev =
    nodeEnv === 'development' &&
    (!configuredSupabaseUrl || configuredSupabaseUrl.includes('localhost') || configuredSupabaseUrl.includes('mock'));

  // 1. Test-only x-user-id override (never honored in production or live dev)
  const devUserIdHeader = req.headers['x-user-id'] as string | undefined;
  if (isTestEnv && devUserIdHeader && UUID_REGEX.test(devUserIdHeader)) {
    req.user = { id: devUserIdHeader };
    return next();
  }

  // 2. Validate Bearer JWT token
  if (!authHeader || !/^Bearer(?:\s|$)/i.test(authHeader)) {
    if (isTestEnv || isLocalMockDev) {
      req.user = {
        id: '00000000-0000-0000-0000-000000000001'
      };
      return next();
    }

    console.warn(`[Security][Auth] Missing Bearer token: ${req.method} ${req.originalUrl} from ${req.ip}`);
    res.status(401).json({
      error: 'Unauthorized',
      code: 'MISSING_TOKEN',
      message: 'Authentication token is missing. Please provide "Authorization: Bearer <token>".'
    });
    return;
  }

  const token = authHeader.replace(/^Bearer\s*/i, '').trim();
  if (!token) {
    console.warn(`[Security][Auth] Empty Bearer token: ${req.method} ${req.originalUrl} from ${req.ip}`);
    res.status(401).json({
      error: 'Unauthorized',
      code: 'EMPTY_TOKEN',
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
      const diag = diagnoseBearerToken(token, configuredSupabaseUrl);
      const reason = error?.message || 'User not found for token';
      console.warn(
        `[Security][Auth] Rejected token (${diag.category}) on ${req.method} ${req.originalUrl} from ${req.ip} | tokenIssHost=${diag.tokenIssHost || 'unknown'} | backendHost=${diag.backendHost || 'unknown'}${typeof diag.expiredSecondsAgo === 'number' ? ` | expiredAgoSec=${diag.expiredSecondsAgo}` : ''}${diag.role ? ` | role=${diag.role}` : ''} | reason=${reason}`
      );
      res.status(401).json({
        error: 'Unauthorized',
        code: diag.category,
        message: getClientMessageForDiagnostic(diag.category)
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
    const diag = diagnoseBearerToken(token, configuredSupabaseUrl);
    console.warn(
      `[Security][Auth] Verification error (${diag.category}) on ${req.method} ${req.originalUrl} from ${req.ip} - ${err?.message || 'Unknown error'}`
    );
    res.status(401).json({
      error: 'Unauthorized',
      code: diag.category === 'INVALID_JWT' ? 'AUTH_ERROR' : diag.category,
      message: 'Authentication failed.'
    });
  }
}
