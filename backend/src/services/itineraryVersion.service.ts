import { getAdminSupabase, getUserSupabase } from '../db/supabase.js';
import { ItineraryVersionRecord, PlannedActivity } from '../types/trip.types.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_CACHED_TRIPS = 500;
const MAX_VERSIONS_PER_DAY = 25;

// In-memory store so snapshots/rollback work in tests, offline dev, and before migration is applied
const memoryVersions = new Map<string, ItineraryVersionRecord[]>();

function getDbClient(accessToken?: string) {
  return accessToken ? getUserSupabase(accessToken) : getAdminSupabase();
}

function getCacheKey(tripId: string): string {
  return tripId;
}

function pushMemoryVersion(record: ItineraryVersionRecord): void {
  const key = getCacheKey(record.tripId);
  if (!memoryVersions.has(key) && memoryVersions.size >= MAX_CACHED_TRIPS) {
    const oldest = memoryVersions.keys().next().value;
    if (oldest) memoryVersions.delete(oldest);
  }
  const list = memoryVersions.get(key) || [];
  const next = [record, ...list];
  // Cap history per (trip, day) to keep memory bounded
  const dayCounts = new Map<number, number>();
  const trimmed = next.filter(item => {
    const c = (dayCounts.get(item.dayNumber) || 0) + 1;
    dayCounts.set(item.dayNumber, c);
    return c <= MAX_VERSIONS_PER_DAY;
  });
  memoryVersions.set(key, trimmed);
}

function normalizeSnapshotActivities(raw: any[]): PlannedActivity[] {
  return (Array.isArray(raw) ? raw : []).map((a: any, idx: number) => ({
    id: a.id,
    title: a.title || 'Untitled Activity',
    description: a.description || '',
    category: a.category || 'sightseeing',
    startTime: a.startTime || a.start_time || '09:00',
    endTime: a.endTime || a.end_time || '10:30',
    durationMinutes: Number(a.durationMinutes ?? a.duration_minutes ?? 90),
    locationName: a.locationName || a.location_name || a.title || 'Location',
    locationAddress: a.locationAddress || a.location_address || '',
    latitude: Number(a.latitude ?? 0),
    longitude: Number(a.longitude ?? 0),
    estimatedCost: Number(a.estimatedCost ?? a.estimated_cost ?? 0),
    currency: a.currency || 'USD',
    bookingRequired: Boolean(a.bookingRequired ?? a.booking_required),
    bookingStatus: a.bookingStatus || a.booking_status || 'not_booked',
    notes: a.notes || undefined,
    orderIndex: typeof a.orderIndex === 'number' ? a.orderIndex : (typeof a.order_index === 'number' ? a.order_index : idx),
    locked: Boolean(a.locked)
  }));
}

export class ItineraryVersionService {
  /**
   * Saves a snapshot of a trip day's itinerary before any rewrite or restore.
   */
  static async saveSnapshot(params: {
    tripId: string;
    tripDayId?: string | null;
    dayNumber: number;
    reason: string;
    snapshot: {
      theme?: string;
      summary?: string;
      date?: string;
      activities: any[];
      dayEstimatedCost?: number;
    };
    createdBy: string;
    accessToken?: string;
  }): Promise<ItineraryVersionRecord> {
    const existing = await this.listVersions(params.tripId, params.dayNumber, params.accessToken);
    const maxVersion = existing.reduce((m, v) => Math.max(m, v.versionNumber), 0);
    const versionNumber = maxVersion + 1;
    const activities = normalizeSnapshotActivities(params.snapshot.activities);
    const dayEstimatedCost =
      typeof params.snapshot.dayEstimatedCost === 'number'
        ? params.snapshot.dayEstimatedCost
        : activities.reduce((sum, a) => sum + (a.estimatedCost || 0), 0);

    const record: ItineraryVersionRecord = {
      id: crypto.randomUUID(),
      tripId: params.tripId,
      tripDayId: params.tripDayId || null,
      dayNumber: params.dayNumber,
      versionNumber,
      reason: params.reason || 'Saved before rewrite',
      snapshot: {
        theme: params.snapshot.theme,
        summary: params.snapshot.summary,
        date: params.snapshot.date,
        activities,
        dayEstimatedCost
      },
      createdBy: params.createdBy,
      createdAt: new Date().toISOString()
    };

    pushMemoryVersion(record);

    if (process.env.NODE_ENV !== 'test' && UUID_REGEX.test(params.tripId)) {
      try {
        const supabase = getDbClient(params.accessToken);
        await (supabase.from('itinerary_versions') as any).insert({
          id: record.id,
          trip_id: record.tripId,
          trip_day_id: record.tripDayId && UUID_REGEX.test(record.tripDayId) ? record.tripDayId : null,
          day_number: record.dayNumber,
          version_number: record.versionNumber,
          reason: record.reason,
          snapshot_json: record.snapshot,
          created_by: UUID_REGEX.test(params.createdBy) ? params.createdBy : null
        });
      } catch {
        // Fallback stays in memory cache if migration not yet applied or offline
      }
    }

    return record;
  }

