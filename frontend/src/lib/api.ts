import { Trip, TripDay, Activity, AgentRun, TripCreateWizardInput, VenueTopic, PlacesSearchResponse, CuratedVenueItem, SubDomainHotelOption, DayRewritePreview, ItineraryVersionRecord } from '../types';
import { supabase, isSupabaseConfigured, getSupabaseProjectRef, isConfiguredAnonKey } from './supabase';
import { getAccurateFlightEstimate } from './flightPricing';
import { AUTH_EXPIRED_EVENT } from '../context/AuthContext';

const API_URL = (
  import.meta.env.VITE_API_URL ||
  import.meta.env.VITE_BACKEND_URL ||
  import.meta.env.VITE_BACKEND_API_URL ||
  'http://localhost:5000'
).replace(/\/api\/?$/, '').replace(/\/+$/, '');

export interface PlanGenerationRequest extends TripCreateWizardInput {
  user_id?: string;
  notes?: string;
}

export interface PlanGenerationResponse {
  run_id: string;
  trip: Trip;
  days: TripDay[];
  activities: Record<string, Activity[]>;
}

export interface ModifyItineraryRequest {
  trip_id: string;
  day_id?: string;
  day_number?: number;
  user_prompt: string;
  context?: Record<string, unknown>;
  conversationId?: string;
  recentMessages?: Array<{ role: 'user' | 'assistant'; content: string }>;
}

export interface ModifyItineraryResponse {
  message: string;
  action?: 'chat' | 'plan_new_trip';
  createdTrip?: PlanGenerationResponse;
  updated_activities?: Activity[];
  new_activity?: Activity;
  removed_activity_id?: string;
  regenerated_day?: TripDay;
  conversationId?: string;
  tripMemory?: any;
  authRequired?: boolean;
}

export interface ConversationItem {
  conversationId: string;
  title: string;
  updatedAt: string;
  messageCount: number;
  destination?: string;
}

export interface ConversationDetail {
  conversationId: string;
  userId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content: string;
    timestamp: string;
    action?: string;
    createdTrip?: any;
  }>;
  tripMemory: Record<string, any>;
  summary?: string;
}

export interface HangoutPlace {
  id?: string;
  name: string;
  category?: string;
  address?: string;
  lat: number;
  lng: number;
  rating?: number;
  estimatedCost?: number;
  description?: string;
  photoUrl?: string;
}

export interface ValidationResult {
  valid: boolean;
  score: number;
  checks: Array<{
    type: 'budget' | 'schedule' | 'distance' | 'hours';
    status: 'pass' | 'warning' | 'fail';
    message: string;
  }>;
}

export interface VoiceConfigResponse {
  status: string;
  supportedLanguages: Array<{ code: string; name: string; locale: string }>;
  availableVoices: Array<{ id: string; name: string; gender: string }>;
  defaultVoice: string;
  sttProvider: string;
  ttsProvider: string;
  serverSTTAvailable: boolean;
  serverTTSAvailable: boolean;
}

export interface STTResponse {
  status: string;
  text: string;
  language: string;
  provider: string;
  durationSeconds?: number;
}

export interface TTSResponse {
  status: string;
  audioData?: string | null;
  cleanText: string;
  mimeType: string;
  provider: string;
}

export type AuthFailureCode =
  | 'DEMO_MODE'
  | 'NO_SESSION'
  | 'TOKEN_EXPIRED'
  | 'INVALID_JWT'
  | 'PROJECT_MISMATCH'
  | 'UNAUTHORIZED';

export class AuthenticationRequiredError extends Error {
  public readonly code: AuthFailureCode;

  constructor(
    message = 'Please sign in with your account to use this feature.',
    code: AuthFailureCode = 'UNAUTHORIZED'
  ) {
    super(message);
    this.name = 'AuthenticationRequiredError';
    this.code = code;
  }
}

export class NetworkConnectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NetworkConnectionError';
  }
}

interface SafeJwtClaims {
  exp?: number;
  iss?: string;
  ref?: string;
  role?: string;
  hasSub: boolean;
}

function parseJwtClaimsSafe(token: string): SafeJwtClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const jsonStr =
      typeof atob === 'function'
        ? atob(padded)
        : (globalThis as any).Buffer.from(padded, 'base64').toString('utf8');
    const payload = JSON.parse(jsonStr);
    let ref = typeof payload.ref === 'string' ? payload.ref : undefined;
    const iss = typeof payload.iss === 'string' ? payload.iss : undefined;
    if (!ref && iss) {
      try {
        ref = new URL(iss).hostname.split('.')[0];
      } catch {
        // ignore non-URL iss
      }
    }
    return {
      exp: typeof payload.exp === 'number' ? payload.exp : undefined,
      iss,
      ref,
      role: typeof payload.role === 'string' ? payload.role : undefined,
      hasSub: typeof payload.sub === 'string' && payload.sub.length > 0,
    };
  } catch {
    return null;
  }
}

function notifyAuthExpired(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_EXPIRED_EVENT));
  }
}

function isDemoSessionActive(): boolean {
  return (
    !isSupabaseConfigured ||
    (typeof window !== 'undefined' && localStorage.getItem('trippilot_demo_user') === 'true')
  );
}

/**
 * Centralized authentication header utility for all protected backend API calls.
 * - Rejects local demo mode (never sends fake tokens or anon keys as Bearer tokens)
 * - Retrieves the latest Supabase session and refreshes expiring/expired tokens
 * - Guarantees a valid, non-empty Authorization: Bearer <access_token> header
 */
