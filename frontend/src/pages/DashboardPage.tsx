import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { Lock, LogIn } from 'lucide-react';
import { useTrips } from '../context/TripContext';
import { useAuth } from '../context/AuthContext';
import { HeroBanner } from '../components/home/HeroBanner';
import { FeatureCards } from '../components/home/FeatureCards';
import { YourTripsSection } from '../components/home/YourTripsSection';
import { TripPilotChatWidget } from '../components/home/TripPilotChatWidget';
import { MonthStatsWidget } from '../components/home/MonthStatsWidget';
import { AIChatDrawer } from '../components/itinerary/AIChatDrawer';

export const DashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { trips, setActiveTripId } = useTrips();
  const { isDemoMode, isAuthenticated } = useAuth();
  const [isAIChatOpen, setIsAIChatOpen] = useState(false);
  const [chatPrompt, setChatPrompt] = useState<string | undefined>(undefined);

  // Smoothly scroll to My Trips / Your Trips when navigated with hash
  useEffect(() => {
    if (location.hash === '#my-trips' || location.hash === '#your-trips') {
      const scrollTarget = () => {
        const el = document.getElementById('my-trips') || document.getElementById('your-trips');
        if (el) {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      };
      // Allow slight delay for page components to render
      const timer = setTimeout(scrollTarget, 150);
      return () => clearTimeout(timer);
    }
  }, [location.hash]);

  const handleOpenTrip = (tripId: string) => {
    setActiveTripId(tripId);
    navigate(`/trip/${tripId}`);
  };

  const handleOpenAssistant = (prompt?: string) => {
    setChatPrompt(prompt);
    setIsAIChatOpen(true);
  };

  const activeTripForChat = trips[0] || null;

  return (
    <div className="space-y-6 select-none">
      {/* Demo Mode Distinction Banner */}
      {isDemoMode && !isAuthenticated && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
          <div className="flex items-start gap-2.5">
            <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Demo Mode Active — Local Preview Only</p>
              <p className="text-amber-800 mt-0.5">
                You are browsing sample itineraries in Demo Mode. Sign in with a real Supabase account to unlock Pilot AI Chat, Trip Generation, and cloud persistence.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/auth')}
            className="px-4 py-2 rounded-xl bg-[#1E60FF] hover:bg-[#0052FF] text-white font-bold flex items-center justify-center gap-1.5 shrink-0 shadow-sm transition-colors"
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>Sign In / Register</span>
          </button>
        </div>
      )}

      {/* 2-Column Desktop Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left & Center Column (8 cols): Hero Banner, 4 Feature Cards, Your Trips */}
        <div className="lg:col-span-8 space-y-5">
          {/* Hero Banner with static background image */}
          <HeroBanner onSearchSubmit={(query) => navigate(`/wizard?q=${encodeURIComponent(query)}`)} />

          {/* 4 Feature Cards row */}
          <FeatureCards />

          {/* "My Trips" / "Your Trips" section */}
          <div id="my-trips" className="scroll-mt-24">
            <YourTripsSection trips={trips} onOpenTrip={handleOpenTrip} />
          </div>
        </div>

        {/* Right Column (4 cols): TripPilot AI Assistant Widget & Monthly Stats */}
        <div className="lg:col-span-4 space-y-5">
          <TripPilotChatWidget onOpenAssistant={handleOpenAssistant} />
          <MonthStatsWidget
            tripsCount={trips.length}
            nightsCount={trips.reduce((acc, t) => acc + (t.duration_days || 0), 0)}
            totalSpend={trips.reduce((acc, t) => acc + (t.total_budget || 0), 0)}
          />
        </div>
      </div>

      {/* Interactive AI Chat Drawer */}
      <AIChatDrawer
        isOpen={isAIChatOpen}
        onClose={() => setIsAIChatOpen(false)}
        trip={activeTripForChat}
      />
    </div>
  );
};
