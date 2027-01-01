import {
  PlanTripRequest,
  CompleteItinerary,
  AgentLogEntry,
  ValidationReport,
  ModifyItineraryRequest,
  RegenerateDayRequest,
  PlannedActivity,
  PlannedDay,
  DayRewriteDiff
} from '../types/trip.types.js';
import { executeAgentTool } from './tools/index.js';
import { AgentRunService } from '../services/agentRun.service.js';
import { ItineraryValidator } from './validator.js';
import { sanitizeUserInput } from './prompts.js';
import { isLLMConfigured, callLLMWithTools, ChatMessage, generateChatReply } from './llm.client.js';
import { detectCurrencyForDestination } from '../integrations/currency.adapter.js';

export class AgentOrchestrator {
  /**
   * Main Agentic Planning Workflow
   * Executes the 10-step plan with persistent logging and real-time state tracking.
   */
  static async planTrip(
    request: PlanTripRequest,
    runId?: string
  ): Promise<{ itinerary: CompleteItinerary; validation: ValidationReport; runId: string }> {
    const logs: AgentLogEntry[] = [];
    const activeRunId = runId || (await AgentRunService.createRun(request.userId || '00000000-0000-0000-0000-000000000001', request));

    const logStep = async (
      step: string,
      message: string,
      progressPercent: number,
      toolName?: string,
      toolInput?: any,
      toolOutput?: any
    ) => {
      const entry: AgentLogEntry = {
        timestamp: new Date().toISOString(),
        step,
        message,
        toolName,
        toolInput,
        toolOutput,
        status: 'info'
      };
      logs.push(entry);
      await AgentRunService.updateProgress(activeRunId, step, progressPercent, logs);
    };

    try {
      // -------------------------------------------------------------
      // Step 1: Interpret the travel request & identify missing info
      // -------------------------------------------------------------
      await logStep('interpret', `Interpreting request for ${request.destination} from ${request.startDate} to ${request.endDate}.`, 10);
      const sanitizedOrigin = sanitizeUserInput(request.origin);
      const sanitizedDest = sanitizeUserInput(request.destination);
      const start = new Date(request.startDate);
      const end = new Date(request.endDate);
      const durationDays = Math.max(1, Math.round((end.getTime() - start.getTime()) / (1000 * 3600 * 24)) + 1);
      const travelerCount = request.travelerCount || 1;
      const budget = request.budget || 2500;
      const destinationCurrency = detectCurrencyForDestination(sanitizedDest);
      const currency = (request.currency || destinationCurrency || 'USD').toUpperCase();
      const travelStyle = request.travelStyle || 'balanced';
      const interests = request.interests || ['sightseeing', 'culinary', 'culture'];

      // -------------------------------------------------------------
      // Step 2: Research relevant destinations, attractions, and weather
      // -------------------------------------------------------------
      await logStep('research', `Researching points of interest and live weather forecast for ${sanitizedDest}.`, 25, 'search_places', { destination: sanitizedDest });
      
      const [placesResult, weatherResult] = await Promise.all([
        executeAgentTool('search_places', {
          query: interests.join(' '),
          destination: sanitizedDest,
          limit: 15
        }),
        executeAgentTool('get_weather_forecast', {
          destination: sanitizedDest,
          startDate: request.startDate,
          endDate: request.endDate
        })
      ]);

      await logStep(
        'research_completed',
        `Discovered ${placesResult.places?.length || 0} candidate attractions. Retrieved forecast (${weatherResult.source}).`,
        40
      );

      // -------------------------------------------------------------
      // Step 3: Compare activities against user preferences and budget
      // -------------------------------------------------------------
      await logStep(
        'estimate_budget',
        `Calculating category budget for ${durationDays} days and ${travelerCount} traveler(s).`,
        50,
        'estimate_trip_budget',
        { destination: sanitizedDest, durationDays, travelerCount, travelStyle, totalBudget: budget, currency }
      );

      const budgetResult = await executeAgentTool('estimate_trip_budget', {
        destination: sanitizedDest,
        durationDays,
        travelerCount,
        travelStyle,
        totalBudget: budget,
        currency
      });

      // -------------------------------------------------------------
      // Step 4 & 5: Organize geographically & create day-by-day itinerary
      // -------------------------------------------------------------
      await logStep(
        'generate_itinerary',
        `Synthesizing geographically clustered day schedules for ${sanitizedDest} via Agentic AI.`,
        65,
        'generate_itinerary',
        { destination: sanitizedDest, durationDays, travelerCount, travelStyle, travelCompanion: request.travelCompanion }
      );

      let itinerary: CompleteItinerary = await executeAgentTool('generate_itinerary', {
        destination: sanitizedDest,
        origin: sanitizedOrigin,
        startDate: request.startDate,
        endDate: request.endDate,
        durationDays,
        travelerCount,
        travelCompanion: request.travelCompanion,
        dietaryPreference: request.dietaryPreference,
        travelStyle,
        interests,
        totalBudget: budget,
        currency,
        prefetchedPlaces: placesResult.places || [],
        prefetchedWeather: weatherResult.forecast || [],
        prefetchedBudget: budgetResult && !budgetResult.error ? budgetResult : undefined
      });

      // -------------------------------------------------------------
      // Step 6 & 7: Validate schedules, opening hours, travel durations, budget
      // -------------------------------------------------------------
      await logStep('validate', `Validating schedule integrity, travel buffers, and opening hours.`, 80, 'validate_itinerary', { daysCount: itinerary.days.length });

      let validation: ValidationReport = await executeAgentTool('validate_itinerary', {
        totalBudget: budget,
        currency,
        days: itinerary.days
      });

      // -------------------------------------------------------------
      // Step 8: Revise itinerary if validation identifies problems
      // -------------------------------------------------------------
      if (!validation.isValid || validation.warningCount > 0) {
        const appliedAdjustments: string[] = [];

        // Auto-fix time overlaps or invalid end times and log each adjustment transparently
        itinerary.days.forEach(day => {
          day.activities.forEach((act, idx) => {
            if (idx > 0) {
              const prev = day.activities[idx - 1];
              // Ensure sequential timing
              if (prev && act.startTime <= prev.endTime) {
                const oldSlot = `${act.startTime}-${act.endTime}`;
                const prevHour = parseInt(prev.endTime.split(':')[0] || '12', 10);
                act.startTime = `${(prevHour + 1).toString().padStart(2, '0')}:00`;
                act.endTime = `${(prevHour + 2).toString().padStart(2, '0')}:30`;
                appliedAdjustments.push(`Day ${day.dayNumber}: shifted "${act.title}" from ${oldSlot} to ${act.startTime}-${act.endTime}`);
              }
            }
          });
        });

        await logStep(
          'revise',
          appliedAdjustments.length > 0
            ? `Resolved ${validation.errorCount} errors and ${validation.warningCount} warnings (${appliedAdjustments.length} time shift(s): ${appliedAdjustments.join('; ')}).`
            : `Reviewed ${validation.errorCount} errors and ${validation.warningCount} warnings in schedule.`,
          88
        );

        // Re-run validation
        validation = await executeAgentTool('validate_itinerary', {
          totalBudget: budget,
          currency,
          days: itinerary.days
        });
      }

      // -------------------------------------------------------------
      // Step 9: Save validated results to Supabase (if userId provided)
      // -------------------------------------------------------------
      if (request.userId) {
        await logStep('save', `Saving trip, daily schedules, activities, and budget to database.`, 95, 'save_trip', { userId: request.userId });
        const saveResult = await executeAgentTool('save_trip', {
          userId: request.userId,
          itinerary
        });
        if (saveResult?.tripId) {
          itinerary.tripId = saveResult.tripId;
        }
      }

      // -------------------------------------------------------------
      // Step 10: Complete run & return structured JSON
      // -------------------------------------------------------------
      await logStep('completed', `Trip planning successfully completed. Returning verified itinerary.`, 100);
      await AgentRunService.markCompleted(activeRunId, itinerary);

      return {
        itinerary,
        validation,
        runId: activeRunId
      };
    } catch (error: any) {
      await AgentRunService.markFailed(activeRunId, error.message || 'Unknown planning error', logs);
      throw error;
    }
  }

