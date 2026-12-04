-- ============================================================================
-- Migration 009: Auth & Row-Level Security Hardening
-- Depends on: 001 through 008 (including 006a_academy_prerequisites.sql)
-- Idempotent: safe to run on fresh or existing databases.
-- Does NOT modify existing user rows.
-- ============================================================================

-- ─── 1 & 2. HARDEN PROFILES PRIVILEGE ESCALATION & ACTIVE WORKSPACE GUARD ────
-- Recreate as SECURITY INVOKER so current_user reflects the actual caller
-- (e.g. 'authenticated' / 'anon'), NOT the function owner ('postgres').
-- Allows service_role and SQL Editor roles (postgres, supabase_admin).
-- Raises 42501 ONLY when a protected column value actually changes (IS DISTINCT FROM).
CREATE OR REPLACE FUNCTION public.prevent_profile_privilege_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  raw_jwt_role   TEXT;
  raw_jwt_claims TEXT;
  jwt_role       TEXT := '';
  is_privileged  BOOLEAN := false;
BEGIN
  raw_jwt_role   := NULLIF(BTRIM(COALESCE(current_setting('request.jwt.claim.role', true), '')), '');
  raw_jwt_claims := NULLIF(BTRIM(COALESCE(current_setting('request.jwt.claims', true), '')), '');

  IF raw_jwt_role IS NOT NULL THEN
    jwt_role := raw_jwt_role;
  ELSIF raw_jwt_claims IS NOT NULL THEN
    BEGIN
      jwt_role := COALESCE(raw_jwt_claims::jsonb ->> 'role', '');
    EXCEPTION WHEN invalid_text_representation THEN
      jwt_role := '';
    END;
  END IF;

  is_privileged := (jwt_role = 'service_role')
                OR (current_user IN ('postgres', 'supabase_admin', 'service_role'));

  IF NOT is_privileged THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.account_type IS DISTINCT FROM OLD.account_type
       OR NEW.access_tier IS DISTINCT FROM OLD.access_tier
       OR NEW.academy_id IS DISTINCT FROM OLD.academy_id
       OR NEW.event_code IS DISTINCT FROM OLD.event_code THEN
      RAISE EXCEPTION 'Insufficient privileges to modify protected profile fields'
        USING ERRCODE = '42501';
    END IF;

    IF NEW.active_workspace_id IS DISTINCT FROM OLD.active_workspace_id
       AND NEW.active_workspace_id IS NOT NULL THEN
      IF NOT EXISTS (
        SELECT 1
        FROM public.workspace_members wm
        WHERE wm.workspace_id = NEW.active_workspace_id
          AND wm.user_id = OLD.id
      ) THEN
        RAISE EXCEPTION 'active_workspace_id must reference a workspace the user belongs to'
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_profile_privilege_escalation ON public.profiles;
CREATE TRIGGER trg_prevent_profile_privilege_escalation
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_profile_privilege_escalation();

-- Enforce active_workspace_id membership at the RLS layer as well
DROP POLICY IF EXISTS "profiles_update_own" ON public.profiles;
CREATE POLICY "profiles_update_own"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = auth.uid())
  WITH CHECK (
    id = auth.uid()
    AND (
      active_workspace_id IS NULL
      OR active_workspace_id IN (SELECT public.user_workspace_ids())
    )
  );

-- ─── 3. SECURITY DEFINER is_admin() & ADMIN READ POLICIES ────────────────────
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
      AND (
        role IN ('admin', 'superadmin')
        OR account_type = 'superadmin'
      )
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;

DROP POLICY IF EXISTS "profiles_select_admin" ON public.profiles;
CREATE POLICY "profiles_select_admin"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS "academies_select_admin" ON public.academies;
CREATE POLICY "academies_select_admin"
  ON public.academies FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- ─── 4. NEW SIGNUPS DEFAULT TO guest_restricted & free WORKSPACE ─────────────
-- Changes defaults for future inserts only; existing user rows are untouched.
ALTER TABLE public.profiles
  ALTER COLUMN access_tier SET DEFAULT 'guest_restricted';

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  new_workspace_id UUID;
  resolved_name    TEXT;
