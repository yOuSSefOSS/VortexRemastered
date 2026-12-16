-- ============================================================================
-- Migration 011: Check Admin Privileges Strictly by profiles.role
-- Depends on: 009_auth_hardening.sql
-- Idempotent: safe to run on fresh or existing databases.
-- Does NOT modify existing user rows.
-- ============================================================================

-- Recreate public.is_admin() so it checks ONLY role IN ('admin', 'superadmin'),
-- removing the legacy account_type = 'superadmin' condition.
-- All admin RLS policies from 009 delegate to public.is_admin().
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles
    WHERE id = auth.uid()
      AND role IN ('admin', 'superadmin')
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;
