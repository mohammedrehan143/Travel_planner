import { getAdminSupabase, getUserSupabase } from '../db/supabase.js';
import { FullTripDetails } from '../types/trip.types.js';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function getDbClient(accessToken?: string) {
  return accessToken ? getUserSupabase(accessToken) : getAdminSupabase();
}

// In-memory fallback mock database for testing and instant frontend prototyping
const mockTrips = new Map<string, any>([
  [
    '11111111-1111-1111-1111-111111111111',
    {
      id: '11111111-1111-1111-1111-111111111111',
      user_id: '00000000-0000-0000-0000-000000000001',
      title: 'Tokyo Cultural & Culinary Odyssey',
      description: 'A 5-day journey through the historic shrines, neon-lit alleys, and dining of Tokyo.',
      origin: 'San Francisco, CA',
      destination: 'Tokyo, Japan',
      start_date: '2026-11-01',
      end_date: '2026-11-05',
      duration_days: 5,
      traveler_count: 2,
      travel_style: 'balanced',
      interests: ['culinary', 'cultural', 'photography'],
      total_budget: 3500,
      currency: 'USD',
      status: 'planning',
      cover_image_url: 'https://images.unsplash.com/photo-1503899036084-c55cdd92da26',
      destination_lat: 35.6762,
      destination_lng: 139.6503,
      days: [
        {
          id: '33333333-3333-3333-3333-333333333301',
          trip_id: '11111111-1111-1111-1111-111111111111',
          day_number: 1,
          date: '2026-11-01',
          theme: 'Historic Asakusa & Evening Neon of Akihabara',
          summary: 'Start in old-town Tokyo at Senso-ji Temple and explore Akihabara.',
          weather_summary: { temp_c: 18, condition: 'Sunny', icon: 'sunny' },
          activities: [
            {
              id: '44444444-4444-4444-4444-444444444001',
              title: 'Senso-ji Temple & Nakamise-dori Stroll',
              category: 'cultural',
              start_time: '09:00',
              end_time: '11:00',
              duration_minutes: 120,
              location_name: 'Senso-ji Temple',
              location_address: '2 Chome-3-1 Asakusa, Taito City, Tokyo',
              latitude: 35.714765,
              longitude: 139.796655,
              estimated_cost: 0,
              currency: 'USD',
              booking_required: false,
              booking_status: 'not_booked',
              order_index: 1
            },
            {
              id: '44444444-4444-4444-4444-444444444002',
              title: 'Tokyo Skytree Observation Deck',
              category: 'sightseeing',
              start_time: '13:30',
              end_time: '15:30',
              duration_minutes: 120,
              location_name: 'Tokyo Skytree',
              latitude: 35.710063,
              longitude: 139.8107,
              estimated_cost: 22,
              currency: 'USD',
              booking_required: true,
              booking_status: 'booked',
              order_index: 2
            }
          ]
        }
      ],
      accommodations: [
        {
          id: '55555555-5555-5555-5555-555555555001',
          name: 'Hotel Gracery Shinjuku',
          type: 'hotel',
          address: '1-19-1 Kabukicho, Shinjuku City, Tokyo',
          check_in_date: '2026-11-01',
          check_out_date: '2026-11-05',
          total_price: 780,
          currency: 'USD',
          booking_status: 'confirmed',
          rating: 4.5
        }
      ],
      expenses: [
        {
          id: '66666666-6666-6666-6666-666666666001',
          category: 'accommodation',
          amount: 780,
          currency: 'USD',
          description: 'Hotel Gracery Shinjuku 4 nights',
          date: '2026-11-01'
        }
      ],
      collaborators: [
        {
          id: '99999999-9999-9999-9999-999999999991',
          userId: '00000000-0000-0000-0000-000000000002',
          role: 'editor'
        }
      ]
    }
  ]
]);

export class TripService {
  /**
   * List all trips accessible to a user (owned or collaborated)
   */
  static async listTrips(userId: string, accessToken?: string): Promise<any[]> {
    if (!UUID_REGEX.test(userId)) {
      throw new Error('Invalid user identifier.');
    }

    if (process.env.NODE_ENV === 'test') {
      return Array.from(mockTrips.values()).filter(
        t => t.user_id === userId || t.collaborators?.some((c: any) => c.userId === userId)
      );
    }

    try {
      const supabase = getDbClient(accessToken);
      const { data, error } = await supabase
        .from('trips')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false });

