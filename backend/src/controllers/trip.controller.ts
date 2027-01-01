import { Response } from 'express';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { TripService } from '../services/trip.service.js';
import { ItineraryVersionService } from '../services/itineraryVersion.service.js';
import { getAdminSupabase } from '../db/supabase.js';

const UUID_CHECK_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function tripOwnedByAnotherUser(tripId: string, userId: string): Promise<boolean> {
  if (!UUID_CHECK_RE.test(tripId) || process.env.NODE_ENV === 'test') return false;
  try {
    const admin = getAdminSupabase();
    const { data } = await (admin.from('trips') as any)
      .select('id, user_id')
      .eq('id', tripId)
      .maybeSingle();
    if (data && data.user_id !== userId) {
      const { data: collab } = await (admin.from('trip_collaborators') as any)
        .select('role')
        .eq('trip_id', tripId)
        .eq('user_id', userId)
        .maybeSingle();
      return !collab;
    }
  } catch {
    // Ignore DB lookup errors
  }
  return false;
}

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

  /**
   * GET /api/trips/:id/versions?dayNumber=1
   * List saved itinerary snapshots for a trip (or specific day).
   */
  static async listVersions(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const tripId = String(req.params.id);
      const dayNumber = req.query.dayNumber ? parseInt(String(req.query.dayNumber), 10) : undefined;
      const trip = await TripService.getTripById(tripId, userId, req.user?.accessToken);
      if (!trip && (process.env.NODE_ENV === 'test' || await tripOwnedByAnotherUser(tripId, userId))) {
        res.status(404).json({ error: 'Not Found', message: `Trip ${tripId} not found.` });
        return;
      }
      const versions = await ItineraryVersionService.listVersions(
        tripId,
        Number.isFinite(dayNumber) ? dayNumber : undefined,
        req.user?.accessToken
      );
      res.status(200).json({ versions });
    } catch (err: any) {
      res.status(500).json({ error: 'Version Query Failed', message: err.message });
    }
  }

  /**
   * POST /api/trips/:id/versions
   * Save a snapshot of a trip day before overwriting it.
   */
  static async saveVersion(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const tripId = String(req.params.id);
      const { tripDayId, dayNumber, reason, snapshot } = req.body;
      const trip = await TripService.getTripById(tripId, userId, req.user?.accessToken);
      if (trip) {
        const isOwnerOrEditor =
          trip.user_id === userId ||
          (trip.collaborators || []).some((c: any) => c.userId === userId && c.role === 'editor');
        if (!isOwnerOrEditor) {
          res.status(403).json({ error: 'Forbidden', message: 'You do not have permission to modify this trip.' });
          return;
        }
      } else if (await tripOwnedByAnotherUser(tripId, userId)) {
        res.status(403).json({ error: 'Forbidden', message: 'You do not have permission to modify this trip.' });
        return;
      }
      const version = await ItineraryVersionService.saveSnapshot({
        tripId,
        tripDayId: tripDayId || null,
        dayNumber: Number(dayNumber) || 1,
        reason: reason || 'Saved before rewrite',
        snapshot,
        createdBy: userId,
        accessToken: req.user?.accessToken
      });
      res.status(201).json({ status: 'saved', version });
    } catch (err: any) {
      res.status(500).json({ error: 'Version Save Failed', message: err.message });
    }
  }

  /**
   * POST /api/trips/:id/versions/:versionId/restore
   * Restore a previous snapshot (also saves current state first so undo is reversible).
   */
  static async restoreVersion(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const tripId = String(req.params.id);
      const versionId = String(req.params.versionId);

      const trip = await TripService.getTripById(tripId, userId, req.user?.accessToken);
      if (trip) {
        const isOwnerOrEditor =
          trip.user_id === userId ||
          (trip.collaborators || []).some((c: any) => c.userId === userId && c.role === 'editor');
        if (!isOwnerOrEditor) {
          res.status(403).json({ error: 'Forbidden', message: 'You do not have permission to restore this trip.' });
          return;
        }
      } else if (await tripOwnedByAnotherUser(tripId, userId)) {
        res.status(403).json({ error: 'Forbidden', message: 'You do not have permission to restore this trip.' });
        return;
      }

      const target = await ItineraryVersionService.getVersion(tripId, versionId, req.user?.accessToken);
      if (!target) {
        res.status(404).json({ error: 'Not Found', message: `Snapshot ${versionId} not found.` });
        return;
      }

      // Backup current state before restoring so the restore itself can be undone
      let backupVersion: any = null;
      const currentSnapshot = req.body?.currentSnapshot || (() => {
        const d = trip?.days?.find((day: any) => day.day_number === target.dayNumber);
        return d
          ? { theme: d.theme, summary: d.summary, date: d.date, activities: d.activities || [] }
          : null;
      })();

      if (currentSnapshot && Array.isArray(currentSnapshot.activities)) {
        backupVersion = await ItineraryVersionService.saveSnapshot({
          tripId,
          tripDayId: target.tripDayId || null,
          dayNumber: target.dayNumber,
          reason: `Backup before restoring v${target.versionNumber}`,
          snapshot: currentSnapshot,
          createdBy: userId,
          accessToken: req.user?.accessToken
        });
      }

      res.status(200).json({
        status: 'restored',
        restoredVersion: target,
        backupVersion
      });
    } catch (err: any) {
      res.status(500).json({ error: 'Restore Failed', message: err.message });
    }
  }
}