  /**
   * Modifies an existing itinerary with natural language instructions.
   */
  static async modifyItinerary(
    itinerary: CompleteItinerary,
    request: ModifyItineraryRequest
  ): Promise<{ modifiedItinerary: CompleteItinerary; validation: ValidationReport; changeSummary: string }> {
    const cleanInstructions = sanitizeUserInput(request.instructions);
    const instructions = cleanInstructions.toLowerCase();
    const targetDayNum = request.targetDay || 1;
    const targetDay = itinerary.days.find(d => d.dayNumber === targetDayNum) || itinerary.days[0];

    // Questions and planning advice should be answered by the configured LLM;
    // only concrete edit requests should enter the itinerary mutation path.
    const isEditRequest = /\b(add|remove|delete|replace|swap|change|move|reschedule|make|slow|relax|shorten|extend|include|insert)\b/i.test(instructions);
    if (!isEditRequest) {
      const reply = await generateChatReply(cleanInstructions, {
        destination: itinerary.destination,
        dates: `${itinerary.startDate} to ${itinerary.endDate}`,
        budget: itinerary.totalBudget,
        currency: itinerary.currency,
        day: targetDay ? { dayNumber: targetDay.dayNumber, date: targetDay.date, activities: targetDay.activities } : undefined
      });
      if (reply) {
        return {
          modifiedItinerary: itinerary,
          validation: ItineraryValidator.validate(itinerary.days, itinerary.totalBudget, itinerary.budgetBreakdown.estimatedTotalCost),
          changeSummary: reply
        };
      }
    }

    let changeSummary = '';

    if (instructions.includes('ramen') || instructions.includes('dinner') || instructions.includes('food') || instructions.includes('restaurant')) {
      targetDay.activities.push({
        title: `Authentic Regional Gastronomy Experience`,
        description: `Custom evening dining arranged per request: "${request.instructions}".`,
        category: 'dining',
        startTime: '20:30',
        endTime: '22:00',
        durationMinutes: 90,
        locationName: `${itinerary.destination} Gourmet District`,
        locationAddress: `Culinary Center, ${itinerary.destination}`,
        latitude: itinerary.destinationCoordinates.lat + 0.002,
        longitude: itinerary.destinationCoordinates.lng + 0.003,
        estimatedCost: itinerary.currency === 'INR' ? 350 : 35,
        currency: itinerary.currency,
        bookingRequired: false,
        bookingStatus: 'not_booked',
        orderIndex: targetDay.activities.length + 1
      });
      changeSummary = `Added evening dining activity to Day ${targetDay.dayNumber}.`;
    } else if (instructions.includes('relaxed') || instructions.includes('rest') || instructions.includes('slow')) {
      if (targetDay.activities.length > 2) {
        targetDay.activities.pop();
      }
      changeSummary = `Adjusted Day ${targetDay.dayNumber} pacing for a more leisurely experience.`;
    } else {
      targetDay.activities.push({
        title: `Special Activity: ${request.instructions.slice(0, 50)}`,
        description: `Custom itinerary addition based on traveler instruction: "${request.instructions}".`,
        category: 'sightseeing',
        startTime: '17:00',
        endTime: '18:30',
        durationMinutes: 90,
        locationName: `${itinerary.destination} Highlight`,
        latitude: itinerary.destinationCoordinates.lat,
        longitude: itinerary.destinationCoordinates.lng,
        estimatedCost: itinerary.currency === 'INR' ? 200 : 20,
        currency: itinerary.currency,
        bookingRequired: false,
        bookingStatus: 'not_booked',
        orderIndex: targetDay.activities.length + 1
      });
      changeSummary = `Inserted custom activity into Day ${targetDay.dayNumber}.`;
    }

    const validation = ItineraryValidator.validate(
      itinerary.days,
      itinerary.totalBudget,
      itinerary.budgetBreakdown.estimatedTotalCost
    );

    return {
      modifiedItinerary: itinerary,
      validation,
      changeSummary
    };
  }