BEGIN
  resolved_name := COALESCE(
    NEW.raw_user_meta_data->>'full_name',
    NULLIF(
      TRIM(
        COALESCE(NEW.raw_user_meta_data->>'first_name', '') || ' ' ||
        COALESCE(NEW.raw_user_meta_data->>'last_name', '')
      ),
      ''
    ),
    split_part(COALESCE(NEW.email, 'Student'), '@', 1)
  );

  INSERT INTO public.profiles (id, display_name, role, account_type, access_tier)
  VALUES (NEW.id, resolved_name, 'student', 'workspace', 'guest_restricted')
  ON CONFLICT (id) DO UPDATE
    SET display_name = COALESCE(public.profiles.display_name, EXCLUDED.display_name);

  INSERT INTO public.workspaces (name, owner_id, plan)
  VALUES (resolved_name || '''s Workspace', NEW.id, 'free')
  RETURNING id INTO new_workspace_id;

  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (new_workspace_id, NEW.id, 'owner')
  ON CONFLICT DO NOTHING;

  UPDATE public.profiles
  SET active_workspace_id = new_workspace_id
  WHERE id = NEW.id;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- ─── 5. LOCK DOWN simulation_cache (RLS + REVOKE CLIENT PRIVILEGES) ──────────
ALTER TABLE public.simulation_cache ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.simulation_cache FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.simulation_cache TO service_role;

-- ─── 6. PROTECT workspaces.plan & stripe_* BILLING COLUMNS ───────────────────
CREATE OR REPLACE FUNCTION public.prevent_workspace_billing_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  raw_jwt_role   TEXT;
  raw_jwt_claims TEXT;
  jwt_role       TEXT := '';
  is_privileged  BOOLEAN := false;
BEGIN
  raw_jwt_role   := NULLIF(BTRIM(COALESCE(current_setting('request.jwt.claim.role', true), '')), '');
  raw_jwt_claims := NULLIF(BTRIM(COALESCE(current_setting('request.jwt.claims', true), '')), '');

  IF raw_jwt_role IS NOT NULL THEN
    jwt_role := raw_jwt_role;
  ELSIF raw_jwt_claims IS NOT NULL THEN
    BEGIN
      jwt_role := COALESCE(raw_jwt_claims::jsonb ->> 'role', '');
    EXCEPTION WHEN invalid_text_representation THEN
      jwt_role := '';
    END;
  END IF;

  is_privileged := (jwt_role = 'service_role')
                OR (current_user IN ('postgres', 'supabase_admin', 'service_role'));

  IF NOT is_privileged THEN
    IF NEW.plan IS DISTINCT FROM OLD.plan
       OR NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id
       OR NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id THEN
      RAISE EXCEPTION 'Insufficient privileges to modify workspace billing fields'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_workspace_billing_tampering ON public.workspaces;
CREATE TRIGGER trg_prevent_workspace_billing_tampering
  BEFORE UPDATE ON public.workspaces
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_workspace_billing_tampering();

-- ─── 7. FIX workspace_members POLICIES (NO RECURSION, PROTECT OWNERS) ─────────
CREATE OR REPLACE FUNCTION public.workspace_member_role(target_workspace_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role
  FROM public.workspace_members
  WHERE workspace_id = target_workspace_id
    AND user_id = auth.uid()
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.workspace_member_role(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.workspace_member_role(UUID) TO authenticated, service_role;

DROP POLICY IF EXISTS "workspace_members_insert_admin" ON public.workspace_members;
CREATE POLICY "workspace_members_insert_admin"
  ON public.workspace_members FOR INSERT
  TO authenticated
  WITH CHECK (
    public.workspace_member_role(workspace_id) IN ('owner', 'admin')
    AND role IN ('admin', 'member')
  );

DROP POLICY IF EXISTS "workspace_members_delete_admin" ON public.workspace_members;
CREATE POLICY "workspace_members_delete_admin"
  ON public.workspace_members FOR DELETE
  TO authenticated
  USING (
    public.workspace_member_role(workspace_id) IN ('owner', 'admin')
    AND role <> 'owner'
  );

-- ─── 8. REPLACE UNSAFE academy_invites POLICIES & ADD ATOMIC CLAIM RPC ───────
DROP POLICY IF EXISTS "Academy admins can view invites" ON public.academy_invites;
DROP POLICY IF EXISTS "Academy admins can insert invites" ON public.academy_invites;
DROP POLICY IF EXISTS "Users can claim an invite" ON public.academy_invites;

CREATE POLICY "Academy admins can view invites"
  ON public.academy_invites FOR SELECT
  TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.profiles p
      WHERE p.id = auth.uid()
        AND p.role = 'academy_owner'
        AND p.academy_id = academy_invites.academy_id
    )
  );

CREATE POLICY "Academy admins can insert invites"
  ON public.academy_invites FOR INSERT
  TO authenticated
  WITH CHECK (
    used = false
    AND used_by IS NULL
    AND (
      public.is_admin()
      OR EXISTS (
        SELECT 1
        FROM public.profiles p
        WHERE p.id = auth.uid()
          AND p.role = 'academy_owner'
          AND p.academy_id = academy_invites.academy_id
      )
    )
  );

-- Atomic invite claiming RPC replaces open direct UPDATE policy
CREATE OR REPLACE FUNCTION public.claim_academy_invite(invite_code TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  caller_id         UUID := auth.uid();
  cleaned_code      TEXT := NULLIF(BTRIM(COALESCE(invite_code, '')), '');
  target_academy_id UUID;
BEGIN
  IF caller_id IS NULL THEN
    RAISE EXCEPTION 'Authentication required to claim an academy invite'
      USING ERRCODE = '42501';
  END IF;

  IF cleaned_code IS NULL THEN
    RAISE EXCEPTION 'Invite code is required'
      USING ERRCODE = '22023';
  END IF;

  UPDATE public.academy_invites
  SET used = true,
      used_by = caller_id
  WHERE code = cleaned_code
    AND used = false
  RETURNING academy_id INTO target_academy_id;

  IF target_academy_id IS NULL THEN
    RAISE EXCEPTION 'Invite code is invalid or has already been claimed'
      USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.profiles
  SET academy_id = target_academy_id,
      account_type = 'academy'
  WHERE id = caller_id;

  RETURN target_academy_id;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_academy_invite(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.claim_academy_invite(TEXT) TO authenticated;