export async function getAuthHeaders(options?: { forceRefresh?: boolean }): Promise<Record<string, string>> {
  if (isDemoSessionActive()) {
    console.warn('[Auth] Blocked protected API call while in local demo mode.');
    throw new AuthenticationRequiredError(
      'You are currently in Demo Mode. Please sign in with a real account to use AI chat and persistent backend features.',
      'DEMO_MODE'
    );
  }

  let activeSession = null;

  if (options?.forceRefresh) {
    console.info('[Auth] Forcing Supabase session token refresh...');
    const { data: refreshed, error: refreshErr } = await supabase.auth.refreshSession();
    if (refreshErr || !refreshed?.session?.access_token) {
      console.warn('[Auth] Forced session refresh failed:', refreshErr?.message || 'No session returned');
      notifyAuthExpired();
      throw new AuthenticationRequiredError('Your session has expired. Please sign in again.', 'TOKEN_EXPIRED');
    }
    activeSession = refreshed.session;
    console.info('[Auth] Supabase session refreshed successfully.');
  } else {
    const { data, error } = await supabase.auth.getSession();
    if (error) {
      console.warn('[Auth] Failed to retrieve Supabase session:', error.message);
      throw new AuthenticationRequiredError('Your session could not be verified. Please sign in again.', 'NO_SESSION');
    }

    activeSession = data?.session ?? null;
    if (!activeSession) {
      console.warn('[Auth] No active Supabase session found for protected API request.');
      throw new AuthenticationRequiredError(
        'Please sign in with your account to access AI chat and trip planning services.',
        'NO_SESSION'
      );
    }

    const tokenPreview = activeSession.access_token?.trim() || '';
    const claims = tokenPreview ? parseJwtClaimsSafe(tokenPreview) : null;
    const sessionExpiresAtMs = activeSession.expires_at ? activeSession.expires_at * 1000 : null;
    const claimExpiresAtMs = claims?.exp ? claims.exp * 1000 : null;
    const effectiveExpiresAtMs =
      sessionExpiresAtMs !== null && claimExpiresAtMs !== null
        ? Math.min(sessionExpiresAtMs, claimExpiresAtMs)
        : (sessionExpiresAtMs ?? claimExpiresAtMs);

    if (effectiveExpiresAtMs !== null && effectiveExpiresAtMs <= Date.now() + 30_000) {
      console.info('[Auth] Supabase access token expired or expiring soon; attempting refresh...');
      const { data: refreshed, error: refreshErr } = await supabase.auth.refreshSession();
      if (refreshErr || !refreshed?.session?.access_token) {
        console.warn('[Auth] Supabase session refresh failed:', refreshErr?.message || 'No session returned');
        notifyAuthExpired();
        throw new AuthenticationRequiredError('Your session has expired. Please sign in again.', 'TOKEN_EXPIRED');
      }
      activeSession = refreshed.session;
      console.info('[Auth] Supabase session refreshed successfully.');
    }
  }

  const accessToken = activeSession?.access_token?.trim();
  if (!accessToken) {
    console.warn('[Auth] Active Supabase session is missing an access token.');
    throw new AuthenticationRequiredError('Authentication token is missing. Please sign in again.', 'NO_SESSION');
  }

  const claims = parseJwtClaimsSafe(accessToken);
  if (
    !claims ||
    isConfiguredAnonKey(accessToken) ||
    claims.role === 'anon' ||
    claims.role === 'service_role' ||
    !claims.hasSub
  ) {
    console.warn('[Auth] Refusing to send invalid or non-user JWT as Bearer token.');
    throw new AuthenticationRequiredError(
      'Your authentication token is invalid. Please sign in with a valid user account.',
      'INVALID_JWT'
    );
  }

  const configuredRef = getSupabaseProjectRef();
  if (configuredRef && claims.ref && claims.ref !== configuredRef) {
    console.warn(
      `[Auth] Supabase project mismatch detected in cached session (token ref=${claims.ref}, configured ref=${configuredRef}).`
    );
    notifyAuthExpired();
    throw new AuthenticationRequiredError(
      'Your session belongs to a different Supabase project. Please sign in again.',
      'PROJECT_MISMATCH'
    );
  }

  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${accessToken}`,
  };
}

/**
 * Shared protected-endpoint fetch helper.
 * - Attaches fresh Supabase Bearer token via getAuthHeaders()
 * - Separates network failures from HTTP 401 authentication errors
 * - On 401, attempts a single token refresh and retry before failing cleanly
 */
async function authenticatedFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const authHeaders = await getAuthHeaders();
  const method = (init.method || 'GET').toUpperCase();
  const buildHeaders = (auth: Record<string, string>): Record<string, string> => ({
    ...(init.headers as Record<string, string> | undefined),
    ...auth,
  });

  const performFetch = async (headers: Record<string, string>): Promise<Response> => {
    try {
      return await fetch(`${API_URL}${path}`, {
        ...init,
        headers: buildHeaders(headers),
      });
    } catch (networkErr: any) {
      console.warn(`[Network] Request ${method} ${path} failed to reach ${API_URL}:`, networkErr?.message || networkErr);
      throw new NetworkConnectionError(
        `Could not connect to the TripPilot backend at ${API_URL}. Check that the backend is running and Vercel's API URL is correct.`
      );
    }
  };

  let res = await performFetch(authHeaders);

  if (res.status === 401) {
    const errJson = await res.clone().json().catch(() => ({}));
    const backendCode = typeof errJson.code === 'string' ? errJson.code : '';
    console.warn(
      `[Auth] ${method} ${path} returned 401 Unauthorized (code=${backendCode || 'unknown'}, reason=${errJson.message || errJson.error || 'none'}).`
    );

    if (backendCode === 'SUPABASE_PROJECT_MISMATCH') {
      throw new AuthenticationRequiredError(
        'Authentication failed (401): frontend and backend Supabase project URLs do not match. Please contact support or verify environment variables.',
        'PROJECT_MISMATCH'
      );
    }

    // Attempt one silent refresh & retry in case of clock skew or just-expired JWT
    let refreshedHeaders: Record<string, string> | null = null;
    try {
      refreshedHeaders = await getAuthHeaders({ forceRefresh: true });
    } catch (refreshErr) {
      if (refreshErr instanceof AuthenticationRequiredError) {
        throw refreshErr;
      }
    }

    if (refreshedHeaders && refreshedHeaders.Authorization !== authHeaders.Authorization) {
      res = await performFetch(refreshedHeaders);
      if (res.status !== 401) {
        return res;
      }
      const retryErrJson = await res.clone().json().catch(() => ({}));
      console.warn(
        `[Auth] Retry after refresh for ${method} ${path} still returned 401 (code=${retryErrJson.code || 'unknown'}). Check that frontend VITE_SUPABASE_URL and backend SUPABASE_URL match.`
      );
    }

    notifyAuthExpired();
    throw new AuthenticationRequiredError(
      'Authentication failed (401 Unauthorized). Your session may have expired or does not match the backend Supabase project. Please sign in again.',
      'UNAUTHORIZED'
    );
  }

  return res;
}

