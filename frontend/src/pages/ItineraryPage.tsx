import React, { useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  Compass,
  Calendar,
  Clock,
  MapPin,
  DollarSign,
  Plus,
  Sparkles,
  Share2,
  FileDown,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  Sun,
  CloudSun,
  Cloud,
  ChevronRight,
  MessageSquare,
  Users,
  Luggage,
  Layers,
  Map as MapIcon,
  PieChart as ChartIcon,
  Plane,
  Rocket,
  Check,
  CheckSquare,
  Square,
  PartyPopper,
  LogIn,
  X,
  History,
  RotateCcw,
  Lock
} from 'lucide-react';
import { useTrips } from '../context/TripContext';
import { useAuth } from '../context/AuthContext';
import { ActivityCard } from '../components/itinerary/ActivityCard';
import { ActivityEditModal } from '../components/itinerary/ActivityEditModal';
import { ItineraryMap } from '../components/itinerary/ItineraryMap';
import { BudgetTracker } from '../components/itinerary/BudgetTracker';
import { AIChatDrawer } from '../components/itinerary/AIChatDrawer';
import { CollaborationModal } from '../components/itinerary/CollaborationModal';
import { PackingChecklist } from '../components/itinerary/PackingChecklist';
import { PDFExportView } from '../components/itinerary/PDFExportView';
import { CuratedVenuesSection } from '../components/itinerary/CuratedVenuesSection';
import { TripSubDomainsSection } from '../components/itinerary/TripSubDomainsSection';
import { BestWishesModal } from '../components/itinerary/BestWishesModal';
import { ItineraryRewriteModal } from '../components/itinerary/ItineraryRewriteModal';
import { ItineraryHistoryModal } from '../components/itinerary/ItineraryHistoryModal';
import { Activity, TripDay, DayRewritePreview, ItineraryVersionRecord } from '../types';
import { TripPilotAPI, AuthenticationRequiredError } from '../lib/api';
import { formatCurrency, getCurrencySymbol } from '../lib/currency';
import { getAccurateFlightEstimate } from '../lib/flightPricing';