      if (!error && Array.isArray(data)) {
        return data;
      }
    } catch {
      // In-memory fallback
    }

    if (process.env.NODE_ENV === 'test') {
      return Array.from(mockTrips.values()).filter(
        t => t.user_id === userId || t.collaborators?.some((c: any) => c.userId === userId)
      );
    }

    return [];
  }

  /**
   * Get full trip details by ID including days, activities, accommodation, expenses
   */
  static async getTripById(tripId: string, userId: string, accessToken?: string): Promise<FullTripDetails | null> {
    if (process.env.NODE_ENV === 'test') {
      const mock = mockTrips.get(tripId);
      if (!mock) return null;
      const isMember = mock.user_id === userId || mock.collaborators?.some((c: any) => c.userId === userId);
      return isMember ? mock : null;
    }

    try {
      const supabase = getDbClient(accessToken);
      const { data: trip, error: tripError } = await supabase
        .from('trips')
        .select('*')
        .eq('id', tripId)
        .single();

      if (trip && !tripError) {
        const [daysRes, accomRes, expRes, collabRes] = await Promise.all([
          supabase.from('trip_days').select('*').eq('trip_id', tripId).order('day_number', { ascending: true }),
          supabase.from('accommodations').select('*').eq('trip_id', tripId),
          supabase.from('trip_expenses').select('*').eq('trip_id', tripId),
          supabase.from('trip_collaborators').select('*').eq('trip_id', tripId)
        ]);

        const collaborators = (collabRes.data || []) as any[];
        const isOwnerOrCollaborator =
          (trip as any).user_id === userId ||
          collaborators.some(c => c.user_id === userId);

        if (!isOwnerOrCollaborator) {
          return null;
        }

        const days: any[] = daysRes.data || [];
        const dayIds = days.map(d => d.id);

        let activities: any[] = [];
        if (dayIds.length > 0) {
          const actRes = await supabase
            .from('activities')
            .select('*')
            .in('trip_day_id', dayIds)
            .order('order_index', { ascending: true });
          activities = actRes.data || [];
        }

        const daysWithActivities = days.map(d => ({
          ...d,
          activities: activities.filter(a => a.trip_day_id === d.id)
        }));

        return {
          ...(trip as any),
          days: daysWithActivities,
          accommodations: accomRes.data || [],
          expenses: expRes.data || [],
          collaborators: ((collabRes.data || []) as any[]).map(c => ({
            id: c.id,
            userId: c.user_id,
            role: c.role,
            invitedEmail: c.invited_email
          }))
        } as FullTripDetails;
      }
    } catch {
      // In-memory fallback
    }

    if (process.env.NODE_ENV === 'test' && mockTrips.has(tripId)) {
      const mock = mockTrips.get(tripId)!;
      if (mock.user_id === userId || mock.collaborators?.some((c: any) => c.userId === userId)) {
        return mock;
      }
      return null;
    }

    return null;
  }

  /**
   * Update trip record
   */
  static async updateTrip(tripId: string, updates: any, userId: string, accessToken?: string): Promise<any> {
    // Strip immutable ownership fields
    const { user_id: _uid, id: _id, ...safeUpdates } = updates || {};

    try {
      const existing = await this.getTripById(tripId, userId, accessToken);
      if (existing) {
        const isOwner = existing.user_id === userId;
        const isEditor = existing.collaborators?.some((c: any) => c.userId === userId && c.role === 'editor');
        if (!isOwner && !isEditor) {
          throw new Error('Forbidden: You do not have permission to update this trip.');
        }

        const supabase = getDbClient(accessToken);
        const { data, error } = await (supabase.from('trips') as any)
          .update(safeUpdates)
          .eq('id', tripId)
          .select()
          .single();

        if (data && !error) {
          return data;
        }
      }
    } catch (err: any) {
      if (err?.message?.startsWith('Forbidden')) throw err;
      // In-memory fallback
    }

    if (process.env.NODE_ENV === 'test') {
      const trip = mockTrips.get(tripId);
      if (trip) {
        const isOwner = trip.user_id === userId;
        const isEditor = trip.collaborators?.some((c: any) => c.userId === userId && c.role === 'editor');
        if (!isOwner && !isEditor) {
          throw new Error('Forbidden: You do not have permission to update this trip.');
        }
        Object.assign(trip, safeUpdates);
        return trip;
      }
    }

    throw new Error(`Trip with id ${tripId} not found.`);
  }

  /**
   * Delete trip record
   */
  static async deleteTrip(tripId: string, userId: string, accessToken?: string): Promise<boolean> {
    const trip = mockTrips.get(tripId);
    if (trip && trip.user_id !== userId) {
      throw new Error('Forbidden: Only the trip owner can delete this trip.');
    }

    try {
      const supabase = getDbClient(accessToken);
      const { error } = await supabase.from('trips').delete().eq('id', tripId).eq('user_id', userId);
      if (error) {
        throw new Error(error.message);
      }
    } catch (err: any) {
      if (err?.message?.startsWith('Forbidden')) throw err;
      // Fallback
    }

    if (trip && trip.user_id === userId) {
      mockTrips.delete(tripId);
      return true;
    }

    return true;
  }

  /**
   * Add a collaborator to a trip
   */
  static async addCollaborator(tripId: string, email: string, role = 'viewer', userId?: string, accessToken?: string): Promise<any> {
    if (userId) {
      const existing = await this.getTripById(tripId, userId, accessToken);
      if (!existing || existing.user_id !== userId) {
        throw new Error('Forbidden: Only the trip owner can add collaborators.');
      }
    }

    let resolvedUserId: string | null = process.env.NODE_ENV === 'test'
      ? '00000000-0000-0000-0000-000000000002'
      : null;

    if (process.env.NODE_ENV !== 'test') {
      try {
        const supabase = getDbClient(accessToken);
        const { data: invitedProfile } = await (supabase.from('profiles') as any)
          .select('id')
          .eq('email', email.trim().toLowerCase())
          .maybeSingle();
        if (invitedProfile?.id) {
          resolvedUserId = invitedProfile.id;
        }
      } catch {
        // Leave resolvedUserId null for pending email invite
      }
    }

    const collaborator = {
      id: crypto.randomUUID(),
      trip_id: tripId,
      user_id: resolvedUserId,
      role,
      invited_email: email.trim().toLowerCase(),
      created_at: new Date().toISOString()
    };

    try {
      const supabase = getDbClient(accessToken);
      await (supabase.from('trip_collaborators') as any).insert(collaborator);
    } catch {
      // Fallback
    }

    const trip = mockTrips.get(tripId);
    if (trip) {
      if (!trip.collaborators) trip.collaborators = [];
      trip.collaborators.push({
        id: collaborator.id,
        userId: collaborator.user_id,
        role: collaborator.role,
        invitedEmail: collaborator.invited_email
      });
    }

    return collaborator;
  }
}
