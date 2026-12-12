import express, { Express, Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import agentRoutes from './routes/agent.routes.js';
import voiceRoutes from './routes/voice.routes.js';
import tripRoutes from './routes/trip.routes.js';
import integrationRoutes from './routes/integration.routes.js';
import authRoutes from './routes/auth.routes.js';
import { errorHandler } from './middleware/errorHandler.js';
import { env } from './config/env.js';
import { getActiveProvider, isLLMConfigured } from './agent/llm.client.js';

function validateProductionSupabaseConfig(): void {
  if (
    env.SUPABASE_URL.includes('localhost') ||
    env.SUPABASE_URL.includes('mock') ||
    !env.SUPABASE_ANON_KEY ||
    env.SUPABASE_ANON_KEY.includes('mock-anon-key') ||
    !env.SUPABASE_SERVICE_ROLE_KEY ||
    env.SUPABASE_SERVICE_ROLE_KEY.includes('mock-service-role-key')
  ) {
    throw new Error(
      'Fatal security misconfiguration: production requires real SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY.'
    );
  }

  try {
    const urlHost = new URL(env.SUPABASE_URL).hostname;
    const urlRef = urlHost.split('.')[0];
    const readRef = (jwt: string): string | undefined => {
      const parts = jwt.split('.');
      if (parts.length !== 3 || !parts[1]) return undefined;
      const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      return typeof payload.ref === 'string' ? payload.ref : undefined;
    };
    const anonRef = readRef(env.SUPABASE_ANON_KEY);
    const serviceRef = readRef(env.SUPABASE_SERVICE_ROLE_KEY);
    if ((anonRef && anonRef !== urlRef) || (serviceRef && serviceRef !== urlRef)) {
      console.error(
        `[AuthConfig] Supabase key project ref mismatch: SUPABASE_URL ref=${urlRef}, anonRef=${anonRef || 'unknown'}, serviceRef=${serviceRef || 'unknown'}`
      );
    } else {
      console.info(`[AuthConfig] Production Supabase configured for host=${urlHost}`);
    }
  } catch {
    // Non-fatal diagnostic parsing failure
  }
}

export function createApp(): Express {
  const app = express();

  // Trust first reverse proxy hop (Render/Vercel) for accurate rate-limiting IP resolution
  app.set('trust proxy', 1);

  if (env.NODE_ENV === 'production') {
    validateProductionSupabaseConfig();
  }

  // Security Middleware
  app.use(helmet());

  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map(o => o.trim())
    .filter(Boolean);
  const isWildcardCors = allowedOrigins.includes('*');

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (isWildcardCors) {
          if (env.NODE_ENV !== 'production') {
            return callback(null, true);
          }
          // In production, never reflect arbitrary origins with credentials
          return callback(new Error('CORS origin not allowed in production'));
        }
        if (allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Not allowed by CORS'));
      },
      credentials: true
    })
  );

  // Voice STT accepts larger base64 audio payloads; all other routes use 1MB cap
  app.use('/api/voice', express.json({ limit: '15mb' }));
  app.use(express.json({ limit: '1mb' }));

  // Health Check Endpoints
  const healthHandler = (req: Request, res: Response) => {
    res.status(200).json({
      status: 'healthy',
      service: 'TripPilot AI Backend',
      version: '1.0.0',
      timestamp: new Date().toISOString(),
      ...(env.NODE_ENV !== 'production'
        ? {
            agentEngine: 'active',
            aiProvider: getActiveProvider().provider,
            aiConfigured: isLLMConfigured(),
            environment: env.NODE_ENV
          }
        : {})
    });
  };

  app.get('/health', healthHandler);
  app.get('/api/health', healthHandler);

  // Root Service Status
  app.get('/', (req: Request, res: Response) => {
    res.status(200).json({
      service: 'TripPilot AI Agentic Backend',
      status: 'healthy',
      docs: '/api/docs',
      health: '/health',
      timestamp: new Date().toISOString()
    });
  });

  // Mount API Endpoints
  app.use('/api', agentRoutes);
  app.use('/api/voice', voiceRoutes);
  app.use('/api/trips', tripRoutes);
  app.use('/api/integrations', integrationRoutes);
  app.use('/api/auth', authRoutes);

  // 404 Handler
  app.use((req: Request, res: Response) => {
    res.status(404).json({
      error: 'Not Found',
      message: `Endpoint ${req.method} ${req.url} does not exist.`
    });
  });

  // Global Error Handler
  app.use(errorHandler);

  return app;
}
