import { Router } from 'express';
import { z } from 'zod';
import { AuthController } from '../controllers/auth.controller.js';
import { authRateLimiter } from '../middleware/rateLimiter.js';
import { validateBody } from '../middleware/validateRequest.js';

const router = Router();

router.use(authRateLimiter);

// POST /api/auth/register
router.post(
  '/register',
  validateBody(
    z.object({
      email: z.string().trim().email('Valid email is required').max(254),
      password: z.string().min(8, 'Password must be at least 8 characters').max(128),
      fullName: z.string().trim().min(1).max(120).optional(),
      phone: z.string().trim().max(30).optional(),
      termsAccepted: z.boolean().optional()
    })
  ),
  AuthController.register
);

// POST /api/auth/confirm-user
router.post(
  '/confirm-user',
  validateBody(
    z.object({
      email: z.string().trim().email('Valid email is required').max(254)
    })
  ),
  AuthController.confirmUser
);

// POST /api/auth/lookup-identifier
router.post(
  '/lookup-identifier',
  validateBody(
    z.object({
      identifier: z.string().trim().min(3).max(254)
    })
  ),
  AuthController.lookupIdentifier
);

// POST /api/auth/demo
router.post(
  '/demo',
  validateBody(
    z.object({
      deviceId: z.string().trim().max(128).optional()
    })
  ),
  AuthController.demoSession
);

export default router;
