import { Response } from 'express';
import { AuthenticatedRequest } from '../middleware/auth.js';
import { AgentOrchestrator } from '../agent/orchestrator.js';
import { AgentRunService } from '../services/agentRun.service.js';
import { TripService } from '../services/trip.service.js';
import { getAdminSupabase } from '../db/supabase.js';
import { PlanTripRequest } from '../types/trip.types.js';
import { processAgentChat, generateChatReply, isSimpleCourtesy } from '../agent/llm.client.js';
import { detectCurrencyForDestination, getDefaultBudgetForCurrency } from '../integrations/currency.adapter.js';
import { ConversationMemoryService } from '../services/conversationMemory.service.js';
import { ItineraryVersionService } from '../services/itineraryVersion.service.js';
import { PlacesAdapter } from '../integrations/places.adapter.js';

const UUID_CHECK_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function tripExistsInDbForAnotherUser(tripId: string, userId: string): Promise<boolean> {
  if (!UUID_CHECK_RE.test(tripId) || process.env.NODE_ENV === 'test') return false;
  try {
    const admin = getAdminSupabase();
    const { data } = await (admin.from('trips') as any)
      .select('id, user_id')
      .eq('id', tripId)
      .maybeSingle();
    if (data && data.user_id !== userId) {
      return true;
    }
  } catch {
    // Ignore DB check errors
  }
  return false;
}

// Per-user planning quota window for chat-triggered trip generation (30 runs / 15 min)
const CHAT_PLAN_WINDOW_MS = 15 * 60 * 1000;
const CHAT_PLAN_MAX = 30;
const chatPlanTimestamps = new Map<string, number[]>();

function isChatPlanQuotaExceeded(userId: string): boolean {
  const now = Date.now();
  const recent = (chatPlanTimestamps.get(userId) || []).filter(ts => now - ts < CHAT_PLAN_WINDOW_MS);
  if (recent.length >= CHAT_PLAN_MAX) {
    chatPlanTimestamps.set(userId, recent);
    return true;
  }
  recent.push(now);
  chatPlanTimestamps.set(userId, recent);
  return false;
}

export class AgentController {
  /** POST /api/agent/chat — conversational endpoint usable with local or saved trips. */
  static async chat(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const { message, context, conversationId, recentMessages } = req.body as {
        message: string;
        context?: Record<string, unknown>;
        conversationId?: string;
        recentMessages?: Array<{ role: 'user' | 'assistant'; content: string }>;
      };
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }

      if (!message || typeof message !== 'string') {
        res.status(400).json({ error: 'Bad Request', message: 'Message string is required.' });
        return;
      }

      // Fast-path simple courtesies (hello, hi, hey, how are you, etc.) with < 5ms instant response
      const courtesyCheck = isSimpleCourtesy(message);
      if (courtesyCheck.isCourtesy && courtesyCheck.reply) {
        const reply = courtesyCheck.reply;
        const session = await ConversationMemoryService.getOrCreateSession(conversationId, userId, recentMessages);

        ConversationMemoryService.recordMessage(session.conversationId, { role: 'user', content: message }, userId).catch(() => {});
        ConversationMemoryService.recordMessage(session.conversationId, { role: 'assistant', content: reply, action: 'chat' }, userId).catch(() => {});

        res.status(200).json({
          status: 'success',
          conversationId: session.conversationId,
          action: 'chat',
          message: reply
        });
        return;
      }

      // 1. Retrieve or initialize lightweight in-memory conversation session (no DB fetch during active chat!)
      const session = await ConversationMemoryService.getOrCreateSession(conversationId, userId, recentMessages);

      // 2. Resolve contextual references and build memory context payload
      const { resolvedPrompt, context: memoryContext, recentHistory } = ConversationMemoryService.buildContextPayload(session, message);
      const mergedContext: Record<string, unknown> = { ...memoryContext, ...(context || {}), recentHistory };

      // 3. Record user message into persistent in-memory session
      await ConversationMemoryService.recordMessage(session.conversationId, {
        role: 'user',
        content: message
      }, userId);

      // 4. Process chat via LLM client with resolved prompt, memory context, and in-memory history
      const chatResult = await processAgentChat(resolvedPrompt, mergedContext, recentHistory);

