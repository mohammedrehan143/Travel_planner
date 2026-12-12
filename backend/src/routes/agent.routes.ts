import { Router } from 'express';
import { AgentController } from '../controllers/agent.controller.js';
import { requireAuth } from '../middleware/auth.js';
import { validateBody } from '../middleware/validateRequest.js';
import { planTripSchema, modifyTripSchema, regenerateDaySchema } from '../schemas/trip.schema.js';
import { chatRateLimiter, planningRateLimiter } from '../middleware/rateLimiter.js';
import { z } from 'zod';

const router = Router();

router.post('/agent/chat', chatRateLimiter, requireAuth, validateBody(z.object({
  message: z.string().trim().min(1).max(4000),
  context: z.object({
    destination: z.string().max(200).optional(),
    origin: z.string().max(200).optional(),
    currency: z.string().max(10).optional(),
    budget: z.number().nonnegative().optional(),
    targetDayNumber: z.number().int().min(1).max(30).optional(),
    isModification: z.boolean().optional(),
    tripId: z.string().max(100).optional()
  }).optional(),
  conversationId: z.string().max(128).optional(),
  recentMessages: z.array(z.object({
    role: z.enum(['user', 'assistant']),
    content: z.string().max(4000)
  })).max(20).optional()
})), AgentController.chat);

// Persistent Conversation History & Sessions
router.get('/agent/conversations', requireAuth, AgentController.listConversations);
router.post('/agent/conversations', requireAuth, AgentController.createConversation);
router.get('/agent/conversations/:id', requireAuth, AgentController.getConversationById);

// POST /api/trips/plan
router.post('/trips/plan', planningRateLimiter, requireAuth, validateBody(planTripSchema), AgentController.planTrip);

// GET /api/agent-runs/:id
router.get('/agent-runs/:id', requireAuth, AgentController.getRunStatus);

// POST /api/trips/:id/modify
router.post('/trips/:id/modify', planningRateLimiter, requireAuth, validateBody(modifyTripSchema), AgentController.modifyTrip);

// POST /api/trips/:id/days/:dayNumber/regenerate & /api/trips/:id/regenerate-day
router.post('/trips/:id/days/:dayNumber/regenerate', planningRateLimiter, requireAuth, validateBody(regenerateDaySchema), AgentController.regenerateDay);
router.post('/trips/:id/regenerate-day', planningRateLimiter, requireAuth, AgentController.regenerateDay);

// POST /api/trips/:id/validate
router.post('/trips/:id/validate', requireAuth, AgentController.validateTrip);

export default router;
