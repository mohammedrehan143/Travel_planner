import { describe, it, expect, afterEach, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { getAdminSupabase } from '../src/db/supabase.js';

function makeUnsignedJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.test-signature`;
}

describe('Production Authentication Middleware (requireAuth)', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    vi.restoreAllMocks();
    process.env.NODE_ENV = originalEnv.NODE_ENV;
    process.env.SUPABASE_URL = originalEnv.SUPABASE_URL;
  });

  it('rejects POST /api/agent/chat with 401 when Authorization header is missing in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    const app = createApp();

    const res = await request(app)
      .post('/api/agent/chat')
      .send({ message: 'Plan a trip to Goa' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Unauthorized');
    expect(res.body.code).toBe('MISSING_TOKEN');
  });

  it('rejects empty Bearer token with 401 in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    const app = createApp();

    const res = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', 'Bearer    ')
      .send({ message: 'Plan a trip to Goa' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Unauthorized');
    expect(res.body.code).toBe('EMPTY_TOKEN');
  });

  it('ignores x-user-id header and rejects with 401 in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    const app = createApp();

    const res = await request(app)
      .post('/api/agent/chat')
      .set('x-user-id', '00000000-0000-0000-0000-000000000001')
      .send({ message: 'Plan a trip to Goa' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Unauthorized');
  });

  it('rejects mock-test-token with 401 in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    const app = createApp();

    const res = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', 'Bearer mock-test-token')
      .send({ message: 'Plan a trip to Goa' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Unauthorized');
    expect(res.body.code).toBe('MALFORMED_JWT');
  });

  it('rejects Supabase anon key used as Bearer token in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    const app = createApp();

    const admin = getAdminSupabase();
    vi.spyOn(admin.auth, 'getUser').mockResolvedValue({
      data: { user: null },
      error: { message: 'User from sub claim in JWT does not exist' } as any
    });

    const anonJwt = makeUnsignedJwt({
      iss: 'supabase',
      ref: 'example-project',
      role: 'anon',
      exp: Math.floor(Date.now() / 1000) + 3600
    });

    const res = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', `Bearer ${anonJwt}`)
      .send({ message: 'Plan a trip to Goa' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Unauthorized');
    expect(res.body.code).toBe('NON_USER_KEY');
  });

  it('diagnoses Supabase project mismatch and rejects with 401 in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    const app = createApp();

    const admin = getAdminSupabase();
    vi.spyOn(admin.auth, 'getUser').mockResolvedValue({
      data: { user: null },
      error: { message: 'invalid JWT: unable to verify signature' } as any
    });

    const otherProjectJwt = makeUnsignedJwt({
      iss: 'https://other-project.supabase.co/auth/v1',
      sub: '11111111-1111-1111-1111-111111111111',
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600
    });

    const res = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', `Bearer ${otherProjectJwt}`)
      .send({ message: 'Plan a trip to Goa' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Unauthorized');
    expect(res.body.code).toBe('SUPABASE_PROJECT_MISMATCH');
  });

  it('diagnoses expired JWT and rejects with 401 in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    const app = createApp();

    const admin = getAdminSupabase();
    vi.spyOn(admin.auth, 'getUser').mockResolvedValue({
      data: { user: null },
      error: { message: 'token is expired' } as any
    });

    const expiredJwt = makeUnsignedJwt({
      iss: 'https://example-project.supabase.co/auth/v1',
      sub: '11111111-1111-1111-1111-111111111111',
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) - 120
    });

    const res = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', `Bearer ${expiredJwt}`)
      .send({ message: 'Plan a trip to Goa' });

    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Unauthorized');
    expect(res.body.code).toBe('TOKEN_EXPIRED');
  });

  it('accepts a valid Supabase Bearer access token on protected chat, conversations, and trip routes in production', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    const app = createApp();

    const validUserId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const validJwt = makeUnsignedJwt({
      iss: 'https://example-project.supabase.co/auth/v1',
      sub: validUserId,
      role: 'authenticated',
      exp: Math.floor(Date.now() / 1000) + 3600
    });

    const admin = getAdminSupabase();
    const getUserSpy = vi.spyOn(admin.auth, 'getUser').mockResolvedValue({
      data: {
        user: {
          id: validUserId,
          email: 'traveler@example.com'
        } as any
      },
      error: null
    });

    const chatRes = await request(app)
      .post('/api/agent/chat')
      .set('Authorization', `Bearer ${validJwt}`)
      .send({ message: 'hello' });

    expect(chatRes.status).toBe(200);
    expect(chatRes.body.status).toBe('success');
    expect(getUserSpy).toHaveBeenCalledWith(validJwt);

    const convRes = await request(app)
      .get('/api/agent/conversations')
      .set('Authorization', `Bearer ${validJwt}`);

    expect(convRes.status).toBe(200);
    expect(convRes.body.status).toBe('success');

    const tripsRes = await request(app)
      .get('/api/trips')
      .set('Authorization', `Bearer ${validJwt}`);

    expect(tripsRes.status).toBe(200);
    expect(Array.isArray(tripsRes.body.trips)).toBe(true);
  });

  it('allows public GET /api/voice/config without Authorization header', async () => {
    process.env.NODE_ENV = 'production';
    process.env.SUPABASE_URL = 'https://example-project.supabase.co';
    const app = createApp();

    const res = await request(app).get('/api/voice/config');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('success');
  });
});