      // If user requested to plan a new trip or outing
      if (chatResult.action === 'plan_new_trip' && chatResult.tripParams?.destination) {
        if (process.env.NODE_ENV !== 'test' && isChatPlanQuotaExceeded(userId)) {
          res.status(429).json({
            error: 'Too Many Requests',
            message: 'You have initiated too many trip planning requests. Please wait a few minutes before trying again.'
          });
          return;
        }
        const dest = chatResult.tripParams.destination.trim();
        const durationDays = Math.max(1, Math.min(30, Number(chatResult.tripParams.durationDays) || 1));
        const origin = chatResult.tripParams.origin || (mergedContext?.origin as string) || dest;

        const now = new Date();
        const startDateObj = new Date(now.getTime() + 24 * 60 * 60 * 1000);
        const endDateObj = new Date(startDateObj.getTime() + (durationDays - 1) * 24 * 60 * 60 * 1000);
        const formatDate = (d: Date) => d.toISOString().split('T')[0];

        const detectedDestCurrency = detectCurrencyForDestination(dest);
        const currency = (mergedContext?.currency as string) || chatResult.tripParams.currency || detectedDestCurrency || 'INR';
        const isBudget = chatResult.tripParams.travelStyle === 'budget' || /budget|cheap/i.test(message);
        const baseDefault = getDefaultBudgetForCurrency(currency, durationDays);
        const defaultBudget = chatResult.tripParams.budget || (isBudget ? Math.round(baseDefault * 0.65) : baseDefault);

        const planReq: PlanTripRequest = {
          userId,
          destination: dest,
          origin,
          startDate: chatResult.tripParams.startDate || formatDate(startDateObj),
          endDate: chatResult.tripParams.endDate || formatDate(endDateObj),
          travelerCount: chatResult.tripParams.travelerCount || 2,
          travelCompanion: chatResult.tripParams.travelCompanion || 'friends',
          travelStyle: (chatResult.tripParams.travelStyle as any) || 'balanced',
          interests: chatResult.tripParams.interests || ['sightseeing', 'culinary', 'culture'],
          budget: chatResult.tripParams.budget || defaultBudget,
          currency,
          dietaryPreference: chatResult.tripParams.dietaryPreference || 'any'
        };

        const planned = await AgentOrchestrator.planTrip(planReq);

        const baseMsg = chatResult.reply || `I have designed and booked your ${durationDays}-day trip to ${dest}! Your itinerary is ready on screen.`;
        let messageWithBye = baseMsg;
        if (!/all the best for the trip/i.test(messageWithBye)) {
          messageWithBye = `${messageWithBye}\n\nAll the best for the trip!`;
        }
        if (!/goodbye|bye|safe journey|safe travels|safe trip/i.test(messageWithBye)) {
          messageWithBye = `${messageWithBye} Have a wonderful and safe journey, goodbye for now, and let me know if you need any adjustments! 👋✈️`;
        }

        // 5. Update structured trip memory with new planned trip details
        await ConversationMemoryService.updateTripMemory(session.conversationId, {
          destination: dest,
          origin,
          startDate: planReq.startDate,
          endDate: planReq.endDate,
          durationDays,
          travelerCount: planReq.travelerCount,
          travelStyle: planReq.travelStyle,
          budget: planReq.budget,
          currency: planReq.currency,
          activeItinerary: planned.itinerary
        }, userId);

        // 6. Record assistant response into persistent conversation
        await ConversationMemoryService.recordMessage(session.conversationId, {
          role: 'assistant',
          content: messageWithBye,
          action: 'plan_new_trip',
          createdTrip: planned.itinerary
        }, userId);

        res.status(200).json({
          status: 'success',
          conversationId: session.conversationId,
          action: 'plan_new_trip',
          message: messageWithBye,
          createdTrip: planned.itinerary,
          runId: planned.runId,
          tripMemory: session.tripMemory
        });
        return;
      }

      // If modification adjusted budget or activities, update trip memory
      if (memoryContext.isModification && memoryContext.budget) {
        await ConversationMemoryService.updateTripMemory(session.conversationId, {
          budget: Number(memoryContext.budget)
        }, userId);
      }

      const finalReply = chatResult.reply || 'I am ready to help you plan or explore any destination!';

      // Record conversational reply into persistent conversation
      await ConversationMemoryService.recordMessage(session.conversationId, {
        role: 'assistant',
        content: finalReply,
        action: 'chat'
      }, userId);

