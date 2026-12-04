-- ============================================================================
-- Migration 010: Deactivate VG-VIP01 & Reset VG-VIP01 Guest Sessions
-- Idempotent: safe to run on fresh or existing databases.
-- Does NOT delete VG-VIP01 or downgrade sessions upgraded for other reasons.
-- ============================================================================

-- 1. Deactivate VG-VIP01 in event_cohorts without deleting the row
UPDATE public.event_cohorts
SET active = false
WHERE upper(code) = 'VG-VIP01';

-- 2. Reset device_guest_sessions that used VG-VIP01 (including vip_professor
--    sessions granted by VG-VIP01). Other upgraded sessions remain untouched.
UPDATE public.device_guest_sessions
SET
  role        = 'guest',
  access_tier = 'guest_restricted',
  event_code  = NULL
WHERE upper(COALESCE(event_code, '')) = 'VG-VIP01';

-- 3. Ensure no device guest session carries an admin role
--    (preserves access_tier for any non-VG-VIP01 admin-upgraded guests).
UPDATE public.device_guest_sessions
SET role = 'guest'
WHERE role IN ('admin', 'superadmin');