export const TripPilotAPI = {
  async searchHangoutPlaces(destination: string, location?: { lat: number; lng: number }, query = 'popular places for friends to hang out'): Promise<HangoutPlace[]> {
    const params = new URLSearchParams({ destination, query, limit: '8' });
    if (location && (location.lat !== 0 || location.lng !== 0)) {
      params.set('lat', String(location.lat));
      params.set('lng', String(location.lng));
    }
    const response = await fetch(`${API_URL}/api/integrations/places/search?${params}`);
    if (!response.ok) throw new Error('Could not find nearby places right now.');
    const data = await response.json();
    return Array.isArray(data.places) ? data.places : [];
  },

  async searchPlacesByCategory(options: {
    destination: string;
    categories?: string[];
    category?: string;
    query?: string;
    limit?: number;
  }): Promise<PlacesSearchResponse> {
    const params = new URLSearchParams({ destination: options.destination });
    if (options.categories && options.categories.length > 0) {
      params.set('categories', options.categories.join(','));
    } else if (options.category) {
      params.set('category', options.category);
    }
    if (options.query) {
      params.set('query', options.query);
    }
    if (options.limit) {
      params.set('limit', String(options.limit));
    }

    const response = await fetch(`${API_URL}/api/integrations/places/search?${params}`);
    if (!response.ok) throw new Error('Could not search places by category right now.');
    return await response.json();
  },

  async getCuratedVenuesByTopic(destination: string, limit = 12): Promise<VenueTopic[]> {
    const params = new URLSearchParams({ destination, limit: String(limit) });
    const response = await fetch(`${API_URL}/api/integrations/places/by-topic?${params}`);
    if (!response.ok) throw new Error('Could not fetch curated venues by topic.');
    const data = await response.json();
    return Array.isArray(data.topics) ? data.topics : [];
  },

  async getAccommodations(options: {
    destination: string;
    nights?: number;
    travelStyle?: string;
    currency?: string;
    budget?: number;
  }): Promise<SubDomainHotelOption[]> {
    const params = new URLSearchParams({ destination: options.destination });
    if (options.nights) params.set('nights', String(options.nights));
    if (options.travelStyle) params.set('travelStyle', options.travelStyle);
    if (options.currency) params.set('currency', options.currency);
    if (options.budget) params.set('budget', String(options.budget));

    const response = await fetch(`${API_URL}/api/integrations/accommodations?${params}`);
    if (!response.ok) throw new Error('Could not fetch accommodations right now.');
    const data = await response.json();
    return Array.isArray(data.accommodations) ? data.accommodations : [];
  },

  /**
   * Request agentic itinerary generation
   */
  async startTripPlanning(
    input: PlanGenerationRequest,
    onProgress?: (step: string, percent: number, logMsg: string) => void
  ): Promise<PlanGenerationResponse> {
    const payload = {
      origin: input.origin,
      destination: input.destination,
      startDate: input.start_date,
      endDate: input.end_date,
      travelerCount: input.traveler_count,
      travelCompanion: input.travel_companion,
      budget: input.total_budget,
      currency: input.currency,
      travelStyle: input.travel_style,
      interests: input.interests,
      transportPreference: input.transport_preference,
      accommodationPreference: input.accommodation_preference,
      notes: input.notes || `Curated ${input.travel_style} travel`,
      asyncExecution: false,
    };

    if (onProgress) onProgress('interpret_request', 15, `Interpreting trip preferences for ${input.destination}...`);

    const res = await authenticatedFetch('/api/trips/plan', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      const errMsg = errJson.message || errJson.error || `Server responded with HTTP ${res.status}`;
      throw new Error(`Trip planning error: ${errMsg}`);
    }

    const data = await res.json();
    if (data.itinerary) {
      if (onProgress) onProgress('save_trip', 100, `Finalizing structured itinerary for ${input.destination}...`);
      return mapBackendItineraryToFrontend(data);
    }

    throw new Error('Trip planning service returned an invalid itinerary structure.');
  },

  /**
   * Check status of long-running agent run
   */
  async getAgentRunStatus(runId: string): Promise<AgentRun | null> {
    try {
      const res = await authenticatedFetch(`/api/agent-runs/${encodeURIComponent(runId)}`);
      if (res.ok) return await res.json();
    } catch (e) {
      if (e instanceof AuthenticationRequiredError) {
        console.warn('[Auth] Skipping agent-run status poll:', e.message);
      }
    }
    return null;
  },

  /**
   * Modify itinerary using natural language AI chat with conversational memory
   */
  async modifyItinerary(req: ModifyItineraryRequest): Promise<ModifyItineraryResponse> {
    const chatContext: Record<string, unknown> = {
      ...(req.context || { destination: req.trip_id }),
      ...(req.day_number && !req.context?.targetDayNumber ? { targetDayNumber: req.day_number } : {}),
      ...(req.trip_id && req.trip_id !== 'new-trip' && !req.context?.tripId ? { tripId: req.trip_id } : {}),
    };

    let res: Response;
    try {
      res = await authenticatedFetch('/api/agent/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: req.user_prompt,
          context: chatContext,
          conversationId: req.conversationId,
          recentMessages: req.recentMessages,
        }),
      });
    } catch (err: any) {
      if (err instanceof AuthenticationRequiredError) {
        return { message: err.message, authRequired: true };
      }
      if (err instanceof NetworkConnectionError) {
        return { message: err.message };
      }
      return {
        message: err?.message || `I couldn't connect to the TripPilot backend at ${API_URL}.`,
      };
    }

    if (res.ok) {
      const data = await res.json();
      let createdTripPlan: PlanGenerationResponse | undefined;

      if (data.createdTrip) {
        createdTripPlan = mapBackendItineraryToFrontend({
          itinerary: data.createdTrip,
          runId: data.runId,
        });
      }

      return {
        message: data.message || 'I have generated recommendations for you.',
        action: data.action,
        createdTrip: createdTripPlan,
        conversationId: data.conversationId,
        tripMemory: data.tripMemory,
      };
    }

    const error = await res.json().catch(() => ({}));
    let message = error.message;
    if (!message || message.includes('429') || res.status === 429) {
      message = 'The AI assistant is experiencing high request volume on the free tier. Please wait a moment and try again.';
    } else if (res.status >= 500) {
      message = 'TripPilot AI service is momentarily busy. Please try again in a few seconds.';
    }
    return { message };
  },

  /**
   * List user's persistent travel conversation threads
   */
  async getConversations(): Promise<ConversationItem[]> {
    try {
      const res = await authenticatedFetch('/api/agent/conversations');
      if (res.ok) {
        const data = await res.json();
        return data.conversations || [];
      }
    } catch (e) {
      if (e instanceof AuthenticationRequiredError) {
        console.info('[Auth] Conversations disabled:', e.message);
      } else {
        console.warn('Failed to load conversations:', e);
      }
    }
    return [];
  },

  /**
   * Retrieve a specific conversation thread with full message history and trip memory
   */
  async getConversation(conversationId: string): Promise<ConversationDetail | null> {
    try {
      const res = await authenticatedFetch(`/api/agent/conversations/${encodeURIComponent(conversationId)}`);
      if (res.ok) {
        const data = await res.json();
        return data.conversation || null;
      }
    } catch (e) {
      if (e instanceof AuthenticationRequiredError) {
        console.info('[Auth] Conversation fetch skipped:', e.message);
      } else {
        console.warn('Failed to retrieve conversation:', e);
      }
    }
    return null;
  },

  /**
   * Create a fresh persistent conversation thread
   */
  async createConversation(): Promise<ConversationDetail | null> {
    try {
      const res = await authenticatedFetch('/api/agent/conversations', {
        method: 'POST',
      });
      if (res.ok) {
        const data = await res.json();
        return data.conversation || null;
      }
    } catch (e) {
      if (e instanceof AuthenticationRequiredError) {
        console.info('[Auth] Conversation creation skipped:', e.message);
      } else {
        console.warn('Failed to create new conversation:', e);
      }
    }
    return null;
  },

  /**
   * Fetch active voice assistant configuration (languages, voices, providers)
   */
  async getVoiceConfig(): Promise<VoiceConfigResponse> {
    try {
      const res = await fetch(`${API_URL}/api/voice/config`, {
        headers: { Accept: 'application/json' },
      });
      if (res.ok) {
        return await res.json();
      }
    } catch (e) {
      console.warn('Failed to fetch voice config from backend:', e);
    }
    return {
      status: 'fallback',
      supportedLanguages: [
        { code: 'en', name: 'English', locale: 'en-US' },
        { code: 'hi', name: 'हिन्दी (Hindi)', locale: 'hi-IN' },
        { code: 'kn', name: 'ಕನ್ನಡ (Kannada)', locale: 'kn-IN' }
      ],
      availableVoices: [
        { id: 'alloy', name: 'Alloy', gender: 'neutral' },
        { id: 'echo', name: 'Echo', gender: 'male' },
        { id: 'fable', name: 'Fable', gender: 'neutral' },
        { id: 'onyx', name: 'Onyx', gender: 'male' },
        { id: 'nova', name: 'Nova', gender: 'female' },
        { id: 'shimmer', name: 'Shimmer', gender: 'female' }
      ],
      defaultVoice: 'alloy',
      sttProvider: 'browser-speech-recognition',
      ttsProvider: 'browser-speech-synthesis',
      serverSTTAvailable: false,
      serverTTSAvailable: false
    };
  },

  /**
   * Convert speech audio to text via backend STT service
   */
  async speechToText(options: { audioBase64: string; format?: string; language?: string }): Promise<STTResponse> {
    const res = await authenticatedFetch('/api/voice/stt', {
      method: 'POST',
      body: JSON.stringify({
        audio: options.audioBase64,
        format: options.format,
        language: options.language,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Speech-to-text transcription failed.');
    }
    return res.json();
  },

  /**
   * Convert AI response text into natural speech audio
   */
  async textToSpeech(options: { text: string; voice?: string; language?: string; speed?: number }): Promise<TTSResponse> {
    const res = await authenticatedFetch('/api/voice/tts', {
      method: 'POST',
      body: JSON.stringify(options),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || 'Text-to-speech synthesis failed.');
    }
    return res.json();
  },

  /**
   * Regenerate activities for a single day (legacy direct-apply wrapper).
   */
  async regenerateDay(tripId: string, dayId: string, prompt?: string, dayNumber: number = 1): Promise<Activity[]> {
    const res = await authenticatedFetch(`/api/trips/${encodeURIComponent(tripId)}/regenerate-day`, {
      method: 'POST',
      body: JSON.stringify({
        dayNumber,
        focus: prompt || 'Alternative local highlights and dining',
      }),
    });

    if (res.ok) {
      const data = await res.json();
      if (data.day?.activities) {
        return data.day.activities.map((a: any, idx: number) => ({
          id: a.id || `act-regen-${Date.now()}-${idx}`,
          trip_id: tripId,
          trip_day_id: dayId,
          title: a.title,
          description: a.description,
          category: a.category || 'sightseeing',
          start_time: a.startTime || '10:00',
          end_time: a.endTime || '12:00',
          duration_minutes: a.durationMinutes || 120,
          location_name: a.locationName || a.title,
          location_address: a.locationAddress,
          latitude: a.latitude,
          longitude: a.longitude,
          estimated_cost: a.estimatedCost || 0,
          currency: a.currency || 'USD',
          booking_required: Boolean(a.bookingRequired),
          booking_status: a.bookingStatus || 'not_booked',
          notes: a.notes,
          locked: Boolean(a.locked),
          order_index: idx,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }));
      }
    }

    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || err.error || 'Could not regenerate day itinerary.');
  },

  /**
   * Preview a regenerated day schedule WITHOUT modifying stored data.
   * Respects pinned/locked activities so only unlocked slots are replanned.
   */
  async previewRegenerateDay(options: {
    trip: Trip;
    day: TripDay;
    currentActivities: Activity[];
    lockedActivityIds: string[];
    prompt?: string;
    customPacing?: 'relaxed' | 'packed' | 'adventure' | 'cultural';
  }): Promise<DayRewritePreview> {
    const { trip, day, currentActivities, lockedActivityIds, prompt, customPacing } = options;
    const lockedSet = new Set(lockedActivityIds);
    const lockedActivities = currentActivities
      .filter((a) => lockedSet.has(a.id))
      .map((a) => ({
        id: a.id,
        title: a.title,
        description: a.description || '',
        category: a.category,
        startTime: a.start_time,
        endTime: a.end_time,
        durationMinutes: a.duration_minutes,
        locationName: a.location_name,
        locationAddress: a.location_address,
        latitude: a.latitude || trip.destination_lat || 0,
        longitude: a.longitude || trip.destination_lng || 0,
        estimatedCost: a.estimated_cost,
        currency: a.currency || trip.currency,
        bookingRequired: a.booking_required,
        bookingStatus: a.booking_status,
        notes: a.notes,
        orderIndex: a.order_index,
        locked: true,
      }));

    const res = await authenticatedFetch(`/api/trips/${encodeURIComponent(trip.id)}/regenerate-day`, {
      method: 'POST',
      body: JSON.stringify({
        dayNumber: day.day_number,
        focus: prompt || 'Alternative local highlights and dining',
        customPacing,
        preview: true,
        lockedActivityIds,
        lockedActivities,
        trip: {
          ...trip,
          days: [
            {
              ...day,
              activities: currentActivities.map((a) => ({
                ...a,
                locked: lockedSet.has(a.id),
              })),
            },
          ],
        },
      }),
    });

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || err.error || 'Could not generate preview for this day.');
    }

    const data = await res.json();
    const rawProposed = data.proposedDay?.activities || data.day?.activities || [];
    const proposedActivities: Activity[] = rawProposed.map((a: any, idx: number) => ({
      id: a.id && isValidUUID(a.id) ? a.id : generateSafeUUID(),
      trip_id: trip.id,
      trip_day_id: day.id,
      title: a.title,
      description: a.description,
      category: a.category || 'sightseeing',
      start_time: a.startTime || a.start_time || '10:00',
      end_time: a.endTime || a.end_time || '12:00',
      duration_minutes: a.durationMinutes || a.duration_minutes || 120,
      location_name: a.locationName || a.location_name || a.title,
      location_address: a.locationAddress || a.location_address,
      latitude: a.latitude,
      longitude: a.longitude,
      estimated_cost: Number(a.estimatedCost ?? a.estimated_cost ?? 0),
      currency: a.currency || trip.currency,
      booking_required: Boolean(a.bookingRequired ?? a.booking_required),
      booking_status: a.bookingStatus || a.booking_status || 'not_booked',
      notes: a.notes,
      locked: Boolean(a.locked),
      order_index: idx,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }));

    return {
      dayNumber: day.day_number,
      previousActivities: currentActivities,
      proposedActivities,
      keptCount: data.diff?.kept?.length ?? proposedActivities.filter((a) => a.locked).length,
      removedCount: data.diff?.removed?.length ?? Math.max(0, currentActivities.length - lockedActivityIds.length),
      addedCount: data.diff?.added?.length ?? proposedActivities.filter((a) => !a.locked).length,
      theme: data.proposedDay?.theme || data.day?.theme,
      summary: data.proposedDay?.summary || data.day?.summary,
      validation: data.validation
        ? {
            isValid: Boolean(data.validation.isValid),
            errorCount: Number(data.validation.errorCount || 0),
            warningCount: Number(data.validation.warningCount || 0),
          }
        : undefined,
    };
  },

  /**
   * List saved itinerary snapshots for a trip / day.
   */
  async listItineraryVersions(tripId: string, dayNumber?: number): Promise<ItineraryVersionRecord[]> {
    const query = dayNumber ? `?dayNumber=${encodeURIComponent(String(dayNumber))}` : '';
    const res = await authenticatedFetch(`/api/trips/${encodeURIComponent(tripId)}/versions${query}`, {
      method: 'GET',
    });
    if (!res.ok) {
      return [];
    }
    const data = await res.json();
    return Array.isArray(data.versions) ? data.versions : [];
  },

  /**
   * Save a snapshot of a trip day before applying a rewrite.
   */
  async saveItineraryVersion(options: {
    tripId: string;
    tripDayId?: string;
    dayNumber: number;
    reason: string;
    activities: Activity[];
    theme?: string;
    summary?: string;
    date?: string;
  }): Promise<ItineraryVersionRecord | null> {
    const res = await authenticatedFetch(`/api/trips/${encodeURIComponent(options.tripId)}/versions`, {
      method: 'POST',
      body: JSON.stringify({
        tripDayId: options.tripDayId,
        dayNumber: options.dayNumber,
        reason: options.reason,
        snapshot: {
          theme: options.theme,
          summary: options.summary,
          date: options.date,
          activities: options.activities,
        },
      }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.version || null;
  },

  /**
   * Restore a previous snapshot (saves current state as backup before restoring).
   */
  async restoreItineraryVersion(options: {
    tripId: string;
    versionId: string;
    currentSnapshot?: {
      theme?: string;
      summary?: string;
      date?: string;
      activities: Activity[];
    };
  }): Promise<{ restoredVersion: ItineraryVersionRecord; backupVersion?: ItineraryVersionRecord | null }> {
    const res = await authenticatedFetch(
      `/api/trips/${encodeURIComponent(options.tripId)}/versions/${encodeURIComponent(options.versionId)}/restore`,
      {
        method: 'POST',
        body: JSON.stringify({ currentSnapshot: options.currentSnapshot }),
      }
    );
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.message || err.error || 'Could not restore snapshot.');
    }
    return await res.json();
  },

  /**
   * Run agentic validation checks on trip (budget, distances, opening hours)
   */
  async validateTrip(tripId: string, trip: Trip, activities: Activity[]): Promise<ValidationResult> {
    const res = await authenticatedFetch(`/api/trips/${encodeURIComponent(tripId)}/validate`, {
      method: 'POST',
      body: JSON.stringify({ trip, activities }),
    });

    if (res.ok) {
      const data = await res.json();
      if (typeof data.score === 'number' && Array.isArray(data.checks)) {
        return data as ValidationResult;
      }
      const report = data.validation;
      if (report) {
        const penalty = (report.errorCount || 0) * 15 + (report.warningCount || 0) * 5;
        const computedScore = Math.max(40, Math.min(100, 100 - penalty));
        return {
          valid: Boolean(report.isValid ?? true),
          score: computedScore,
          checks: Array.isArray(report.issues)
            ? report.issues.map((issue: any) => ({
                type:
                  issue.category === 'budget_overrun'
                    ? 'budget'
                    : issue.category === 'travel_time'
                    ? 'distance'
                    : issue.category === 'time_overlap'
                    ? 'schedule'
                    : 'hours',
                status: issue.severity === 'error' ? 'fail' : issue.severity === 'warning' ? 'warning' : 'pass',
                message: issue.message,
              }))
            : [],
        };
      }
    }

    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || err.error || 'Could not validate trip itinerary.');
  }
};