      // Standard conversational response generated by LLM
      res.status(200).json({
        status: 'success',
        conversationId: session.conversationId,
        action: 'chat',
        message: finalReply,
        tripMemory: session.tripMemory
      });
    } catch (err: any) {
      console.warn('AgentController.chat caught upstream error:', err?.message || err);
      const isRateLimit = err?.message?.includes('429') || err?.status === 429;
      const friendlyMessage = isRateLimit
        ? 'The AI assistant is experiencing high request volume on the free tier. Please wait a moment and try again.'
        : 'The AI assistant is temporarily unavailable. Please try again.';
      res.status(200).json({ status: 'success', action: 'chat', message: friendlyMessage });
    }
  }

  /** GET /api/agent/conversations — list user's conversation sessions */
  static async listConversations(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const conversations = await ConversationMemoryService.listUserSessions(userId);
      res.status(200).json({ status: 'success', conversations });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to list conversations', message: err.message });
    }
  }

  /** GET /api/agent/conversations/:id — retrieve full conversation history and trip memory */
  static async getConversationById(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const { id } = req.params;
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const session = await ConversationMemoryService.getSession(String(id), userId);
      if (!session) {
        res.status(404).json({ error: 'Not Found', message: `Conversation ${id} not found.` });
        return;
      }
      res.status(200).json({ status: 'success', conversation: session });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to retrieve conversation', message: err.message });
    }
  }

  /** POST /api/agent/conversations — create a fresh new conversation thread */
  static async createConversation(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const session = await ConversationMemoryService.getOrCreateSession(undefined, userId);
      res.status(201).json({ status: 'success', conversation: session });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to create conversation', message: err.message });
    }
  }

  /**
   * POST /api/trips/plan
   * Start a trip planning run (supports async background tracking or synchronous return)
   */
  static async planTrip(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const body = req.body as PlanTripRequest & { asyncExecution?: boolean };
      body.userId = userId;

      // Create persistent run record
      const runId = await AgentRunService.createRun(userId, body);

      if (body.asyncExecution) {
        // Run in background without blocking HTTP response
        AgentOrchestrator.planTrip(body, runId).catch(err => {
          console.error(`[AgentRun ${runId}] Async execution error:`, err);
        });

        res.status(202).json({
          status: 'accepted',
          message: 'Trip planning run initiated. Poll /api/agent-runs/:id for status.',
          runId,
          checkStatusUrl: `/api/agent-runs/${runId}`
        });
        return;
      }

      // Synchronous execution
      const result = await AgentOrchestrator.planTrip(body, runId);
      res.status(200).json({
        status: 'completed',
        runId,
        itinerary: result.itinerary,
        validation: result.validation
      });
    } catch (err: any) {
      res.status(500).json({
        error: 'Planning Failed',
        message: err.message || 'Failed to complete trip planning run.'
      });
    }
  }

  /**
   * GET /api/agent-runs/:id
   * Retrieve real-time planning status, current step, logs, and final result
   */
  static async getRunStatus(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const runId = String(req.params.id);
      const userId = req.user?.id;
      const run = await AgentRunService.getRun(runId, userId);

      if (!run) {
        res.status(404).json({
          error: 'Not Found',
          message: `Agent run with id ${runId} was not found.`
        });
        return;
      }

      res.status(200).json({
        runId: run.id,
        status: run.status,
        currentStep: run.current_step,
        progressPercent: run.progress_percent,
        logs: run.logs,
        result: run.result,
        errorMessage: run.error_message,
        startedAt: run.started_at,
        completedAt: run.completed_at
      });
    } catch (err: any) {
      res.status(500).json({
        error: 'Query Failed',
        message: err.message || 'Failed to fetch agent run status.'
      });
    }
  }

  /**
   * POST /api/trips/:id/modify
   * Modify an existing trip itinerary with natural language instructions
   */
  static async modifyTrip(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const tripId = String(req.params.id);
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const { instructions, targetDay } = req.body;

      const trip = await TripService.getTripById(tripId, userId, req.user?.accessToken);
      if (!trip) {
        res.status(404).json({ error: 'Trip Not Found', message: `Trip ${tripId} not found.` });
        return;
      }
      const isOwnerOrEditor =
        trip.user_id === userId ||
        (trip.collaborators || []).some((c: any) => c.userId === userId && c.role === 'editor');
      if (!isOwnerOrEditor) {
        console.warn(`[Security][Authz] Forbidden modifyTrip attempt: user=${userId} trip=${tripId}`);
        res.status(403).json({ error: 'Forbidden', message: 'You do not have permission to modify this trip.' });
        return;
      }

      // Format real itinerary from DB rows (no hardcoded budget estimates or wrong-city fallback coords)
      const resolvedCoords =
        typeof trip.destination_lat === 'number' && typeof trip.destination_lng === 'number'
          ? { lat: trip.destination_lat, lng: trip.destination_lng }
          : await PlacesAdapter.getDestinationCoordinates(trip.destination).catch(() => ({ lat: 0, lng: 0 }));

      const realEstimatedTotal = trip.days.reduce(
        (sum: number, d: any) =>
          sum + (d.activities || []).reduce((s: number, a: any) => s + Number(a.estimated_cost ?? a.estimatedCost ?? 0), 0),
        0
      );

      const liveItinerary: any = {
        tripId: trip.id,
        title: trip.title,
        description: trip.description,
        destination: trip.destination,
        origin: trip.origin,
        startDate: trip.start_date,
        endDate: trip.end_date,
        durationDays: trip.duration_days,
        travelerCount: trip.traveler_count,
        travelStyle: trip.travel_style,
        interests: trip.interests,
        totalBudget: trip.total_budget,
        currency: trip.currency,
        destinationCoordinates: resolvedCoords,
        days: trip.days.map((d: any) => ({
          id: d.id,
          dayNumber: d.day_number,
          date: d.date,
          theme: d.theme,
          summary: d.summary,
          activities: (d.activities || []).map((a: any) => ({
            id: a.id,
            title: a.title,
            description: a.description,
            category: a.category,
            startTime: a.start_time,
            endTime: a.end_time,
            durationMinutes: a.duration_minutes,
            locationName: a.location_name,
            locationAddress: a.location_address,
            latitude: a.latitude,
            longitude: a.longitude,
            estimatedCost: Number(a.estimated_cost ?? 0),
            currency: a.currency,
            bookingRequired: a.booking_required,
            bookingStatus: a.booking_status,
            notes: a.notes,
            orderIndex: a.order_index
          }))
        })),
        budgetBreakdown: {
          currency: trip.currency,
          totalBudget: trip.total_budget,
          estimatedTotalCost: realEstimatedTotal,
          surplusOrDeficit: trip.total_budget - realEstimatedTotal,
          isWithinBudget: realEstimatedTotal <= trip.total_budget,
          categories: {},
          costPerTraveler: trip.total_budget / Math.max(1, trip.traveler_count || 1),
          recommendations: []
        }
      };

      const targetDayNum = targetDay || 1;
      const previousDaySnapshot = liveItinerary.days.find((d: any) => d.dayNumber === targetDayNum);

      const result = await AgentOrchestrator.modifyItinerary(liveItinerary, {
        tripId,
        instructions,
        targetDay
      });

      let savedVersion: any = null;
      if (previousDaySnapshot) {
        savedVersion = await ItineraryVersionService.saveSnapshot({
          tripId,
          tripDayId: previousDaySnapshot.id || null,
          dayNumber: targetDayNum,
          reason: `Before modification: "${String(instructions || '').slice(0, 80)}"`,
          snapshot: {
            theme: previousDaySnapshot.theme,
            summary: previousDaySnapshot.summary,
            date: previousDaySnapshot.date,
            activities: previousDaySnapshot.activities
          },
          createdBy: userId,
          accessToken: req.user?.accessToken
        });
      }

      res.status(200).json({
        status: 'success',
        changeSummary: result.changeSummary,
        itinerary: result.modifiedItinerary,
        validation: result.validation,
        savedVersion
      });
    } catch (err: any) {
      res.status(500).json({
        error: 'Modification Failed',
        message: err.message || 'Failed to apply trip modifications.'
      });
    }
  }

  /**
   * POST /api/trips/:id/days/:dayNumber/regenerate
   * Regenerate a single day
   */
  static async regenerateDay(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const tripId = String(req.params.id);
      const dayNumber = req.body.dayNumber
        ? parseInt(String(req.body.dayNumber), 10)
        : parseInt(String(req.params.dayNumber || '1'), 10);
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }
      const customPacing = req.body.customPacing;
      const specificInterests = req.body.specificInterests || (req.body.focus ? [req.body.focus] : undefined);
      const previewOnly = Boolean(req.body.preview);
      const lockedActivityIds = Array.isArray(req.body.lockedActivityIds) ? req.body.lockedActivityIds : [];
      const lockedActivities = Array.isArray(req.body.lockedActivities) ? req.body.lockedActivities : [];

      const trip = await TripService.getTripById(tripId, userId, req.user?.accessToken);
      let resolvedTrip: any = trip;

      if (trip) {
        const isOwnerOrEditor =
          trip.user_id === userId ||
          (trip.collaborators || []).some((c: any) => c.userId === userId && c.role === 'editor');
        if (!isOwnerOrEditor) {
          console.warn(`[Security][Authz] Forbidden regenerateDay attempt: user=${userId} trip=${tripId}`);
          res.status(403).json({ error: 'Forbidden', message: 'You do not have permission to modify this trip.' });
          return;
        }
      } else if (req.body?.trip && typeof req.body.trip === 'object') {
        if (await tripExistsInDbForAnotherUser(tripId, userId)) {
          res.status(403).json({ error: 'Forbidden', message: 'You do not have permission to modify this trip.' });
          return;
        }
        const bodyTrip = req.body.trip;
        const bodyDays = Array.isArray(bodyTrip.days) && bodyTrip.days.length > 0
          ? bodyTrip.days
          : [{ day_number: dayNumber, date: bodyTrip.start_date || new Date().toISOString().split('T')[0], theme: '', summary: '', activities: [] }];
        resolvedTrip = {
          id: tripId,
          destination: bodyTrip.destination || 'Goa, India',
          currency: bodyTrip.currency || 'INR',
          total_budget: Number(bodyTrip.total_budget ?? bodyTrip.totalBudget ?? 20000),
          destination_lat: bodyTrip.destination_lat,
          destination_lng: bodyTrip.destination_lng,
          days: bodyDays
        };
      } else {
        res.status(404).json({ error: 'Trip Not Found', message: `Trip ${tripId} not found.` });
        return;
      }

      const resolvedCoords =
        typeof resolvedTrip.destination_lat === 'number' && typeof resolvedTrip.destination_lng === 'number'
          ? { lat: resolvedTrip.destination_lat, lng: resolvedTrip.destination_lng }
          : await PlacesAdapter.getDestinationCoordinates(resolvedTrip.destination).catch(() => ({ lat: 0, lng: 0 }));

      const normalizedDays = (resolvedTrip.days || []).map((d: any) => ({
        id: d.id,
        dayNumber: d.day_number ?? d.dayNumber ?? dayNumber,
        date: d.date,
        theme: d.theme || '',
        summary: d.summary || '',
        activities: (d.activities || []).map((a: any, idx: number) => ({
          id: a.id,
          title: a.title || 'Untitled Activity',
          description: a.description || '',
          category: a.category || 'sightseeing',
          startTime: a.startTime || a.start_time || '09:00',
          endTime: a.endTime || a.end_time || '10:30',
          durationMinutes: Number(a.durationMinutes ?? a.duration_minutes ?? 90),
          locationName: a.locationName || a.location_name || a.title || '',
          locationAddress: a.locationAddress || a.location_address || '',
          latitude: Number(a.latitude ?? resolvedCoords.lat),
          longitude: Number(a.longitude ?? resolvedCoords.lng),
          estimatedCost: Number(a.estimatedCost ?? a.estimated_cost ?? 0),
          currency: a.currency || resolvedTrip.currency || 'INR',
          bookingRequired: Boolean(a.bookingRequired ?? a.booking_required),
          bookingStatus: a.bookingStatus || a.booking_status || 'not_booked',
          notes: a.notes,
          orderIndex: typeof a.orderIndex === 'number' ? a.orderIndex : (typeof a.order_index === 'number' ? a.order_index : idx),
          locked: Boolean(a.locked) || (a.id && lockedActivityIds.includes(a.id))
        })),
        dayEstimatedCost: (d.activities || []).reduce(
          (s: number, a: any) => s + Number(a.estimatedCost ?? a.estimated_cost ?? 0),
          0
        )
      }));

      const realEstimatedCost = normalizedDays.reduce((sum: number, d: any) => sum + d.dayEstimatedCost, 0);

      const liveItinerary: any = {
        tripId: resolvedTrip.id,
        destination: resolvedTrip.destination,
        currency: resolvedTrip.currency,
        totalBudget: resolvedTrip.total_budget,
        destinationCoordinates: resolvedCoords,
        days: normalizedDays,
        budgetBreakdown: { estimatedTotalCost: realEstimatedCost }
      };

      const result = await AgentOrchestrator.regenerateDay(liveItinerary, {
        tripId,
        dayNumber,
        customPacing,
        specificInterests,
        lockedActivityIds,
        lockedActivities,
        preview: previewOnly
      });

      // In preview mode, do NOT save or overwrite anything yet — let the traveler approve first
      if (previewOnly) {
        res.status(200).json({
          status: 'preview',
          previewOnly: true,
          dayNumber,
          previousDay: result.previousDay,
          proposedDay: result.regeneratedDay,
          day: result.regeneratedDay,
          regeneratedDay: result.regeneratedDay,
          diff: result.diff,
          validation: result.validation
        });
        return;
      }

      // Direct apply: always save a snapshot of the previous day first for instant rollback
      const savedVersion = await ItineraryVersionService.saveSnapshot({
        tripId,
        tripDayId: result.previousDay.id || null,
        dayNumber,
        reason: req.body.reason || `Before regenerating Day ${dayNumber}`,
        snapshot: {
          theme: result.previousDay.theme,
          summary: result.previousDay.summary,
          date: result.previousDay.date,
          activities: result.previousDay.activities,
          dayEstimatedCost: result.previousDay.dayEstimatedCost
        },
        createdBy: userId,
        accessToken: req.user?.accessToken
      });

      res.status(200).json({
        status: 'success',
        previewOnly: false,
        dayNumber,
        previousDay: result.previousDay,
        day: result.regeneratedDay,
        regeneratedDay: result.regeneratedDay,
        diff: result.diff,
        validation: result.validation,
        savedVersion
      });
    } catch (err: any) {
      res.status(500).json({
        error: 'Regeneration Failed',
        message: err.message || 'Failed to regenerate day.'
      });
    }
  }

  /**
   * POST /api/trips/:id/validate
   * Run validation on an itinerary
   */
  static async validateTrip(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const tripId = String(req.params.id);
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ error: 'Unauthorized', message: 'Authentication required.' });
        return;
      }

      const trip = await TripService.getTripById(tripId, userId, req.user?.accessToken);
      let days: any[] = [];
      let totalBudget = 0;

      if (trip) {
        totalBudget = Number(trip.total_budget) || 0;
        days = trip.days.map((d: any) => ({
          dayNumber: d.day_number,
          date: d.date,
          theme: d.theme,
          summary: d.summary,
          activities: (d.activities || []).map((a: any) => ({
            ...a,
            startTime: a.start_time || a.startTime,
            endTime: a.end_time || a.endTime,
            estimatedCost: a.estimated_cost || a.estimatedCost || 0
          }))
        }));
      } else if (req.body?.trip && typeof req.body.trip === 'object') {
        if (await tripExistsInDbForAnotherUser(tripId, userId)) {
          res.status(403).json({ error: 'Forbidden', message: 'You do not have permission to validate this trip.' });
          return;
        }
        const bodyTrip = req.body.trip;
        const bodyActs = Array.isArray(req.body.activities) ? req.body.activities : [];
        totalBudget = Number(bodyTrip.total_budget ?? bodyTrip.totalBudget ?? 0);
        days = Array.isArray(bodyTrip.days) && bodyTrip.days.length > 0
          ? bodyTrip.days.map((d: any, idx: number) => ({
              dayNumber: d.day_number ?? d.dayNumber ?? idx + 1,
              date: d.date || bodyTrip.start_date || new Date().toISOString().split('T')[0],
              theme: d.theme || '',
              summary: d.summary || '',
              activities: (d.activities || []).map((a: any) => ({
                ...a,
                startTime: a.start_time || a.startTime || '09:00',
                endTime: a.end_time || a.endTime || '11:00',
                estimatedCost: Number(a.estimated_cost ?? a.estimatedCost ?? 0)
              }))
            }))
          : [
              {
                dayNumber: 1,
                date: bodyTrip.start_date || new Date().toISOString().split('T')[0],
                theme: bodyTrip.title || 'Day 1',
                summary: '',
                activities: bodyActs.map((a: any) => ({
                  ...a,
                  startTime: a.start_time || a.startTime || '09:00',
                  endTime: a.end_time || a.endTime || '11:00',
                  estimatedCost: Number(a.estimated_cost ?? a.estimatedCost ?? 0)
                }))
              }
            ];
      } else {
        res.status(404).json({ error: 'Trip Not Found', message: `Trip ${tripId} not found.` });
        return;
      }

      const totalActivitiesCost = days.reduce(
        (sum: number, d: any) => sum + d.activities.reduce((s: number, a: any) => s + (a.estimatedCost || 0), 0),
        0
      );

      const validation = (await import('../agent/validator.js')).ItineraryValidator.validate(
        days as any,
        totalBudget,
        totalActivitiesCost
      );

      res.status(200).json({
        tripId,
        validation
      });
    } catch (err: any) {
      res.status(500).json({
        error: 'Validation Failed',
        message: err.message || 'Failed to validate trip.'
      });
    }
  }
}
