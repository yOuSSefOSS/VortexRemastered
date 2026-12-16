-- ============================================================================
-- Migration 012: Seed Default Event Cohorts (VG-YOUTH & VG-UNI26)
-- Depends on: 008_unified_schema_and_rls.sql
-- Idempotent: safe to run on fresh or existing databases.
-- Does NOT insert VG-VIP01.
-- ============================================================================

INSERT INTO public.event_cohorts (
  code,
  title,
  audience_track,
  unlocked_tier,
  unlocked_modules,
  active
)
VALUES
  (
    'VG-YOUTH',
    'Pre-Aviation Youth Discovery Camp',
    'foundation',
    'event_cohort',
    '["fuselage","wings","airfoil","tail","engines"]'::jsonb,
    true
  ),
  (
    'VG-UNI26',
    'University Aerospace & Propulsion Workshop',
    'engineering',
    'pro_student',
    '["fuselage","wings","airfoil","tail","engines"]'::jsonb,
    true
  )
ON CONFLICT (code) DO UPDATE
SET
  title            = EXCLUDED.title,
  audience_track   = EXCLUDED.audience_track,
  unlocked_tier    = EXCLUDED.unlocked_tier,
  unlocked_modules = EXCLUDED.unlocked_modules,
  active           = EXCLUDED.active;
