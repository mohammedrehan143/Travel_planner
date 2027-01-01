import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { AgentOrchestrator } from '../src/agent/orchestrator.js';
import { ItineraryVersionService } from '../src/services/itineraryVersion.service.js';
import { ConversationMemoryService } from '../src/services/conversationMemory.service.js';

const app = createApp();
const TEST_TRIP_ID = '11111111-1111-1111-1111-111111111111';
const TEST_USER_ID = '00000000-0000-0000-0000-000000000001';

describe('Context Preservation, Versioning & Preview-Before-Apply Suite', () => {
  beforeEach(() => {
    ItineraryVersionService.clearTripCache(TEST_TRIP_ID);
  });

  it('preserves locked activities and does not mutate source itinerary in preview mode', async () => {
    const plan = await AgentOrchestrator.planTrip({
      origin: 'San Francisco, CA',
      destination: 'Tokyo, Japan',
      startDate: '2026-11-01',
      endDate: '2026-11-02',
      travelerCount: 2,
      travelStyle: 'balanced',
      interests: ['cultural'],
      budget: 2000,
      currency: 'USD'
    });

    const originalDay = plan.itinerary.days[0];
    const originalFirstTitle = originalDay.activities[0].title;
    const pinnedId = 'pin-1';
    originalDay.activities[0].id = pinnedId;

    const preview = await AgentOrchestrator.regenerateDay(plan.itinerary, {
      tripId: 'preview-test',
      dayNumber: 1,
      customPacing: 'cultural',
      lockedActivityIds: [pinnedId],
      preview: true
    });

    // Source itinerary MUST remain untouched in preview mode
    expect(plan.itinerary.days[0].activities[0].title).toBe(originalFirstTitle);
    expect(preview.diff.kept.length).toBe(1);
    expect(preview.diff.kept[0].title).toBe(originalFirstTitle);
    expect(preview.diff.kept[0].locked).toBe(true);
    expect(preview.regeneratedDay.activities.some(a => a.title === originalFirstTitle && a.locked)).toBe(true);
    expect(preview.previousDay.activities[0].title).toBe(originalFirstTitle);
  });

  it('supports preview mode over REST without creating a version snapshot', async () => {
    const res = await request(app)
      .post(`/api/trips/${TEST_TRIP_ID}/days/1/regenerate`)
      .send({
        customPacing: 'relaxed',
        preview: true,
        lockedActivityIds: ['44444444-4444-4444-4444-444444444001']
      });

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('preview');
    expect(res.body.previewOnly).toBe(true);
    expect(res.body.previousDay).toBeDefined();
    expect(res.body.proposedDay).toBeDefined();
    expect(res.body.diff.kept.length).toBe(1);

    // Confirm no version was written during preview
    const versionsRes = await request(app).get(`/api/trips/${TEST_TRIP_ID}/versions?dayNumber=1`);
    expect(versionsRes.status).toBe(200);
    expect(versionsRes.body.versions.length).toBe(0);
  });

  it('saves a snapshot on direct regenerate and supports reversible restore', async () => {
    // 1. Direct regenerate saves previous Day 1 as v1
    const regenRes = await request(app)
      .post(`/api/trips/${TEST_TRIP_ID}/days/1/regenerate`)
      .send({
        customPacing: 'relaxed',
        preview: false
      });

    expect(regenRes.status).toBe(200);
    expect(regenRes.body.savedVersion).toBeDefined();
    expect(regenRes.body.savedVersion.versionNumber).toBe(1);

    const v1Id = regenRes.body.savedVersion.id;

    // 2. List versions shows v1
    const listRes = await request(app).get(`/api/trips/${TEST_TRIP_ID}/versions?dayNumber=1`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.versions.length).toBe(1);
    expect(listRes.body.versions[0].id).toBe(v1Id);

    // 3. Restore v1 returns restored snapshot AND saves a backup of the current plan (v2)
    const restoreRes = await request(app)
      .post(`/api/trips/${TEST_TRIP_ID}/versions/${v1Id}/restore`)
      .send({
        currentSnapshot: {
          theme: 'Current Theme',
          activities: regenRes.body.day.activities
        }
      });

    expect(restoreRes.status).toBe(200);
    expect(restoreRes.body.status).toBe('restored');
    expect(restoreRes.body.restoredVersion.id).toBe(v1Id);
    expect(restoreRes.body.backupVersion).toBeDefined();
    expect(restoreRes.body.backupVersion.versionNumber).toBe(2);
  });

  it('retains a 12-message window and enriched itinerary brief with times, costs, and LOCKED flags', async () => {
    const convId = `rich-ctx-${Date.now()}`;
    const messages = Array.from({ length: 14 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `Turn ${i + 1}: Keep Senso-ji Temple pinned for morning sightseeing`
    }));
    const session = await ConversationMemoryService.getOrCreateSession(convId, TEST_USER_ID, messages);
    await ConversationMemoryService.updateTripMemory(convId, {
      destination: 'Tokyo',
      currency: 'USD',
      activeItinerary: {
        days: [
          {
            dayNumber: 1,
            theme: 'Old Tokyo',
            activities: [
              { title: 'Senso-ji Temple', startTime: '09:00', endTime: '11:00', estimatedCost: 0, locked: true },
              { title: 'Tokyo Skytree', startTime: '13:30', endTime: '15:30', estimatedCost: 22, bookingStatus: 'booked' }
            ]
          }
        ]
      }
    }, TEST_USER_ID);

    const payload = ConversationMemoryService.buildContextPayload(session, 'Replace afternoon stop');
    expect(payload.recentHistory.length).toBe(12);
    expect(String(payload.context.conversationSummary)).toContain('Turn 1');
    expect(String(payload.context.recentItineraryBrief)).toContain('09:00-11:00');
    expect(String(payload.context.recentItineraryBrief)).toContain('LOCKED');
    expect(String(payload.context.recentItineraryBrief)).toContain('BOOKED');
  });
});