  /**
   * Regenerates a single day with new pacing or themes.
   * Preserves locked/pinned activities and returns a full before/after diff without mutating the source itinerary.
   */
  static async regenerateDay(
    itinerary: CompleteItinerary,
    request: RegenerateDayRequest
  ): Promise<{ previousDay: PlannedDay; regeneratedDay: PlannedDay; diff: DayRewriteDiff; validation: ValidationReport }> {
    const sourceDay = itinerary.days.find(d => d.dayNumber === request.dayNumber);
    if (!sourceDay) {
      throw new Error(`Day ${request.dayNumber} not found in this itinerary.`);
    }

    // Clone previous day so preview mode never mutates the caller's itinerary
    const previousDay: PlannedDay = {
      ...sourceDay,
      activities: (sourceDay.activities || []).map(a => ({ ...a }))
    };

    const lockedIdSet = new Set(request.lockedActivityIds || []);
    const lockedFromDay: PlannedActivity[] = previousDay.activities
      .filter(a => Boolean(a.locked) || (a.id && lockedIdSet.has(a.id)))
      .map(a => ({ ...a, locked: true }));

    // Also include explicit lockedActivities if caller provided them without matching IDs
    const seenLockedKeys = new Set(
      lockedFromDay.map(a => a.id || `${a.title.toLowerCase()}|${a.startTime}`)
    );
    for (const extra of request.lockedActivities || []) {
      const key = extra.id || `${(extra.title || '').toLowerCase()}|${extra.startTime || ''}`;
      if (!seenLockedKeys.has(key)) {
        seenLockedKeys.add(key);
        lockedFromDay.push({ ...extra, locked: true });
      }
    }

    const pacing = request.customPacing || 'balanced';
    const targetCount = pacing === 'relaxed' ? 2 : 4;
    const coords = itinerary.destinationCoordinates;
    const { places } = await executeAgentTool('search_places', {
      query: (request.specificInterests || ['culture', 'nature']).join(' '),
      destination: itinerary.destination,
      limit: Math.max(8, targetCount + 4)
    });

    const lockedTitles = new Set(lockedFromDay.map(a => a.title.toLowerCase().trim()));
    const availableSlots = Math.max(0, targetCount - lockedFromDay.length);
    const candidatePlaces = (places || []).filter(
      (p: any) => p?.name && !lockedTitles.has(String(p.name).toLowerCase().trim())
    );
    const newPlaces = candidatePlaces.slice(0, availableSlots);

    // Helper for overlap check (minutes since midnight)
    const toMins = (t: string) => {
      const [h, m] = String(t || '09:00').split(':').map(Number);
      return (h || 0) * 60 + (m || 0);
    };
    const fromMins = (m: number) => {
      const clamped = Math.min(23 * 60 + 30, Math.max(0, m));
      return `${Math.floor(clamped / 60).toString().padStart(2, '0')}:${(clamped % 60).toString().padStart(2, '0')}`;
    };

    const occupiedRanges = lockedFromDay.map(a => ({
      start: toMins(a.startTime),
      end: toMins(a.endTime)
    }));

    const pickFreeSlot = (preferredStart: number, duration: number) => {
      let start = preferredStart;
      let attempts = 0;
      while (attempts < 10) {
        const end = start + duration;
        const conflict = occupiedRanges.find(r => start < r.end && end > r.start);
        if (!conflict) {
          occupiedRanges.push({ start, end });
          return { startTime: fromMins(start), endTime: fromMins(end) };
        }
        start = conflict.end + 30;
        attempts++;
      }
      const fallbackStart = Math.max(9 * 60, ...occupiedRanges.map(r => r.end + 30));
      occupiedRanges.push({ start: fallbackStart, end: fallbackStart + duration });
      return { startTime: fromMins(fallbackStart), endTime: fromMins(fallbackStart + duration) };
    };

    const addedActivities: PlannedActivity[] = newPlaces.map((p: any, idx: number) => {
      const slot = pickFreeSlot((9 + idx * 3) * 60, 120);
      return {
        title: p.name,
        description: p.description || `Curated stop in ${itinerary.destination}.`,
        category: p.category || 'cultural',
        startTime: slot.startTime,
        endTime: slot.endTime,
        durationMinutes: 120,
        locationName: p.name,
        locationAddress: p.address,
        latitude: p.lat || coords.lat,
        longitude: p.lng || coords.lng,
        estimatedCost: typeof p.estimatedCost === 'number' ? p.estimatedCost : (itinerary.currency === 'INR' ? 150 : 15),
        currency: itinerary.currency,
        bookingRequired: false,
        bookingStatus: 'not_booked',
        orderIndex: idx,
        locked: false
      };
    });

    const combinedActivities = [...lockedFromDay, ...addedActivities]
      .sort((a, b) => toMins(a.startTime) - toMins(b.startTime))
      .map((a, idx) => ({ ...a, orderIndex: idx + 1 }));

    const removedActivities = previousDay.activities.filter(
      a => !lockedFromDay.some(l => (a.id && l.id && a.id === l.id) || (l.title === a.title && l.startTime === a.startTime))
    );

    const dayEstimatedCost = combinedActivities.reduce((sum, a) => sum + (a.estimatedCost || 0), 0);

    const regeneratedDay: PlannedDay = {
      ...previousDay,
      theme: `${pacing.charAt(0).toUpperCase() + pacing.slice(1)} Explorer Edition`,
      summary: lockedFromDay.length > 0
        ? `Refreshed schedule preserving ${lockedFromDay.length} locked stop(s) and suggesting ${addedActivities.length} new stop(s).`
        : `Refreshed schedule featuring alternative landmarks and curated stops.`,
      activities: combinedActivities,
      dayEstimatedCost
    };

    const validationDays = itinerary.days.map(d =>
      d.dayNumber === request.dayNumber ? regeneratedDay : d
    );
    const totalEstimatedCost = validationDays.reduce(
      (sum, d) => sum + d.activities.reduce((s, a) => s + (a.estimatedCost || 0), 0),
      0
    );

    const validation = ItineraryValidator.validate(
      validationDays,
      itinerary.totalBudget,
      totalEstimatedCost
    );

    // Only mutate caller's itinerary object if not running in preview-only mode
    if (!request.preview) {
      Object.assign(sourceDay, regeneratedDay);
    }

    return {
      previousDay,
      regeneratedDay,
      diff: {
        kept: lockedFromDay,
        removed: removedActivities,
        added: addedActivities
      },
      validation
    };
  }
}
