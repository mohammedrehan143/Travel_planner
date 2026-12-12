import { Response } from 'express';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { TripService } from '../services/trip.service.js';

export class TripController {
  /**
   * GET /api/trips
   */
  static async listTrips(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const trips = await TripService.listTrips(userId, req.user?.accessToken);
      res.status(200).json({ trips });
    } catch (err: any) {
      res.status(500).json({ error: 'Query Failed', message: err.message });
    }
  }

  /**
   * GET /api/trips/:id
   */
  static async getTrip(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const tripId = String(req.params.id);
      const trip = await TripService.getTripById(tripId, userId, req.user?.accessToken);

      if (!trip) {
        res.status(404).json({ error: 'Not Found', message: `Trip ${tripId} not found.` });
        return;
      }

      res.status(200).json({ trip });
    } catch (err: any) {
      res.status(500).json({ error: 'Query Failed', message: err.message });
    }
  }

  /**
   * PATCH /api/trips/:id
   */
  static async updateTrip(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const tripId = String(req.params.id);
      const updated = await TripService.updateTrip(tripId, req.body, userId, req.user?.accessToken);
      res.status(200).json({ status: 'updated', trip: updated });
    } catch (err: any) {
      const status = err?.message?.startsWith('Forbidden') ? 403 : 500;
      res.status(status).json({ error: status === 403 ? 'Forbidden' : 'Update Failed', message: err.message });
    }
  }

  /**
   * DELETE /api/trips/:id
   */
  static async deleteTrip(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const tripId = String(req.params.id);
      await TripService.deleteTrip(tripId, userId, req.user?.accessToken);
      res.status(200).json({ status: 'deleted', tripId });
    } catch (err: any) {
      const status = err?.message?.startsWith('Forbidden') ? 403 : 500;
      res.status(status).json({ error: status === 403 ? 'Forbidden' : 'Delete Failed', message: err.message });
    }
  }

  /**
   * POST /api/trips/:id/collaborators
   */
  static async addCollaborator(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const tripId = String(req.params.id);
      const { email, role } = req.body;
      const collaborator = await TripService.addCollaborator(tripId, email, role, userId, req.user?.accessToken);
      res.status(201).json({ status: 'added', collaborator });
    } catch (err: any) {
      const status = err?.message?.startsWith('Forbidden') ? 403 : 500;
      res.status(status).json({ error: status === 403 ? 'Forbidden' : 'Collaborator Failed', message: err.message });
    }
  }
}
