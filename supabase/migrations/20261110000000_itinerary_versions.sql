-- Migration: Add itinerary_versions table for snapshot history and rollback
-- Saves previous day schedules whenever a rewrite/regeneration or restore happens.

CREATE TABLE IF NOT EXISTS public.itinerary_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id UUID NOT NULL REFERENCES public.trips(id) ON DELETE CASCADE,
  trip_day_id UUID REFERENCES public.trip_days(id) ON DELETE SET NULL,
  day_number INTEGER NOT NULL CHECK (day_number > 0),
  version_number INTEGER NOT NULL CHECK (version_number > 0),
  reason TEXT NOT NULL DEFAULT 'Saved before rewrite',
  snapshot_json JSONB NOT NULL,
  created_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_itinerary_versions_trip_day
  ON public.itinerary_versions(trip_id, day_number, version_number DESC);

ALTER TABLE public.itinerary_versions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members can view itinerary versions" ON public.itinerary_versions;
CREATE POLICY "Members can view itinerary versions"
  ON public.itinerary_versions FOR SELECT
  TO authenticated
  USING (public.is_trip_member(trip_id, auth.uid()));

DROP POLICY IF EXISTS "Owners and editors can insert itinerary versions" ON public.itinerary_versions;
CREATE POLICY "Owners and editors can insert itinerary versions"
  ON public.itinerary_versions FOR INSERT
  TO authenticated
  WITH CHECK (public.is_trip_editor(trip_id, auth.uid()));

DROP POLICY IF EXISTS "Owners and editors can delete itinerary versions" ON public.itinerary_versions;
CREATE POLICY "Owners and editors can delete itinerary versions"
  ON public.itinerary_versions FOR DELETE
  TO authenticated
  USING (public.is_trip_editor(trip_id, auth.uid()));
