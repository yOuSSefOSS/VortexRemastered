-- ============================================================
-- Migration 006a: Academy Prerequisites (runs before 007)
-- Idempotent prerequisites required by 007_account_types.sql
-- and 008_unified_schema_and_rls.sql on an empty database.
-- ============================================================

-- 1. Create public.academies (minimal schema)
CREATE TABLE IF NOT EXISTS public.academies (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name       TEXT NOT NULL,
  owner_id   UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.academies IS
  'Educational institutions / academies linked to user profiles and academy_invites.';

-- 2. Enable Row Level Security on public.academies
ALTER TABLE public.academies ENABLE ROW LEVEL SECURITY;

-- 3. Add role and academy_id columns to public.profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS role       TEXT NOT NULL DEFAULT 'student',
  ADD COLUMN IF NOT EXISTS academy_id UUID REFERENCES public.academies(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_profiles_academy_id
  ON public.profiles (academy_id);

-- 4. Minimal safe SELECT policy for academy owners and members
DROP POLICY IF EXISTS "academies_select_member" ON public.academies;
CREATE POLICY "academies_select_member"
  ON public.academies FOR SELECT
  TO authenticated
  USING (
    owner_id = auth.uid()
    OR EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.academy_id = academies.id
    )
  );