  /**
   * Lists saved versions for a trip (optionally filtered by dayNumber), newest first.
   */
  static async listVersions(
    tripId: string,
    dayNumber?: number,
    accessToken?: string
  ): Promise<ItineraryVersionRecord[]> {
    const cached = (memoryVersions.get(getCacheKey(tripId)) || []).filter(v =>
      dayNumber ? v.dayNumber === dayNumber : true
    );

    if (process.env.NODE_ENV !== 'test' && UUID_REGEX.test(tripId)) {
      try {
        const supabase = getDbClient(accessToken);
        let query = (supabase.from('itinerary_versions') as any)
          .select('*')
          .eq('trip_id', tripId)
          .order('version_number', { ascending: false })
          .limit(50);

        if (dayNumber) {
          query = query.eq('day_number', dayNumber);
        }

        const { data, error } = await query;
        if (!error && Array.isArray(data) && data.length > 0) {
          const dbRecords: ItineraryVersionRecord[] = data.map((row: any) => ({
            id: row.id,
            tripId: row.trip_id,
            tripDayId: row.trip_day_id,
            dayNumber: row.day_number,
            versionNumber: row.version_number,
            reason: row.reason,
            snapshot: row.snapshot_json,
            createdBy: row.created_by,
            createdAt: row.created_at
          }));

          // Merge with any in-memory entries not yet returned by DB
          const seen = new Set(dbRecords.map(r => r.id));
          const merged = [...dbRecords, ...cached.filter(c => !seen.has(c.id))];
          merged.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
          return merged;
        }
      } catch {
        // Return in-memory cache
      }
    }

    return [...cached].sort((a, b) => b.versionNumber - a.versionNumber);
  }

  /**
   * Retrieves a single version snapshot by ID.
   */
  static async getVersion(
    tripId: string,
    versionId: string,
    accessToken?: string
  ): Promise<ItineraryVersionRecord | null> {
    const cached = (memoryVersions.get(getCacheKey(tripId)) || []).find(v => v.id === versionId);
    if (cached) return cached;

    if (process.env.NODE_ENV !== 'test' && UUID_REGEX.test(tripId) && UUID_REGEX.test(versionId)) {
      try {
        const supabase = getDbClient(accessToken);
        const { data, error } = await (supabase.from('itinerary_versions') as any)
          .select('*')
          .eq('trip_id', tripId)
          .eq('id', versionId)
          .maybeSingle();

        if (!error && data) {
          return {
            id: data.id,
            tripId: data.trip_id,
            tripDayId: data.trip_day_id,
            dayNumber: data.day_number,
            versionNumber: data.version_number,
            reason: data.reason,
            snapshot: data.snapshot_json,
            createdBy: data.created_by,
            createdAt: data.created_at
          };
        }
      } catch {
        return null;
      }
    }

    return null;
  }

  /**
   * Clears cached versions for a trip (used by tests).
   */
  static clearTripCache(tripId: string): void {
    memoryVersions.delete(getCacheKey(tripId));
  }
}