export const ItineraryPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { isDemoMode, isAuthenticated } = useAuth();
  const {
    trips,
    tripDays,
    activities,
    activeTrip,
    activeTripDays,
    activeTripActivities,
    activeAccommodations,
    activeExpenses,
    activeCollaborators,
    activeChecklist,
    setActiveTripId,
    updateTrip,
    addActivity,
    updateActivity,
    deleteActivity,
    reorderActivities,
    regenerateDay,
    previewRegenerateDay,
    applyDayRewrite,
    listDayVersions,
    restoreDayVersion,
  } = useTrips();

  // Find target trip
  const trip = trips.find((t) => t.id === id) || trips[0];

  // Accurate flight estimate computation
  const flightEstimate = trip
    ? getAccurateFlightEstimate(
        trip.origin,
        trip.destination,
        trip.currency,
        trip.flight_ticket_estimate
      )
    : null;

  // Set active trip in context whenever id or trip changes
  React.useEffect(() => {
    if (trip && trip.id) {
      setActiveTripId(trip.id);
    }
    setSelectedDayIndex(0);
  }, [id, trip?.id]);

  const days = (trip && tripDays && tripDays[trip.id]) || activeTripDays || [];
  const [selectedDayIndex, setSelectedDayIndex] = useState<number>(0);
  const currentDay = days[selectedDayIndex] || days[0];
  const dayActivities = currentDay ? ((activities && activities[currentDay.id]) || activeTripActivities[currentDay.id] || []) : [];

  // Modals & Panels State
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingActivity, setEditingActivity] = useState<Activity | null>(null);
  const [chatDrawerOpen, setChatDrawerOpen] = useState(false);
  const [collabModalOpen, setCollabModalOpen] = useState(false);
  const [pdfExportOpen, setPdfExportOpen] = useState(false);
  const [isRegenerating, setIsRegenerating] = useState(false);
  const [isValidating, setIsValidating] = useState(false);
  const [validationScore, setValidationScore] = useState<number | null>(96);
  const [actionError, setActionError] = useState<{ message: string; authRequired: boolean } | null>(null);

  // Pin / Preview / Version History & Rollback state
  const [lockedIdsByDay, setLockedIdsByDay] = useState<Record<string, string[]>>({});
  const [rewritePreview, setRewritePreview] = useState<DayRewritePreview | null>(null);
  const [rewriteModalOpen, setRewriteModalOpen] = useState(false);
  const [isApplyingRewrite, setIsApplyingRewrite] = useState(false);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [dayVersions, setDayVersions] = useState<ItineraryVersionRecord[]>([]);
  const [restoringVersionId, setRestoringVersionId] = useState<string | null>(null);
  const [lastBackupVersion, setLastBackupVersion] = useState<ItineraryVersionRecord | null>(null);

  // Activity Selection & Trip Activation State
  const [selectedActivityIds, setSelectedActivityIds] = useState<Set<string>>(new Set());
  const [isUserConfirmed, setIsUserConfirmed] = useState(false);
  const [isStartingTrip, setIsStartingTrip] = useState(false);
  const [bestWishesModalOpen, setBestWishesModalOpen] = useState(false);

  // Initialize selected activity IDs when day changes or loads
  React.useEffect(() => {
    if (dayActivities.length > 0) {
      setSelectedActivityIds(
        new Set(dayActivities.filter((a) => a.selected !== false).map((a) => a.id))
      );
    }
  }, [currentDay?.id, dayActivities.length]);

  const toggleSelectActivity = (actId: string) => {
    setSelectedActivityIds((prev) => {
      const next = new Set(prev);
      if (next.has(actId)) {
        next.delete(actId);
      } else {
        next.add(actId);
      }
      return next;
    });
  };

  const selectAllActivities = () => {
    setSelectedActivityIds(new Set(dayActivities.map((a) => a.id)));
  };

  const deselectAllActivities = () => {
    setSelectedActivityIds(new Set());
  };

  const handleStartTrip = async () => {
    if (!trip) return;
    setIsStartingTrip(true);
    try {
      if (currentDay && dayActivities.length > 0) {
        for (const act of dayActivities) {
          const isSel = selectedActivityIds.has(act.id);
          if (act.selected !== isSel) {
            await updateActivity(currentDay.id, act.id, { selected: isSel });
          }
        }
      }
      await updateTrip(trip.id, { status: 'confirmed' });
      setBestWishesModalOpen(true);
    } finally {
      setIsStartingTrip(false);
    }
  };

  const handleRedirectToMyTrips = () => {
    setBestWishesModalOpen(false);
    navigate('/dashboard#my-trips');
  };

  // Tab view: 'schedule' | 'subdomains' | 'venues' | 'map' | 'budget' | 'checklist'
  const [activeTab, setActiveTab] = useState<'schedule' | 'subdomains' | 'venues' | 'map' | 'budget' | 'checklist'>('schedule');

  if (!trip) {
    return (
      <div className="max-w-4xl mx-auto py-16 px-4 text-center space-y-4">
        <p className="text-[#525252]">Trip not found or has been removed.</p>
        <button
          onClick={() => navigate('/dashboard')}
          className="px-4 py-2 rounded-xl bg-[#1E60FF] text-white font-bold text-xs"
        >
          Return to Dashboard
        </button>
      </div>
    );
  }

  // Activity reorder handlers
  const handleMoveUp = (index: number) => {
    if (index === 0 || !currentDay) return;
    const items = [...dayActivities];
    const temp = items[index];
    items[index] = items[index - 1];
    items[index - 1] = temp;
    reorderActivities(currentDay.id, items);
  };

  const handleMoveDown = (index: number) => {
    if (index === dayActivities.length - 1 || !currentDay) return;
    const items = [...dayActivities];
    const temp = items[index];
    items[index] = items[index + 1];
    items[index + 1] = temp;
    reorderActivities(currentDay.id, items);
  };

  const lockedStorageKey = (tripId: string, dayId: string) => `trippilot_locked_acts_${tripId}_${dayId}`;
  const currentLockedIds = currentDay
    ? lockedIdsByDay[currentDay.id] || (() => {
        try {
          const raw = localStorage.getItem(lockedStorageKey(trip?.id || '', currentDay.id));
          return raw ? (JSON.parse(raw) as string[]) : [];
        } catch {
          return [];
        }
      })()
    : [];

  const toggleLockActivity = (actId: string) => {
    if (!currentDay || !trip) return;
    const exists = currentLockedIds.includes(actId);
    const next = exists ? currentLockedIds.filter((i) => i !== actId) : [...currentLockedIds, actId];
    setLockedIdsByDay((prev) => ({ ...prev, [currentDay.id]: next }));
    try {
      localStorage.setItem(lockedStorageKey(trip.id, currentDay.id), JSON.stringify(next));
    } catch {
      // Ignore storage error
    }
  };

  const refreshDayVersions = async () => {
    if (!trip || !currentDay) return;
    const list = await listDayVersions(trip.id, currentDay.day_number);
    setDayVersions(list);
  };

  React.useEffect(() => {
    if (trip?.id && currentDay?.day_number) {
      refreshDayVersions();
      setLastBackupVersion(null);
    }
  }, [trip?.id, currentDay?.id]);

  const handleRegenerateDay = async () => {
    if (!currentDay) return;
    setActionError(null);
    if (!isAuthenticated) {
      setActionError({
        message: isDemoMode
          ? 'Demo Mode is local-only. Sign in with a real account to regenerate itinerary days with AI.'
          : 'Please sign in with your account to regenerate itinerary days.',
        authRequired: true,
      });
      return;
    }
    setIsRegenerating(true);
    try {
      // Always generate a preview first — never overwrite without traveler approval
      const preview = await previewRegenerateDay(currentDay.id, currentLockedIds);
      setRewritePreview(preview);
      setRewriteModalOpen(true);
    } catch (err: any) {
      setActionError({
        message: err?.message || 'Could not generate a rewrite preview for this day.',
        authRequired: err instanceof AuthenticationRequiredError,
      });
    } finally {
      setIsRegenerating(false);
    }
  };

  const handleConfirmApplyRewrite = async () => {
    if (!currentDay || !rewritePreview) return;
    setIsApplyingRewrite(true);
    try {
      const saved = await applyDayRewrite(
        currentDay.id,
        rewritePreview.proposedActivities,
        `Backup before applying Day ${currentDay.day_number} rewrite`,
        rewritePreview.theme,
        rewritePreview.summary
      );
      setLastBackupVersion(saved);
      setRewriteModalOpen(false);
      setRewritePreview(null);
      await refreshDayVersions();
    } catch (err: any) {
      setActionError({
        message: err?.message || 'Could not apply proposed changes.',
        authRequired: err instanceof AuthenticationRequiredError,
      });
    } finally {
      setIsApplyingRewrite(false);
    }
  };

  const handleRestoreVersion = async (version: ItineraryVersionRecord) => {
    if (!trip || !currentDay) return;
    setRestoringVersionId(version.id);
    try {
      const backup = await restoreDayVersion(trip.id, currentDay.id, currentDay.day_number, version);
      setLastBackupVersion(backup);
      setHistoryModalOpen(false);
      await refreshDayVersions();
    } catch (err: any) {
      setActionError({
        message: err?.message || 'Could not restore this snapshot.',
        authRequired: err instanceof AuthenticationRequiredError,
      });
    } finally {
      setRestoringVersionId(null);
    }
  };

  const handleValidateTrip = async () => {
    setActionError(null);
    if (!isAuthenticated) {
      setActionError({
        message: isDemoMode
          ? 'Demo Mode is local-only. Sign in with a real account to run backend trip validation.'
          : 'Please sign in with your account to validate this trip.',
        authRequired: true,
      });
      return;
    }
    setIsValidating(true);
    try {
      const res = await TripPilotAPI.validateTrip(trip.id, trip, dayActivities);
      setValidationScore(res.score);
    } catch (err: any) {
      setActionError({
        message: err?.message || 'Could not validate this trip.',
        authRequired: err instanceof AuthenticationRequiredError,
      });
    } finally {
      setIsValidating(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-8 bg-white">
      {/* Hero Header Banner (Selective Dark Section) */}
      <div className="relative rounded-3xl bg-[#171717] text-white overflow-hidden border border-neutral-800 shadow-xl">
        <div className="relative h-64 sm:h-80 w-full overflow-hidden">
          <img
            src={
              trip.cover_image_url ||
              'https://images.unsplash.com/photo-1503899036084-c55cdd92da26?auto=format&fit=crop&w=1200&q=80'
            }
            alt={trip.title}
            className="w-full h-full object-cover opacity-60"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black via-black/40 to-transparent" />

          {/* Action pills top right */}
          <div className="absolute top-4 right-4 flex flex-wrap items-center gap-2 z-10">
            <button
              onClick={() => setCollabModalOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/20 text-xs font-semibold text-white transition-colors"
            >
              <Users className="w-3.5 h-3.5" />
              <span>Share ({activeCollaborators.length})</span>
            </button>

            <button
              onClick={() => setPdfExportOpen(true)}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 backdrop-blur-md border border-white/20 text-xs font-semibold text-white transition-colors"
            >
              <FileDown className="w-3.5 h-3.5" />
              <span>Export PDF</span>
            </button>

            <button
              onClick={() => setChatDrawerOpen(true)}
              className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[#1E60FF] hover:bg-[#0052FF] text-xs font-bold text-white shadow-md transition-all active:scale-95"
            >
              <Sparkles className="w-3.5 h-3.5 text-white" />
              <span>AI Co-Pilot</span>
            </button>
          </div>

          {/* Bottom Title & Details */}
          <div className="absolute bottom-6 left-6 right-6 z-10 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="px-3 py-1 rounded-full text-xs font-bold bg-[#1E60FF] text-white shadow-sm">
                {trip.destination}
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-white/15 text-white backdrop-blur-sm border border-white/10">
                {trip.duration_days} Days Journey
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-white/15 text-white backdrop-blur-sm border border-white/10">
                Budget: {formatCurrency(trip.total_budget, trip.currency, true)}
              </span>
              <span className="px-3 py-1 rounded-full text-xs font-semibold bg-white/15 text-white backdrop-blur-sm border border-white/10 flex items-center gap-1">
                <Plane className="w-3 h-3 text-[#1E60FF]" />
                <span>
                  Flight: {flightEstimate?.cost === 0
                    ? `Local (${getCurrencySymbol(trip.currency)}0)`
                    : formatCurrency(flightEstimate?.cost || 0, trip.currency, true)}
                </span>
              </span>
              {trip.status === 'confirmed' ? (
                <span className="px-3 py-1 rounded-full text-xs font-bold bg-[#16A34A] text-white shadow-sm flex items-center gap-1.5">
                  <CheckCircle2 className="w-3 h-3 text-white" />
                  <span>Active Trip</span>
                </span>
              ) : (
                <span className="px-3 py-1 rounded-full text-xs font-bold bg-neutral-800 text-neutral-200 border border-neutral-700">
                  Review & Confirm
                </span>
              )}
            </div>

            <h1 className="text-2xl sm:text-4xl font-black text-white tracking-tight">
              {trip.title}
            </h1>

            <p className="text-xs sm:text-sm text-neutral-300 line-clamp-2 max-w-2xl leading-relaxed">
              {trip.description}
            </p>
          </div>
        </div>
      </div>

      {/* Main Navigation Tabs: Schedule, Interactive Map, Budget, Packing */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E5E7EB] pb-3">
        <div className="flex items-center gap-1 p-1 bg-[#F3F4F6] rounded-2xl text-xs font-bold border border-[#E5E7EB]">
          <button
            onClick={() => setActiveTab('schedule')}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl transition-all ${
              activeTab === 'schedule'
                ? 'bg-white text-[#171717] shadow-sm border border-[#E5E7EB]'
                : 'text-[#525252] hover:text-[#171717]'
            }`}
          >
            <Calendar className={`w-4 h-4 ${activeTab === 'schedule' ? 'text-[#1E60FF]' : ''}`} />
            <span>Day Schedule</span>
          </button>

          <button
            onClick={() => setActiveTab('subdomains')}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl transition-all ${
              activeTab === 'subdomains'
                ? 'bg-white text-[#171717] shadow-sm border border-[#E5E7EB]'
                : 'text-[#525252] hover:text-[#171717]'
            }`}
          >
            <Layers className={`w-4 h-4 ${activeTab === 'subdomains' ? 'text-[#1E60FF]' : ''}`} />
            <span>Sub-Domains (Hotels, Food, Sights)</span>
          </button>

          <button
            onClick={() => setActiveTab('venues')}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl transition-all ${
              activeTab === 'venues'
                ? 'bg-white text-[#171717] shadow-sm border border-[#E5E7EB]'
                : 'text-[#525252] hover:text-[#171717]'
            }`}
          >
            <Compass className={`w-4 h-4 ${activeTab === 'venues' ? 'text-[#1E60FF]' : ''}`} />
            <span>Select Venues (10+ per topic)</span>
          </button>

          <button
            onClick={() => setActiveTab('map')}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl transition-all ${
              activeTab === 'map'
                ? 'bg-white text-[#171717] shadow-sm border border-[#E5E7EB]'
                : 'text-[#525252] hover:text-[#171717]'
            }`}
          >
            <MapIcon className={`w-4 h-4 ${activeTab === 'map' ? 'text-[#1E60FF]' : ''}`} />
            <span>Interactive Map & Route</span>
          </button>

          <button
            onClick={() => setActiveTab('budget')}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl transition-all ${
              activeTab === 'budget'
                ? 'bg-white text-[#171717] shadow-sm border border-[#E5E7EB]'
                : 'text-[#525252] hover:text-[#171717]'
            }`}
          >
            <ChartIcon className={`w-4 h-4 ${activeTab === 'budget' ? 'text-[#1E60FF]' : ''}`} />
            <span>Budget Analytics</span>
          </button>

          <button
            onClick={() => setActiveTab('checklist')}
            className={`flex items-center gap-1.5 px-4 py-2 rounded-xl transition-all ${
              activeTab === 'checklist'
                ? 'bg-white text-[#171717] shadow-sm border border-[#E5E7EB]'
                : 'text-[#525252] hover:text-[#171717]'
            }`}
          >
            <Luggage className={`w-4 h-4 ${activeTab === 'checklist' ? 'text-[#1E60FF]' : ''}`} />
            <span>Packing Checklist</span>
          </button>
        </div>

        {/* Validation Score Badge */}
        <div className="flex items-center gap-2">
          <button
            onClick={handleValidateTrip}
            disabled={isValidating}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E5E7EB] bg-white hover:bg-[#F3F4F6] text-xs font-semibold text-[#171717] shadow-sm transition-colors"
          >
            {isValidating ? (
              <RefreshCw className="w-3.5 h-3.5 text-[#1E60FF] animate-spin" />
            ) : (
              <CheckCircle2 className="w-3.5 h-3.5 text-[#16A34A]" />
            )}
            <span>{isValidating ? 'Validating...' : `Validation Score: ${validationScore}%`}</span>
          </button>
        </div>
      </div>

      {actionError && (
        <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            <span className="font-medium">{actionError.message}</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {actionError.authRequired && (
              <button
                type="button"
                onClick={() => navigate('/auth')}
                className="px-3.5 py-1.5 rounded-xl bg-[#1E60FF] hover:bg-[#0052FF] text-white font-bold flex items-center gap-1.5 shadow-sm"
              >
                <LogIn className="w-3.5 h-3.5" />
                <span>Sign In</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setActionError(null)}
              className="p-1 text-amber-700 hover:text-amber-950"
              aria-label="Dismiss notice"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* SCHEDULE VIEW */}
      {activeTab === 'schedule' && (
        <div className="space-y-6">
          {/* Day Navigation Selector Strip */}
          <div className="flex items-center gap-2 overflow-x-auto pb-2">
            {days.map((day, idx) => (
              <button
                key={day.id}
                onClick={() => setSelectedDayIndex(idx)}
                className={`flex-1 min-w-[140px] p-3.5 rounded-2xl border text-left transition-all ${
                  selectedDayIndex === idx
                    ? 'bg-[#1E60FF] text-white border-[#1E60FF] shadow-sm ring-2 ring-blue-200'
                    : 'bg-white text-[#171717] border-[#E5E7EB] hover:border-neutral-300'
                }`}
              >
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className={`font-black ${selectedDayIndex === idx ? 'text-white' : 'text-[#171717]'}`}>
                    Day {day.day_number}
                  </span>
                  <span className={`text-[10px] ${selectedDayIndex === idx ? 'text-blue-100' : 'text-[#525252]'}`}>
                    {day.date}
                  </span>
                </div>
                <p className={`text-[11px] font-medium line-clamp-1 ${selectedDayIndex === idx ? 'text-white' : 'text-[#525252]'}`}>
                  {day.theme || `Day ${day.day_number} highlights`}
                </p>
              </button>
            ))}
          </div>

          {/* Current Day Header Card */}
          {currentDay && (
            <div className="p-5 rounded-2xl bg-white border border-[#E5E7EB] shadow-card flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h2 className="text-xl font-black text-[#171717]">
                    Day {currentDay.day_number}: {currentDay.theme}
                  </h2>
                </div>
                <p className="text-xs text-[#525252] leading-relaxed max-w-2xl">
                  {currentDay.summary}
                </p>
              </div>

              {/* Weather & Day Actions */}
              <div className="flex items-center gap-3 self-end md:self-auto shrink-0">
                {currentDay.weather_summary && (
                  <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-blue-50 border border-blue-200 text-blue-900 text-xs font-semibold">
                    <Sun className="w-4 h-4 text-[#1E60FF]" />
                    <span>{currentDay.weather_summary.temp_c}°C {currentDay.weather_summary.condition}</span>
                  </div>
                )}

                <button
                  onClick={() => {
                    refreshDayVersions();
                    setHistoryModalOpen(true);
                  }}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E5E7EB] bg-white hover:bg-[#F3F4F6] text-[#171717] text-xs font-semibold shadow-sm transition-colors"
                  title="View saved snapshots and restore a previous version of this day"
                >
                  <History className="w-3.5 h-3.5 text-[#1E60FF]" />
                  <span>History{dayVersions.length > 0 ? ` (${dayVersions.length})` : ''}</span>
                </button>

                <button
                  onClick={handleRegenerateDay}
                  disabled={isRegenerating}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E5E7EB] bg-white hover:bg-[#F3F4F6] text-[#171717] text-xs font-semibold shadow-sm transition-colors"
                  title="Preview alternative activities for this day (pinned stops stay untouched)"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-[#1E60FF] ${isRegenerating ? 'animate-spin' : ''}`} />
                  <span>{isRegenerating ? 'Previewing...' : 'Regenerate Day'}</span>
                </button>

                <button
                  onClick={() => {
                    setEditingActivity(null);
                    setEditModalOpen(true);
                  }}
                  className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1E60FF] hover:bg-[#0052FF] text-white text-xs font-bold shadow-sm transition-colors active:scale-95"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Activity</span>
                </button>
              </div>
            </div>
          )}

          {/* Flight Ticket Charges Estimation Card */}
          <div className="p-4 rounded-2xl bg-white border border-[#E5E7EB] shadow-card flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#171717] text-[#1E60FF] flex items-center justify-center shrink-0 shadow-sm">
                <Plane className="w-5 h-5 text-[#1E60FF]" />
              </div>
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-[#171717]">Flight & Long-Distance Fare Estimate:</span>
                  <span className="font-black text-[#171717] text-sm">
                    {flightEstimate?.cost === 0
                      ? `Local Traveling Only (${getCurrencySymbol(trip.currency)}0)`
                      : formatCurrency(flightEstimate?.cost || 0, trip.currency, true)}
                  </span>
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-blue-50 text-blue-800 font-bold border border-blue-200">
                    Live Rate
                  </span>
                </div>
                <p className="text-[11px] text-[#525252] mt-0.5">
                  {flightEstimate?.description || `Estimated round-trip airfare from ${trip.origin} to ${trip.destination}.`}
                  {flightEstimate?.airlines ? ` • Carrier: ${flightEstimate.airlines}` : ''}
                </p>
              </div>
            </div>
          </div>

          {/* Instant Undo Banner after a rewrite or restore */}
          {lastBackupVersion && (
            <div className="p-3.5 rounded-2xl bg-blue-50 border border-blue-200 text-blue-950 text-xs flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <History className="w-4 h-4 text-[#1E60FF] shrink-0" />
                <span>
                  Updated Day {currentDay?.day_number}. Previous plan saved as <strong>v{lastBackupVersion.versionNumber}</strong>.
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleRestoreVersion(lastBackupVersion)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#1E60FF] hover:bg-[#0052FF] text-white font-bold shadow-xs"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Undo (Restore v{lastBackupVersion.versionNumber})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setLastBackupVersion(null)}
                  className="p-1 text-blue-700 hover:text-blue-950"
                  aria-label="Dismiss undo banner"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Activity Selection Controls Toolbar */}
          {dayActivities.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-xl bg-[#F3F4F6] border border-[#E5E7EB] text-xs">
              <div className="flex items-center gap-2">
                <CheckSquare className="w-4 h-4 text-[#1E60FF]" />
                <span className="font-bold text-[#171717]">
                  Select Activities to Include ({selectedActivityIds.size}/{dayActivities.length})
                  {currentLockedIds.length > 0 && (
                    <span className="ml-2 inline-flex items-center gap-1 text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full text-[10px] font-bold">
                      <Lock className="w-3 h-3" />
                      {currentLockedIds.length} pinned
                    </span>
                  )}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={selectAllActivities}
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#F3F4F6] text-[#171717] font-bold text-[11px] border border-[#E5E7EB] shadow-sm transition-colors"
                >
                  Select All
                </button>
                <button
                  type="button"
                  onClick={deselectAllActivities}
                  className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#F3F4F6] text-[#171717] font-bold text-[11px] border border-[#E5E7EB] shadow-sm transition-colors"
                >
                  Deselect All
                </button>
              </div>
            </div>
          )}

          {/* Activity Cards List */}
          <div className="space-y-4">
            {dayActivities.length > 0 ? (
              dayActivities.map((act, index) => (
                <ActivityCard
                  key={act.id}
                  activity={act}
                  index={index}
                  totalActivities={dayActivities.length}
                  isSelected={selectedActivityIds.has(act.id)}
                  isLocked={currentLockedIds.includes(act.id)}
                  onToggleSelect={() => toggleSelectActivity(act.id)}
                  onToggleLock={() => toggleLockActivity(act.id)}
                  onEdit={(activity) => {
                    setEditingActivity(activity);
                    setEditModalOpen(true);
                  }}
                  onDelete={(activityId) => {
                    if (confirm(`Remove "${act.title}" from Day ${currentDay?.day_number}?`)) {
                      if (currentDay) deleteActivity(currentDay.id, activityId);
                    }
                  }}
                  onMoveUp={() => handleMoveUp(index)}
                  onMoveDown={() => handleMoveDown(index)}
                />
              ))
            ) : (
              <div className="p-12 text-center bg-white rounded-2xl border border-[#E5E7EB] space-y-3 shadow-card">
                <Compass className="w-8 h-8 text-neutral-400 mx-auto" />
                <h4 className="text-sm font-bold text-[#171717]">No Activities Scheduled for this Day</h4>
                <p className="text-xs text-[#525252]">
                  Click 'Add Activity' or use 'Regenerate Day' to automatically build a schedule with AI.
                </p>
                <button
                  onClick={() => {
                    setEditingActivity(null);
                    setEditModalOpen(true);
                  }}
                  className="px-4 py-2 rounded-xl bg-[#1E60FF] text-white text-xs font-bold"
                >
                  Add First Activity
                </button>
              </div>
            )}
          </div>

          {/* User Confirmation & Start Trip Section (Selective Dark Section) */}
          {trip.status === 'confirmed' || trip.status === 'completed' ? (
            <div className="p-6 rounded-3xl bg-[#171717] text-white border border-neutral-800 shadow-xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 text-xs font-bold border border-emerald-500/20 mb-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                    <span>Trip Active & Confirmed</span>
                  </div>
                  <h3 className="text-lg font-black text-white">Your Trip is Underway!</h3>
                  <p className="text-xs text-neutral-300 max-w-lg mt-0.5">
                    This itinerary has been accepted and locked with {selectedActivityIds.size} verified spot(s). Have an incredible journey!
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => navigate('/dashboard#my-trips')}
                    className="px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-white border border-white/20 text-xs font-bold inline-flex items-center gap-1.5 transition-all cursor-pointer"
                  >
                    <Luggage className="w-4 h-4 text-[#60A5FA]" />
                    <span>View in My Trips</span>
                  </button>
                  <span className="px-3.5 py-2 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 text-xs font-black inline-flex items-center gap-1.5">
                    <Rocket className="w-4 h-4 text-emerald-400" />
                    Active Journey
                  </span>
                </div>
              </div>
            </div>
          ) : (
            <div className="p-6 rounded-3xl bg-[#171717] text-white border border-neutral-800 shadow-xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-500/10 text-[#1E60FF] text-xs font-bold border border-blue-500/20 mb-2">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#1E60FF]" />
                    <span>Trip Ready for Acceptance</span>
                  </div>
                  <h3 className="text-lg font-black text-white">Accept & Start Your Trip</h3>
                  <p className="text-xs text-neutral-300 max-w-lg mt-0.5">
                    Select the places you love, check "Yes" to confirm this itinerary, and start your real-world journey!
                  </p>
                </div>

                {/* User Confirmation Toggle ("Say Yes") */}
                <label className="flex items-center gap-3 p-3.5 rounded-2xl bg-white/10 hover:bg-white/15 border border-white/20 cursor-pointer select-none transition-all">
                  <input
                    type="checkbox"
                    checked={isUserConfirmed}
                    onChange={(e) => setIsUserConfirmed(e.target.checked)}
                    className="w-5 h-5 rounded text-[#1E60FF] accent-[#1E60FF] cursor-pointer"
                  />
                  <div>
                    <span className="text-xs font-black text-white block">
                      Yes, I accept this plan!
                    </span>
                    <span className="text-[10px] text-neutral-300">
                      Confirm {selectedActivityIds.size} selected spot(s)
                    </span>
                  </div>
                </label>
              </div>

              {/* When user checks "Yes": The Start Trip button pops up */}
              {isUserConfirmed && (
                <div className="animate-in fade-in duration-300 pt-4 border-t border-neutral-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-center gap-2 text-xs text-neutral-200 font-semibold">
                    <Sparkles className="w-4 h-4 text-[#1E60FF] animate-pulse" />
                    <span>Plan accepted! All selected places are ready in your itinerary.</span>
                  </div>

                  <button
                    onClick={handleStartTrip}
                    disabled={isStartingTrip || selectedActivityIds.size === 0}
                    className="px-6 py-3 rounded-xl bg-[#1E60FF] hover:bg-[#0052FF] text-white font-black text-sm shadow-lg flex items-center justify-center gap-2 transition-all hover:scale-102 active:scale-95 disabled:opacity-50"
                  >
                    <Rocket className="w-4 h-4 text-white" />
                    <span>Start Trip (Accept & Activate)</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TRIP SUB-DOMAINS & BUDGET SELECTION VIEW */}
      {activeTab === 'subdomains' && (
        <TripSubDomainsSection
          trip={trip}
          days={days}
          currentDay={currentDay}
        />
      )}

      {/* CURATED VENUES & SELECTION VIEW */}
      {activeTab === 'venues' && (
        <CuratedVenuesSection
          trip={trip}
          days={days}
          currentDay={currentDay}
        />
      )}

      {/* MAP VIEW */}
      {activeTab === 'map' && (
        <ItineraryMap
          trip={trip}
          activities={dayActivities}
          selectedDayNumber={currentDay?.day_number || 1}
        />
      )}

      {/* BUDGET VIEW */}
      {activeTab === 'budget' && (
        <BudgetTracker trip={trip} expenses={activeExpenses} />
      )}

      {/* PACKING CHECKLIST VIEW */}
      {activeTab === 'checklist' && (
        <PackingChecklist items={activeChecklist} />
      )}

      {/* Activity Edit / Add Modal */}
      {currentDay && (
        <ActivityEditModal
          isOpen={editModalOpen}
          onClose={() => setEditModalOpen(false)}
          dayId={currentDay.id}
          initialActivity={editingActivity}
          onSave={(data) => {
            if (editingActivity) {
              updateActivity(currentDay.id, editingActivity.id, data);
            } else {
              addActivity(currentDay.id, {
                ...data,
                trip_id: trip.id,
                trip_day_id: currentDay.id,
                order_index: dayActivities.length,
                currency: trip.currency,
              } as any);
            }
          }}
        />
      )}

      {/* AI Assistant Chat Drawer */}
      <AIChatDrawer
        isOpen={chatDrawerOpen}
        onClose={() => setChatDrawerOpen(false)}
        trip={trip}
        currentDay={currentDay}
      />

      {/* Collaboration Modal */}
      <CollaborationModal
        isOpen={collabModalOpen}
        onClose={() => setCollabModalOpen(false)}
        trip={trip}
        collaborators={activeCollaborators}
      />

      {/* PDF Export View */}
      {pdfExportOpen && (
        <PDFExportView
          trip={trip}
          days={days}
          activitiesByDay={activeTripActivities}
          expenses={activeExpenses}
          onClose={() => setPdfExportOpen(false)}
        />
      )}

      {/* Best Wishes Animated Celebration Modal on Trip Confirmation */}
      <BestWishesModal
        isOpen={bestWishesModalOpen}
        destination={trip.destination}
        startDate={trip.start_date}
        endDate={trip.end_date}
        durationDays={trip.duration_days}
        activityCount={selectedActivityIds.size}
        onRedirect={handleRedirectToMyTrips}
        onClose={() => setBestWishesModalOpen(false)}
      />

      {/* Preview / Diff / Confirm Modal before regenerating a day */}
      <ItineraryRewriteModal
        isOpen={rewriteModalOpen}
        preview={rewritePreview}
        currency={trip.currency}
        isApplying={isApplyingRewrite}
        isRerolling={isRegenerating}
        onCancel={() => {
          setRewriteModalOpen(false);
          setRewritePreview(null);
        }}
        onReroll={handleRegenerateDay}
        onConfirmApply={handleConfirmApplyRewrite}
      />

      {/* Saved Version History & Restore Modal */}
      {currentDay && (
        <ItineraryHistoryModal
          isOpen={historyModalOpen}
          dayNumber={currentDay.day_number}
          versions={dayVersions}
          currency={trip.currency}
          restoringId={restoringVersionId}
          onClose={() => setHistoryModalOpen(false)}
          onRestore={handleRestoreVersion}
        />
      )}
    </div>
  );
};
