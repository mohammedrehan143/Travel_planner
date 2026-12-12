import { Router } from 'express';
import { z } from 'zod';
import { IntegrationController } from '../controllers/integration.controller.js';
import { integrationRateLimiter } from '../middleware/rateLimiter.js';
import { validateBody, validateQuery } from '../middleware/validateRequest.js';

const router = Router();

router.use(integrationRateLimiter);

// GET /api/integrations/places/search
router.get(
  '/places/search',
  validateQuery(
    z.object({
      destination: z.string().trim().min(1).max(200),
      query: z.string().trim().max(200).optional(),
      category: z.string().trim().max(100).optional(),
      categories: z.union([z.string().max(300), z.array(z.string().max(100))]).optional(),
      limit: z.coerce.number().int().min(1).max(50).optional(),
      lat: z.coerce.number().min(-90).max(90).optional(),
      lng: z.coerce.number().min(-180).max(180).optional()
    })
  ),
  IntegrationController.searchPlaces
);

// GET /api/integrations/places/by-topic
router.get(
  '/places/by-topic',
  validateQuery(
    z.object({
      destination: z.string().trim().min(1).max(200),
      limit: z.coerce.number().int().min(1).max(30).optional()
    })
  ),
  IntegrationController.getVenuesByTopic
);

// GET /api/integrations/accommodations
router.get(
  '/accommodations',
  validateQuery(
    z.object({
      destination: z.string().trim().min(1).max(200),
      nights: z.coerce.number().int().min(1).max(60).optional(),
      travelStyle: z.string().trim().max(50).optional(),
      currency: z.string().trim().length(3).optional(),
      budget: z.coerce.number().nonnegative().max(100_000_000).optional()
    })
  ),
  IntegrationController.getAccommodations
);

// GET /api/integrations/weather
router.get(
  '/weather',
  validateQuery(
    z.object({
      destination: z.string().trim().min(1).max(200),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      lat: z.coerce.number().min(-90).max(90).optional(),
      lng: z.coerce.number().min(-180).max(180).optional()
    })
  ),
  IntegrationController.getWeather
);

// POST /api/integrations/routes/calculate
router.post(
  '/routes/calculate',
  validateBody(
    z.object({
      origin: z.string().trim().min(1).max(200),
      destination: z.string().trim().min(1).max(200),
      transportMode: z.enum(['walking', 'driving', 'transit', 'cycling']).optional(),
      originCoords: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional(),
      destinationCoords: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }).optional()
    })
  ),
  IntegrationController.calculateRoute
);

// GET /api/integrations/currency/convert
router.get(
  '/currency/convert',
  validateQuery(
    z.object({
      from: z.string().trim().length(3).optional(),
      to: z.string().trim().length(3).optional(),
      amount: z.coerce.number().nonnegative().max(1_000_000_000).optional()
    })
  ),
  IntegrationController.convertCurrency
);

export default router;