export function isValidUUID(str?: string): boolean {
  if (!str) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str);
}

export function generateSafeUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function mapBackendItineraryToFrontend(data: any): PlanGenerationResponse {
  const itin = data.itinerary;
  const rawTripId = itin.tripId || itin.id;
  const tripId = isValidUUID(rawTripId) ? rawTripId : generateSafeUUID();
  const days: TripDay[] = [];
  const activitiesByDay: Record<string, Activity[]> = {};

  (itin.days || []).forEach((d: any, idx: number) => {
    const dayId = isValidUUID(d.id) ? d.id : generateSafeUUID();
    days.push({
      id: dayId,
      trip_id: tripId,
      day_number: d.dayNumber || idx + 1,
      date: d.date,
      theme: d.theme,
      summary: d.summary,
      weather_summary: d.weatherSummary
        ? {
            temp_c: d.weatherSummary.temperatureMaxC || 20,
            condition: d.weatherSummary.condition || 'Sunny',
            icon: d.weatherSummary.icon || 'sunny',
            precipitation_prob: d.weatherSummary.precipitationProbability,
          }
        : undefined,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    activitiesByDay[dayId] = (d.activities || []).map((a: any, actIdx: number) => ({
      id: isValidUUID(a.id) ? a.id : generateSafeUUID(),
      trip_id: tripId,
      trip_day_id: dayId,
      title: a.title,
      description: a.description,
      category: a.category || 'sightseeing',
      start_time: a.startTime || '09:00',
      end_time: a.endTime || '11:00',
      duration_minutes: a.durationMinutes || 120,
      location_name: a.locationName,
      location_address: a.locationAddress,
      latitude: a.latitude,
      longitude: a.longitude,
      estimated_cost: a.estimatedCost || 0,
      currency: a.currency || itin.currency || 'USD',
      speciality: a.speciality,
      dietary_tag: a.dietaryTag,
      selected: true,
      booking_required: Boolean(a.bookingRequired),
      booking_status: a.bookingStatus || 'not_booked',
      notes: a.notes,
      order_index: actIdx,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }));
  });

  const trip: Trip = {
    id: tripId,
    user_id: '00000000-0000-0000-0000-000000000001',
    title: itin.title,
    description: itin.description,
    origin: itin.origin,
    destination: itin.destination,
    start_date: itin.startDate,
    end_date: itin.endDate,
    duration_days: itin.durationDays || days.length,
    traveler_count: itin.travelerCount || 1,
    travel_style: itin.travelStyle || 'balanced',
    interests: itin.interests || [],
    total_budget: itin.totalBudget || 0,
    currency: itin.currency || 'USD',
    status: 'planning',
    cover_image_url:
      itin.coverImageUrl ||
      'https://images.unsplash.com/photo-1503899036084-c55cdd92da26?auto=format&fit=crop&w=1200&q=80',
    destination_lat: itin.destinationCoordinates?.lat || 35.6762,
    destination_lng: itin.destinationCoordinates?.lng || 139.6503,
    flight_ticket_estimate: itin.flightEstimate ? {
      cost: itin.flightEstimate.estimatedCost,
      currency: itin.flightEstimate.currency || itin.currency,
      airlines: itin.flightEstimate.airlines,
      description: itin.flightEstimate.description
    } : getAccurateFlightEstimate(itin.origin, itin.destination, itin.currency),
    curated_venues_by_topic: itin.curatedVenuesByTopic,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  return {
    run_id: data.runId || `run-${Date.now()}`,
    trip,
    days,
    activities: activitiesByDay,
  };
}

/**
 * Built-in agent orchestrator simulator that mirrors Person 2's agent tools
 */
async function simulateAgenticTripPlanning(
  input: PlanGenerationRequest,
  onProgress?: (step: string, percent: number, logMsg: string) => void
): Promise<PlanGenerationResponse> {
  const steps = [
    { name: 'interpret_request', pct: 15, msg: `Interpreting trip preferences for ${input.destination}...` },
    { name: 'search_places', pct: 35, msg: `Calling tool 'search_places' across ${input.interests.join(', ') || 'top highlights'}...` },
    { name: 'get_weather_forecast', pct: 55, msg: `Calling tool 'get_weather_forecast' for ${input.start_date} to ${input.end_date}...` },
    { name: 'calculate_route', pct: 75, msg: `Calling tool 'calculate_route' for geospatial clustering & walking optimizations...` },
    { name: 'validate_itinerary', pct: 90, msg: `Calling tool 'validate_itinerary' against budget limit ${input.total_budget} ${input.currency}...` },
    { name: 'save_trip', pct: 100, msg: `Finalizing structured itinerary and saving to database...` },
  ];

  for (const s of steps) {
    if (onProgress) onProgress(s.name, s.pct, s.msg);
    await new Promise((r) => setTimeout(r, 400));
  }

  const startDate = new Date(input.start_date || '2026-11-01');
  const endDate = new Date(input.end_date || input.start_date || '2026-11-01');
  const diffDays = Math.round((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24)) + 1;
  const numDays = Math.max(1, diffDays);

  const tripId = `trip-${Date.now()}`;
  const days: TripDay[] = [];
  const activitiesByDay: Record<string, Activity[]> = {};

  const destLower = input.destination.toLowerCase();
  let lat = 12.9716;
  let lng = 77.5946;
  let coverImg = 'https://images.unsplash.com/photo-1488646953014-85cb44e25828?auto=format&fit=crop&w=1200&q=80';

  if (destLower.includes('bangalore') || destLower.includes('bengaluru')) {
    lat = 12.9716;
    lng = 77.5946;
    coverImg = 'https://images.unsplash.com/photo-1596176530529-78163a4f7af2?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('goa')) {
    lat = 15.2993;
    lng = 74.1240;
    coverImg = 'https://images.unsplash.com/photo-1512343879784-a960bf40e7f2?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('rajasthan') || destLower.includes('jaipur')) {
    lat = 26.9124;
    lng = 75.7873;
    coverImg = 'https://images.unsplash.com/photo-1599661046289-e31897846e41?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('manali') || destLower.includes('himachal')) {
    lat = 32.2432;
    lng = 77.1892;
    coverImg = 'https://images.unsplash.com/photo-1626621341517-bbf3d9990a23?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('kerala') || destLower.includes('kochi')) {
    lat = 9.9312;
    lng = 76.2673;
    coverImg = 'https://images.unsplash.com/photo-1602216056096-3b40cc0c9944?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('mumbai')) {
    lat = 19.0760;
    lng = 72.8777;
    coverImg = 'https://images.unsplash.com/photo-1570168007204-dfb528c6958f?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('saudi') || destLower.includes('riyadh')) {
    lat = 24.7136;
    lng = 46.6753;
    coverImg = 'https://images.unsplash.com/photo-1586724237569-f3d0c1dee8c6?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('jeddah')) {
    lat = 21.5433;
    lng = 39.1728;
    coverImg = 'https://images.unsplash.com/photo-1578895101407-160a2b535ffb?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('delhi')) {
    lat = 28.6139;
    lng = 77.2090;
    coverImg = 'https://images.unsplash.com/photo-1587474260584-136574528ed5?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('dubai')) {
    lat = 25.2048;
    lng = 55.2708;
    coverImg = 'https://images.unsplash.com/photo-1512453979798-5ea266f8880c?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('paris')) {
    lat = 48.8566;
    lng = 2.3522;
    coverImg = 'https://images.unsplash.com/photo-1502602898657-3e91760cbb34?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('tokyo') || destLower.includes('japan')) {
    lat = 35.6762;
    lng = 139.6503;
    coverImg = 'https://images.unsplash.com/photo-1503899036084-c55cdd92da26?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('rome') || destLower.includes('italy')) {
    lat = 41.9028;
    lng = 12.4964;
    coverImg = 'https://images.unsplash.com/photo-1552832230-c0197dd311b5?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('new york') || destLower.includes('nyc')) {
    lat = 40.7128;
    lng = -74.006;
    coverImg = 'https://images.unsplash.com/photo-1496442226666-8d4d0e62e6e9?auto=format&fit=crop&w=1200&q=80';
  } else if (destLower.includes('london')) {
    lat = 51.5074;
    lng = -0.1278;
    coverImg = 'https://images.unsplash.com/photo-1513635269975-59663e0ac1ad?auto=format&fit=crop&w=1200&q=80';
  }

  for (let i = 1; i <= numDays; i++) {
    const dayDate = new Date(startDate);
    dayDate.setDate(dayDate.getDate() + (i - 1));
    const dayId = `day-${tripId}-${i}`;

    const dayTheme = i === 1 ? `Historic Discovery & City Highlights` :
                     i === 2 ? `Artistic Immersion & Culinary Delights` :
                     i === 3 ? `Scenic Panoramas & Local Secret Spots` :
                     `Leisurely Exploration & Cultural Gems`;

    days.push({
      id: dayId,
      trip_id: tripId,
      day_number: i,
      date: dayDate.toISOString().split('T')[0],
      theme: dayTheme,
      summary: `Day ${i} curated itinerary focusing on top rated points of interest, authentic dining, and optimal walking routes.`,
      weather_summary: {
        temp_c: 18 + (i % 3),
        condition: i % 2 === 0 ? 'Sunny' : 'Partly Cloudy',
        icon: i % 2 === 0 ? 'sunny' : 'partly-cloudy',
        precipitation_prob: 10,
      },
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });

    // Destination-Specific High-Fidelity Places
    const isBlr = destLower.includes('bangalore') || destLower.includes('bengaluru');
    const isSaudi = destLower.includes('saudi') || destLower.includes('riyadh');
    const dietary = (input.dietary_preference || 'veg').toLowerCase();

    activitiesByDay[dayId] = [
      // 1. Morning Landmark / Royal Heritage
      {
        id: `act-${dayId}-1`,
        trip_id: tripId,
        trip_day_id: dayId,
        title: isBlr
          ? 'Bangalore Palace & Tudor Heritage Grounds'
          : isSaudi
          ? 'Kingdom Centre Sky Bridge Observation'
          : `Morning Landmark Discovery: ${input.destination} Historic Center`,
        description: isBlr
          ? 'Explore Tudor-style royal palace architecture, vintage woodcarvings, and sprawling heritage grounds.'
          : isSaudi
          ? 'Ascend 300 meters above Riyadh for sweeping 360-degree vistas across the modern capital.'
          : `Explore iconic architecture, historical landmarks, and scenic viewpoints in ${input.destination}.`,
        category: isSaudi ? 'sightseeing' : 'cultural',
        start_time: '09:00',
        end_time: '11:00',
        duration_minutes: 120,
        location_name: isBlr ? 'Bangalore Palace' : isSaudi ? 'Kingdom Centre Tower' : `${input.destination} Grand Plaza`,
        location_address: isBlr ? 'Vasanth Nagar, Bengaluru' : isSaudi ? 'Al Olaya, Riyadh, Saudi Arabia' : `Central District, ${input.destination}`,
        latitude: lat + 0.005,
        longitude: lng + 0.004,
        estimated_cost: isBlr ? 250 : isSaudi ? 69 : (input.currency === 'INR' ? 250 : 25),
        currency: input.currency,
        speciality: isBlr ? 'Tudor Architecture & Royal Durbar Woodcarvings' : isSaudi ? '300m Curved Glass Skybridge' : 'Heritage Architecture & Exhibits',
        booking_required: false,
        booking_status: 'not_booked',
        notes: 'Wear comfortable shoes for walking.',
        order_index: 0,
        selected: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      // 2. Midday Dining Spot with Veg / Non-Veg Speciality
      {
        id: `act-${dayId}-2`,
        trip_id: tripId,
        trip_day_id: dayId,
        title: isBlr
          ? dietary === 'veg'
            ? 'Vidyarthi Bhavan - Famous Ghee Masala Dosa'
            : 'Meghana Foods - Andhra Boneless Chicken Dum Biryani'
          : isSaudi
          ? 'Najd Village Restaurant - Traditional Heritage Dining'
          : `Artisanal Regional Dining & Local Specialities`,
        description: isBlr
          ? dietary === 'veg'
            ? 'Iconic 1943 heritage eatery famous for thick crispy butter masala dosas and authentic filter kaapi.'
            : 'Legendary restaurant renowned for spicy Andhra-style chicken dum biryani, chilly chicken, and lemon rice.'
          : isSaudi
          ? 'Authentic Najdi heritage dining courtyard serving slow-cooked kabsa, lamb hashi, and saffron tea.'
          : `Taste celebrated local dishes and specialties at a verified neighborhood eatery in ${input.destination}.`,
        category: 'dining',
        start_time: '11:30',
        end_time: '13:00',
        duration_minutes: 90,
        location_name: isBlr
          ? dietary === 'veg' ? 'Vidyarthi Bhavan' : 'Meghana Foods'
          : isSaudi ? 'Najd Village Restaurant' : `${input.destination} Gourmet Quarter`,
        location_address: isBlr
          ? dietary === 'veg' ? 'Gandhi Bazaar, Basavanagudi, Bengaluru' : 'Koramangala 5th Block, Bengaluru'
          : isSaudi ? 'Al Olaya, Riyadh, Saudi Arabia' : `Culinary Quarter, ${input.destination}`,
        latitude: lat + 0.008,
        longitude: lng + 0.006,
        estimated_cost: isBlr ? (dietary === 'veg' ? 160 : 320) : isSaudi ? 65 : (input.currency === 'INR' ? 280 : 30),
        currency: input.currency,
        dietary_tag: isBlr ? (dietary === 'veg' ? 'veg' : 'non_veg') : 'both',
        speciality: isBlr
          ? dietary === 'veg' ? 'Crispy Ghee Butter Dosa & Filter Kaapi' : 'Spicy Andhra Dum Biryani'
          : isSaudi ? 'Lamb Hashi Kabsa & Cardamom Tea' : 'Authentic Regional Delicacies',
        booking_required: false,
        booking_status: 'not_booked',
        notes: isBlr ? (dietary === 'veg' ? 'Pure vegetarian heritage' : 'Signature spicy chicken') : 'Authentic Arabic hospitality',
        order_index: 1,
        selected: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      // 3. Afternoon Cultural & Nature Exploration
      {
        id: `act-${dayId}-3`,
        trip_id: tripId,
        trip_day_id: dayId,
        title: isBlr
          ? 'Lalbagh Botanical Garden & Victorian Glass House'
          : isSaudi
          ? 'Historic Diriyah (At-Turaif UNESCO World Heritage Site)'
          : `Iconic Museum & Cultural Exhibition`,
        description: isBlr
          ? 'Walk through 240 acres of rare tropical trees, serene lotus ponds, and the famed glass conservatory.'
          : isSaudi
          ? 'Walk the restored Najdi mud-brick alleys, palaces, and atmospheric desert courtyards of early Arabia.'
          : `Immerse in world-class art collections, historic artifacts, and contemporary exhibitions in ${input.destination}.`,
        category: isBlr ? 'outdoor' : 'cultural',
        start_time: '13:30',
        end_time: '15:30',
        duration_minutes: 120,
        location_name: isBlr ? 'Lalbagh Botanical Garden' : isSaudi ? 'At-Turaif District, Diriyah' : `${input.destination} Museum of Art`,
        location_address: isBlr ? 'Mavalli, Bengaluru' : isSaudi ? 'Diriyah, Riyadh, Saudi Arabia' : `Museum Promenade, ${input.destination}`,
        latitude: lat - 0.003,
        longitude: lng + 0.002,
        estimated_cost: isBlr ? 30 : isSaudi ? 50 : (input.currency === 'INR' ? 100 : 15),
        currency: input.currency,
        speciality: isBlr ? '1889 Crystal Glass House & Century-Old Trees' : isSaudi ? 'Najdi Mud-Brick Citadel & UNESCO Alleys' : 'Art Collections',
        booking_required: false,
        booking_status: 'not_booked',
        notes: isBlr ? 'Lalbagh lake walk recommended' : 'Audio guides available on site',
        order_index: 2,
        selected: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      // 4. Late Afternoon Popular Local Hangout Spot
      {
        id: `act-${dayId}-4`,
        trip_id: tripId,
        trip_day_id: dayId,
        title: isBlr
          ? 'Church Street & Blossoms Book House Cultural Hangout'
          : isSaudi
          ? 'Boulevard Riyadh City Dancing Fountain Promenade'
          : `${input.destination} Popular Gathering Plaza & Cafes`,
        description: isBlr
          ? 'Explore Bangalore premier walking street: browse vintage books across 3 floors at Blossoms, enjoy specialty cafes, and soak in the vibrant youth culture.'
          : isSaudi
          ? 'Modern open-air entertainment boulevard with dancing fountain shows, open-air cafes, boutique shops, and lighted walkways.'
          : `Stroll through the city most popular meeting hub with boutique cafes and artisanal shops.`,
        category: 'relaxation',
        start_time: '16:00',
        end_time: '17:30',
        duration_minutes: 90,
        location_name: isBlr ? 'Church Street & Blossoms' : isSaudi ? 'Boulevard Riyadh City' : `${input.destination} Central Strip`,
        location_address: isBlr ? 'Church Street, Shanthala Nagar, Bengaluru' : isSaudi ? 'Hittin, Riyadh, Saudi Arabia' : `Promenade, ${input.destination}`,
        latitude: lat + 0.003,
        longitude: lng - 0.003,
        estimated_cost: 0,
        currency: input.currency,
        speciality: isBlr ? 'Vintage Books & Bangalore Indie Coffee Culture' : isSaudi ? 'Illuminated Dancing Fountains & The Groves Cafes' : 'Local Artisan Coffee',
        booking_required: false,
        booking_status: 'not_booked',
        notes: 'Popular evening hangout spot with vibrant street culture.',
        order_index: 3,
        selected: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      // 5. Evening Culinary & Night Atmosphere
      {
        id: `act-${dayId}-5`,
        trip_id: tripId,
        trip_day_id: dayId,
        title: isBlr
          ? dietary === 'veg'
            ? 'VV Puram Food Street (Thindi Beedi) Night Crawl'
            : 'Shivaji Military Hotel - Woodfire Mutton Donne Biryani'
          : isSaudi
          ? 'Souq Al Zal Evening Traditional Antiques & Perfume Bazaar'
          : `${input.destination} Evening Food Feast & Night Atmosphere`,
        description: isBlr
          ? dietary === 'veg'
            ? 'Sample piping hot butter masala dosas, jalebis, paddus, Congress buns, and filter coffee at Bangalore legendary food street.'
            : 'Savor tender mutton donne biryani cooked over woodfire charcoal with authentic Karnataka spices since 1924.'
          : isSaudi
          ? 'Riyadh oldest marketplace filled with fragrant oud perfumes, traditional dagger antiques, camel leather, and Arabic dates.'
          : `Wind down your day with local culinary specialties and vibrant evening atmosphere.`,
        category: isSaudi ? 'shopping' : 'dining',
        start_time: '18:00',
        end_time: '20:30',
        duration_minutes: 150,
        location_name: isBlr
          ? dietary === 'veg' ? 'VV Puram Food Street' : 'Shivaji Military Hotel'
          : isSaudi ? 'Souq Al Zal' : `${input.destination} Promenade`,
        location_address: isBlr
          ? dietary === 'veg' ? 'Sajjan Rao Circle, Bengaluru' : '8th Block, Jayanagar, Bengaluru'
          : isSaudi ? 'Al Dirah, Riyadh, Saudi Arabia' : `Waterfront Boulevard, ${input.destination}`,
        latitude: lat + 0.002,
        longitude: lng - 0.005,
        estimated_cost: isBlr ? (dietary === 'veg' ? 200 : 350) : isSaudi ? 50 : (input.currency === 'INR' ? 350 : 35),
        currency: input.currency,
        dietary_tag: isBlr ? (dietary === 'veg' ? 'veg' : 'non_veg') : 'both',
        speciality: isBlr
          ? dietary === 'veg' ? 'Hot Paddus, Congress Buns & Davangere Benne Dosa' : 'Charcoal Mutton Donne Biryani'
          : isSaudi ? 'Authentic Oud Incense & Saudi Antiques' : 'Local Night Delicacies',
        booking_required: false,
        booking_status: 'not_booked',
        notes: isBlr ? (dietary === 'veg' ? 'Pure vegetarian street food crawl' : 'Historic woodfire biryani') : 'Traditional evening market',
        order_index: 4,
        selected: true,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];
  }

  // Realistic Flight Ticket Charges Calculation
  const accurateFlightEstimate = getAccurateFlightEstimate(
    input.origin,
    input.destination,
    input.currency
  );

  const generatedTrip: Trip = {
    id: tripId,
    user_id: input.user_id || '00000000-0000-0000-0000-000000000001',
    title: `${input.destination} Exploration & Specialities`,
    description: `A customized ${numDays}-day itinerary planned for ${input.traveler_count} traveler(s), featuring iconic highlights, authentic local specialities, and vetted hangout spots.`,
    origin: input.origin,
    destination: input.destination,
    start_date: input.start_date,
    end_date: input.end_date,
    duration_days: numDays,
    traveler_count: input.traveler_count,
    travel_companion: input.travel_companion,
    travel_style: input.travel_style,
    interests: input.interests,
    total_budget: input.total_budget,
    currency: input.currency,
    status: 'planning',
    cover_image_url: coverImg,
    destination_lat: lat,
    destination_lng: lng,
    transport_preference: input.transport_preference || 'Traveling',
    accommodation_preference: input.accommodation_preference || 'None (Single Day Outing)',
    dietary_preference: input.dietary_preference || 'veg',
    flight_ticket_estimate: {
      cost: accurateFlightEstimate.cost,
      currency: accurateFlightEstimate.currency,
      airlines: accurateFlightEstimate.airlines,
      description: accurateFlightEstimate.description,
    },
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  return {
    run_id: `run-${Date.now()}`,
    trip: generatedTrip,
    days,
    activities: activitiesByDay,
  };
}

function simulateNaturalLanguageModification(req: ModifyItineraryRequest): ModifyItineraryResponse {
  const p = req.user_prompt.toLowerCase().trim().replace(/[!?.,]+$/, '');

  // Instant simple courtesies (hello, hi, how are you, can you hear me)
  if (/^(?:hi|hello|hey|hey\s+there|hiya|howdy|hola|namaste|good\s+(?:morning|afternoon|evening|day))(?:\s+(?:pilot|there|trippilot|ai|friend|buddy|traveler))?$/i.test(p) ||
      /^(?:pilot|trippilot)$/i.test(p)) {
    return {
      message: "Hello! I am Pilot, your AI travel assistant. Where would you like to travel next? Tell me a destination like Goa, Coorg, or Paris, or ask me for travel ideas!",
      action: 'chat'
    };
  }

  if (/^(?:how\s+are\s+you|how's\s+it\s+going|how\s+are\s+things|how\s+r\s+u|how\s+do\s+you\s+do)(?:\s+(?:doing|today|pilot|there))?$/i.test(p)) {
    return {
      message: "I am doing great and excited to help you plan your travels! Where are you thinking of going?",
      action: 'chat'
    };
  }

  if (/^(?:can\s+you\s+hear\s+me|are\s+you\s+there|can\s+u\s+hear\s+me|am\s+i\s+audible|hello\s+are\s+you\s+there|test|testing|mic\s+test)$/i.test(p)) {
    return {
      message: "Yes, I can hear you loud and clear! How can I help you with your travel plans today?",
      action: 'chat'
    };
  }

  if (/^(?:thank\s+you|thanks|thanks\s+a\s+lot|thank\s+you\s+so\s+much)(?:\s+(?:pilot|trippilot|a\s+lot|very\s+much))?$/i.test(p)) {
    return {
      message: "You're very welcome! Let me know if you would like to explore any more destinations or adjust your itinerary.",
      action: 'chat'
    };
  }

  if (/^(?:ok|okay|cool|great|nice|awesome|perfect|got\s+it|understood|sure|alright|sounds\s+good|yes|no)$/i.test(p)) {
    return {
      message: "Great! Whenever you're ready, let me know where you'd like to travel or what changes you'd like to make.",
      action: 'chat'
    };
  }

  // Agent name & identity query
  if (
    /\b(?:what(?:'s|\s+is)?\s+(?:the\s+)?(?:agent(?:'s)?|assistant(?:'s)?|bot(?:'s)?|ai(?:'s)?)\s+name)\b/i.test(p) ||
    /\b(?:name\s+of\s+(?:the\s+)?(?:agent|assistant|bot|ai))\b/i.test(p) ||
    /\b(?:what(?:'s|\s+is)?|tell\s+me)\s+(?:your|ur)\s+name\b/i.test(p) ||
    /\b(?:who\s+are\s+(?:you|u)|who\s+r\s+u)\b/i.test(p) ||
    /\b(?:what\s+are\s+you\s+called|what\s+should\s+i\s+call\s+you)\b/i.test(p) ||
    /\b(?:do\s+you\s+have\s+a\s+name|what\s+do\s+they\s+call\s+you)\b/i.test(p) ||
    /^(?:your\s+name\??|agent\s+name\??|agents?\s+name\??|name\??|who\s+are\s+you\??)$/i.test(p) ||
    /\b(?:are\s+you\s+tripolio|who\s+is\s+tripolio)\b/i.test(p)
  ) {
    return {
      message: "I am Tripolio, the AI agent! I'm here to help you plan trips, discover exciting destinations, craft day-by-day itineraries, and optimize travel budgets. Where would you like to travel next?",
    };
  }

  // Flight pricing inquiry
  if (/\b(?:flight|airfare|airline|plane\s+ticket|flying|fly\s+to|flight\s+cost|flight\s+price|ticket\s+price|flight\s+fare|flights)\b/i.test(p)) {
    const dest = (req.context?.destination as string) || (p.includes('goa') ? 'Goa' : p.includes('paris') ? 'Paris' : p.includes('tokyo') ? 'Tokyo' : p.includes('dubai') ? 'Dubai' : p.includes('coorg') ? 'Coorg' : 'Goa');
    const orig = (req.context?.origin as string) || 'Bangalore';
    const curr = (req.context?.currency as string) || 'INR';
    const flightEst = getAccurateFlightEstimate(orig, dest, curr);

    if (flightEst.cost === 0) {
      return {
        message: `Travel between ${orig} and ${dest} is a ground transit / road trip (${flightEst.airlines}). Direct flights are not needed. You can take an outstation cab, self-drive, or express bus — ${flightEst.description}. Estimated cab fare is around ₹2,500–₹3,500.`,
        action: 'chat'
      };
    }
    return {
      message: `Real round-trip flight fares between ${orig} and ${dest} are estimated at ${curr} ${flightEst.cost.toLocaleString()} per passenger on ${flightEst.airlines}. Route details: ${flightEst.description}.`,
      action: 'chat'
    };
  }

  // Place & Ticket Pricing inquiry
  if (/\b(?:place\s+price|places\s+price|entrance\s+fee|entry\s+fee|ticket\s+price|monument\s+ticket|how\s+much\s+does.*?cost|entry\s+free|free\s+entry)\b/i.test(p)) {
    if (p.includes('goa')) {
      return {
        message: `Here are verified, authentic entry fees and costs for popular attractions and dining in Goa:\n- Aguada Fort & Portuguese Lighthouse: ₹50 per person (foreigners ₹300)\n- Reis Magos Fort: ₹50 per person\n- Chapora Fort & Cabo de Rama: Free entry (₹0)\n- Basilica of Bom Jesus & Se Cathedral: Free entry (₹0)\n- Public Beaches (Baga, Anjuna, Palolem, Calangute): Free public access (₹0)\n- Fontainhas Latin Quarter: Free walking exploration (₹0)\n- Authentic Fish Thali (Vinayak / Ritz Classic): ₹250–₹380\n- Pure Veg Thali (Navtara / Bhakti): ₹180–₹260`,
        action: 'chat'
      };
    }
    if (p.includes('bangalore') || p.includes('bengaluru')) {
      return {
        message: `Here are verified real entry fees and costs for popular places in Bangalore:\n- Bangalore Palace: ₹250 per person\n- Lalbagh Botanical Garden: ₹30 per adult\n- Cubbon Park: Free entry (₹0)\n- Church Street & Blossoms Book House: Free entry (₹0)\n- Vidyarthi Bhavan Ghee Masala Dosa: ₹160\n- Meghana Foods Andhra Dum Biryani: ₹320\n- VV Puram Food Street Night Crawl: ₹150–₹250`,
        action: 'chat'
      };
    }
  }
  
  if (p.includes('sushi') || p.includes('dinner') || p.includes('food') || p.includes('restaurant') || p.includes('ramen')) {
    const newAct: Activity = {
      id: `act-ai-${Date.now()}`,
      trip_id: req.trip_id,
      trip_day_id: req.day_id || '',
      title: 'Chef Selected Evening Omakase & Ramen Experience',
      description: 'Handpicked authentic dining experience matching your request.',
      category: 'dining',
      start_time: '19:30',
      end_time: '21:30',
      duration_minutes: 120,
      location_name: 'Gourmet Culinary Sanctuary',
      location_address: 'Central Dining District',
      estimated_cost: 65,
      currency: 'USD',
      booking_required: true,
      booking_status: 'booked',
      order_index: 99,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    return {
      message: `I've updated your schedule and added an authentic dining highlight: "${newAct.title}". It fits your budget and avoids transit delays.`,
      new_activity: newAct,
    };
  }

  if (p.includes('relax') || p.includes('spa') || p.includes('coffee') || p.includes('chill')) {
    const newAct: Activity = {
      id: `act-ai-${Date.now()}`,
      trip_id: req.trip_id,
      trip_day_id: req.day_id || '',
      title: 'Serene Botanical Gardens & Artisan Tea House',
      description: 'Slow-paced afternoon in peaceful surroundings with matcha and herbal infusions.',
      category: 'relaxation',
      start_time: '15:00',
      end_time: '16:45',
      duration_minutes: 105,
      location_name: 'Tranquil Gardens Sanctuary',
      location_address: 'Green Belt District',
      estimated_cost: 20,
      currency: 'USD',
      booking_required: false,
      booking_status: 'not_booked',
      order_index: 99,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    return {
      message: `Adjusted pacing for a more relaxing atmosphere! Added "${newAct.title}" to reduce schedule fatigue.`,
      new_activity: newAct,
    };
  }

  return {
    message: `I've reviewed your request "${req.user_prompt}". The itinerary has been optimized with validated travel times and aligned with your trip budget.`,
  };
}

function simulateRegenerateDayActivities(tripId: string, dayId: string): Activity[] {
  return [
    {
      id: `act-regen-${Date.now()}-1`,
      trip_id: tripId,
      trip_day_id: dayId,
      title: 'Morning Architectural Walking Tour',
      description: 'Guided discovery of heritage stone facades and historic urban design.',
      category: 'cultural',
      start_time: '09:00',
      end_time: '11:00',
      duration_minutes: 120,
      location_name: 'Old Town Gateway',
      location_address: 'Heritage Way 101',
      latitude: 35.6895,
      longitude: 139.6917,
      estimated_cost: 25,
      currency: 'USD',
      booking_required: false,
      booking_status: 'not_booked',
      order_index: 0,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      id: `act-regen-${Date.now()}-2`,
      trip_id: tripId,
      trip_day_id: dayId,
      title: 'Craft Coffee & Local Bakery',
      description: 'Taste single-origin pourover and freshly baked seasonal pastries.',
      category: 'dining',
      start_time: '11:30',
      end_time: '12:30',
      duration_minutes: 60,
      location_name: 'Artisan Roastery',
      location_address: 'Baker Street 12',
      latitude: 35.6922,
      longitude: 139.6954,
      estimated_cost: 15,
      currency: 'USD',
      booking_required: false,
      booking_status: 'not_booked',
      order_index: 1,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      id: `act-regen-${Date.now()}-3`,
      trip_id: tripId,
      trip_day_id: dayId,
      title: 'Contemporary Art Space & Rooftop Views',
      description: 'Modern art installations with panoramic skyline terrace.',
      category: 'sightseeing',
      start_time: '14:00',
      end_time: '16:30',
      duration_minutes: 150,
      location_name: 'Skyline Art Pavilion',
      location_address: 'Tower Boulevard 50',
      latitude: 35.6981,
      longitude: 139.7022,
      estimated_cost: 30,
      currency: 'USD',
      booking_required: true,
      booking_status: 'booked',
      order_index: 2,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    {
      id: `act-regen-${Date.now()}-4`,
      trip_id: tripId,
      trip_day_id: dayId,
      title: 'Atmospheric Night Market & Street Bites',
      description: 'Explore evening stalls with sizzling street food and lively neighborhood buzz.',
      category: 'dining',
      start_time: '18:00',
      end_time: '20:00',
      duration_minutes: 120,
      location_name: 'Lantern Night Bazaar',
      location_address: 'Market Square',
      latitude: 35.7011,
      longitude: 139.7055,
      estimated_cost: 40,
      currency: 'USD',
      booking_required: false,
      booking_status: 'not_booked',
      order_index: 3,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }
  ];
}

function simulateTripValidation(trip: Trip, activities: Activity[]): ValidationResult {
  const totalActCost = activities.reduce((acc, a) => acc + (Number(a.estimated_cost) || 0), 0);
  const budgetRatio = trip.total_budget > 0 ? (totalActCost / trip.total_budget) : 0;

  const checks: ValidationResult['checks'] = [
    {
      type: 'budget',
      status: budgetRatio <= 0.85 ? 'pass' : 'warning',
      message: budgetRatio <= 0.85
        ? `Activities total ${totalActCost} ${trip.currency}, well within total budget of ${trip.total_budget} ${trip.currency}.`
        : `Activities total ${totalActCost} ${trip.currency}, using ${Math.round(budgetRatio * 100)}% of total budget.`,
    },
    {
      type: 'distance',
      status: 'pass',
      message: 'All daily activities are clustered within a 4.5km radius. Transit times are under 25 minutes.',
    },
    {
      type: 'hours',
      status: 'pass',
      message: 'Opening hours verified against official listings. No scheduling conflicts detected.',
    },
    {
      type: 'schedule',
      status: 'pass',
      message: 'Pacing is balanced with generous buffer windows between activities.',
    }
  ];

  return {
    valid: true,
    score: 96,
    checks,
  };
}
