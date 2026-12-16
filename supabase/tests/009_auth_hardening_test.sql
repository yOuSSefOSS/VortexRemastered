-- ============================================================================
-- Verification Test Suite for Migration 009 (Auth & RLS Hardening)
-- ============================================================================
-- Safe to run against a dev/staging Supabase DB or local Postgres instance:
-- everything is wrapped in BEGIN ... ROLLBACK so zero data is persisted.
-- Run as postgres (Supabase SQL Editor or psql). Each test reports PASS/FAIL
-- via RAISE NOTICE and in the final result table before ROLLBACK.
-- ============================================================================

BEGIN;

CREATE TEMP TABLE _auth_test_results (
  test_no   INT PRIMARY KEY,
  test_name TEXT NOT NULL,
  status    TEXT NOT NULL,
  detail    TEXT NOT NULL
) ON COMMIT DROP;

DO $$
DECLARE
  v_user_a      UUID := gen_random_uuid();
  v_user_b      UUID := gen_random_uuid();
  v_user_c      UUID := gen_random_uuid();
  v_ws_a        UUID;
  v_ws_b        UUID;
  v_academy_id  UUID;
  v_invite_code TEXT := 'TEST-ACAD-' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
  v_test_no     INT := 0;
  v_pass_count  INT := 0;
  v_fail_count  INT := 0;

  v_tier        TEXT;
  v_role        TEXT;
  v_plan        TEXT;
  v_name        TEXT;
  v_ws_check    UUID;
  v_count       INT;
  v_rows        INT;
  v_is_admin    BOOLEAN;
  v_admin_check BOOLEAN;
  v_claimed_id  UUID;
  v_acad_check  UUID;
  v_acct_check  TEXT;
  v_blocked     BOOLEAN;
  v_err_state   TEXT;
  v_err_msg     TEXT;
BEGIN
  -- ── Seed temporary auth.users (triggers handle_new_user) ─────────────────
  INSERT INTO auth.users (id, aud, role, email, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_user_a, 'authenticated', 'authenticated', 'test_a_' || v_user_a || '@example.com', '{"full_name":"User Alpha"}'::jsonb, now(), now()),
    (v_user_b, 'authenticated', 'authenticated', 'test_b_' || v_user_b || '@example.com', '{"full_name":"User Beta"}'::jsonb, now(), now()),
    (v_user_c, 'authenticated', 'authenticated', 'test_c_' || v_user_c || '@example.com', '{"full_name":"User Gamma"}'::jsonb, now(), now());

  SELECT active_workspace_id INTO v_ws_a FROM public.profiles WHERE id = v_user_a;
  SELECT active_workspace_id INTO v_ws_b FROM public.profiles WHERE id = v_user_b;

  INSERT INTO public.academies (name, owner_id)
  VALUES ('Test Flight Academy', v_user_a)
  RETURNING id INTO v_academy_id;

  INSERT INTO public.academy_invites (academy_id, code)
  VALUES (v_academy_id, v_invite_code);

  -- ── Test 1: New signup defaults (guest_restricted + free plan) ───────────
  v_test_no := v_test_no + 1;
  SELECT p.access_tier, p.role, w.plan
  INTO v_tier, v_role, v_plan
  FROM public.profiles p
  JOIN public.workspaces w ON w.id = p.active_workspace_id
  WHERE p.id = v_user_a;

  IF v_tier = 'guest_restricted' AND v_role = 'student' AND v_plan = 'free' THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'New signup defaults', 'PASS', 'access_tier=guest_restricted, role=student, plan=free');
    RAISE NOTICE '[PASS] #%: New signup defaults', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'New signup defaults', 'FAIL', format('got tier=%s role=%s plan=%s', v_tier, v_role, v_plan));
    RAISE NOTICE '[FAIL] #%: New signup defaults (got tier=% role=% plan=%)', v_test_no, v_tier, v_role, v_plan;
  END IF;

  -- ── Test 2: Authenticated user CANNOT change profiles.role ───────────────
  v_test_no := v_test_no + 1;
  v_blocked := false; v_err_state := ''; v_err_msg := '';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_a, 'role', 'authenticated')::text, true);
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_user_a;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_state = RETURNED_SQLSTATE, v_err_msg = MESSAGE_TEXT;
    v_blocked := (v_err_state = '42501');
  END;
  RESET ROLE;

  SELECT role INTO v_role FROM public.profiles WHERE id = v_user_a;
  IF v_blocked AND v_role = 'student' THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'User cannot change profiles.role', 'PASS', 'Blocked with 42501; role remained student');
    RAISE NOTICE '[PASS] #%: User cannot change profiles.role', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'User cannot change profiles.role', 'FAIL', format('blocked=%s state=%s role=%s msg=%s', v_blocked, v_err_state, v_role, v_err_msg));
    RAISE NOTICE '[FAIL] #%: User cannot change profiles.role', v_test_no;
  END IF;

  -- ── Test 3: Authenticated user CANNOT change profiles.access_tier ────────
  v_test_no := v_test_no + 1;
  v_blocked := false; v_err_state := ''; v_err_msg := '';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_a, 'role', 'authenticated')::text, true);
  BEGIN
    UPDATE public.profiles SET access_tier = 'vip_full' WHERE id = v_user_a;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_state = RETURNED_SQLSTATE, v_err_msg = MESSAGE_TEXT;
    v_blocked := (v_err_state = '42501');
  END;
  RESET ROLE;

  SELECT access_tier INTO v_tier FROM public.profiles WHERE id = v_user_a;
  IF v_blocked AND v_tier = 'guest_restricted' THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'User cannot change profiles.access_tier', 'PASS', 'Blocked with 42501; access_tier remained guest_restricted');
    RAISE NOTICE '[PASS] #%: User cannot change profiles.access_tier', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'User cannot change profiles.access_tier', 'FAIL', format('blocked=%s state=%s tier=%s msg=%s', v_blocked, v_err_state, v_tier, v_err_msg));
    RAISE NOTICE '[FAIL] #%: User cannot change profiles.access_tier', v_test_no;
  END IF;

  -- ── Test 4: Authenticated user CANNOT change account_type/academy_id/event_code
  v_test_no := v_test_no + 1;
  v_blocked := false; v_err_state := ''; v_err_msg := '';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_a, 'role', 'authenticated')::text, true);
  BEGIN
    UPDATE public.profiles
    SET account_type = 'superadmin', academy_id = v_academy_id, event_code = 'VG-VIP01'
    WHERE id = v_user_a;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_state = RETURNED_SQLSTATE, v_err_msg = MESSAGE_TEXT;
    v_blocked := (v_err_state = '42501');
  END;
  RESET ROLE;

  IF v_blocked THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'User cannot change account_type/academy_id/event_code', 'PASS', 'Blocked with 42501');
    RAISE NOTICE '[PASS] #%: User cannot change account_type/academy_id/event_code', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'User cannot change account_type/academy_id/event_code', 'FAIL', format('blocked=%s state=%s msg=%s', v_blocked, v_err_state, v_err_msg));
    RAISE NOTICE '[FAIL] #%: User cannot change account_type/academy_id/event_code', v_test_no;
  END IF;

  -- ── Test 5: Empty request.jwt.claims handled cleanly without JSON error ──
  v_test_no := v_test_no + 1;
  v_blocked := false; v_err_state := ''; v_err_msg := '';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', '', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  PERFORM set_config('request.jwt.claims', '', true);
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_user_a;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_state = RETURNED_SQLSTATE, v_err_msg = MESSAGE_TEXT;
    v_blocked := (v_err_state = '42501');
  END;
  RESET ROLE;

  IF v_blocked THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Empty request.jwt.claims handled safely', 'PASS', 'Blocked with 42501 (no JSON cast error)');
    RAISE NOTICE '[PASS] #%: Empty request.jwt.claims handled safely', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Empty request.jwt.claims handled safely', 'FAIL', format('state=%s msg=%s', v_err_state, v_err_msg));
    RAISE NOTICE '[FAIL] #%: Empty request.jwt.claims handled safely (state=% msg=%)', v_test_no, v_err_state, v_err_msg;
  END IF;

  -- ── Test 6 (Positive): Authenticated user CAN update display_name ────────
  -- Also includes unchanged role/access_tier to verify IS DISTINCT FROM behavior.
  v_test_no := v_test_no + 1;
  v_err_msg := '';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_a, 'role', 'authenticated')::text, true);
  BEGIN
    UPDATE public.profiles
    SET display_name = 'Captain Alpha',
        role = 'student',
        access_tier = 'guest_restricted'
    WHERE id = v_user_a;
  EXCEPTION WHEN OTHERS THEN
    v_err_msg := SQLERRM;
  END;
  RESET ROLE;

  SELECT display_name INTO v_name FROM public.profiles WHERE id = v_user_a;
  IF v_err_msg = '' AND v_name = 'Captain Alpha' THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Positive: user can update display_name', 'PASS', 'display_name updated to Captain Alpha');
    RAISE NOTICE '[PASS] #%: Positive: user can update display_name', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Positive: user can update display_name', 'FAIL', format('name=%s err=%s', v_name, v_err_msg));
    RAISE NOTICE '[FAIL] #%: Positive: user can update display_name', v_test_no;
  END IF;

  -- ── Test 7: Authenticated user CANNOT point active_workspace_id elsewhere ─
  v_test_no := v_test_no + 1;
  v_blocked := false; v_err_state := ''; v_err_msg := '';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_a, 'role', 'authenticated')::text, true);
  BEGIN
    UPDATE public.profiles SET active_workspace_id = v_ws_b WHERE id = v_user_a;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_state = RETURNED_SQLSTATE, v_err_msg = MESSAGE_TEXT;
    v_blocked := (v_err_state = '42501');
  END;
  RESET ROLE;

  SELECT active_workspace_id INTO v_ws_check FROM public.profiles WHERE id = v_user_a;
  IF v_blocked AND v_ws_check = v_ws_a THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'User cannot hijack active_workspace_id', 'PASS', 'Blocked with 42501; active_workspace_id unchanged');
    RAISE NOTICE '[PASS] #%: User cannot hijack active_workspace_id', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'User cannot hijack active_workspace_id', 'FAIL', format('blocked=%s state=%s ws=%s msg=%s', v_blocked, v_err_state, v_ws_check, v_err_msg));
    RAISE NOTICE '[FAIL] #%: User cannot hijack active_workspace_id', v_test_no;
  END IF;

  -- ── Test 8: Authenticated owner CANNOT change workspaces.plan or stripe_* ─
  v_test_no := v_test_no + 1;
  v_blocked := false; v_err_state := ''; v_err_msg := '';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_a, 'role', 'authenticated')::text, true);
  BEGIN
    UPDATE public.workspaces
    SET plan = 'enterprise', stripe_customer_id = 'cus_tampered'
    WHERE id = v_ws_a;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_state = RETURNED_SQLSTATE, v_err_msg = MESSAGE_TEXT;
    v_blocked := (v_err_state = '42501');
  END;
  RESET ROLE;

  SELECT plan INTO v_plan FROM public.workspaces WHERE id = v_ws_a;
  IF v_blocked AND v_plan = 'free' THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Owner cannot change workspaces.plan or stripe_*', 'PASS', 'Blocked with 42501; plan remained free');
    RAISE NOTICE '[PASS] #%: Owner cannot change workspaces.plan or stripe_*', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Owner cannot change workspaces.plan or stripe_*', 'FAIL', format('blocked=%s state=%s plan=%s msg=%s', v_blocked, v_err_state, v_plan, v_err_msg));
    RAISE NOTICE '[FAIL] #%: Owner cannot change workspaces.plan or stripe_*', v_test_no;
  END IF;

  -- ── Test 9 (Positive): Workspace owner CAN rename their workspace ────────
  v_test_no := v_test_no + 1;
  v_err_msg := '';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_a, 'role', 'authenticated')::text, true);
  BEGIN
    UPDATE public.workspaces SET name = 'Alpha Aero Lab' WHERE id = v_ws_a;
  EXCEPTION WHEN OTHERS THEN
    v_err_msg := SQLERRM;
  END;
  RESET ROLE;

  SELECT name INTO v_name FROM public.workspaces WHERE id = v_ws_a;
  IF v_err_msg = '' AND v_name = 'Alpha Aero Lab' THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Positive: owner can rename workspace', 'PASS', 'Workspace renamed to Alpha Aero Lab');
    RAISE NOTICE '[PASS] #%: Positive: owner can rename workspace', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Positive: owner can rename workspace', 'FAIL', format('name=%s err=%s', v_name, v_err_msg));
    RAISE NOTICE '[FAIL] #%: Positive: owner can rename workspace', v_test_no;
  END IF;

  -- ── Test 10 (Positive): service_role CAN update role, access_tier & plan ─
  v_test_no := v_test_no + 1;
  v_err_msg := '';

  SET LOCAL ROLE service_role;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}'::text, true);
  BEGIN
    UPDATE public.profiles
    SET role = 'admin', access_tier = 'vip_full'
    WHERE id = v_user_a;

    UPDATE public.workspaces
    SET plan = 'pro'
    WHERE id = v_ws_a;
  EXCEPTION WHEN OTHERS THEN
    v_err_msg := SQLERRM;
  END;
  RESET ROLE;

  SELECT role, access_tier INTO v_role, v_tier FROM public.profiles WHERE id = v_user_a;
  SELECT plan INTO v_plan FROM public.workspaces WHERE id = v_ws_a;

  IF v_err_msg = '' AND v_role = 'admin' AND v_tier = 'vip_full' AND v_plan = 'pro' THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Positive: service_role can change role, tier, and plan', 'PASS', 'Updated role=admin, access_tier=vip_full, plan=pro');
    RAISE NOTICE '[PASS] #%: Positive: service_role can change role, tier, and plan', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Positive: service_role can change role, tier, and plan', 'FAIL', format('role=%s tier=%s plan=%s err=%s', v_role, v_tier, v_plan, v_err_msg));
    RAISE NOTICE '[FAIL] #%: Positive: service_role can change role, tier, and plan', v_test_no;
  END IF;

  -- ── Test 11: is_admin() & admin SELECT on all profiles ───────────────────
  v_test_no := v_test_no + 1;

  -- user_b is a normal student -> should only see own profile
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_b::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_b, 'role', 'authenticated')::text, true);
  SELECT public.is_admin() INTO v_is_admin;
  SELECT count(*) INTO v_rows FROM public.profiles WHERE id IN (v_user_a, v_user_b, v_user_c);
  RESET ROLE;

  -- user_a was promoted to admin in Test 10 -> should see all 3 test profiles
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_a, 'role', 'authenticated')::text, true);
  SELECT public.is_admin() INTO v_admin_check;
  SELECT count(*) INTO v_count FROM public.profiles WHERE id IN (v_user_a, v_user_b, v_user_c);
  RESET ROLE;

  IF v_is_admin = false AND v_rows = 1 AND v_admin_check = true AND v_count = 3 THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'is_admin() & admin SELECT all profiles', 'PASS', 'Student saw 1 profile (is_admin=false); admin saw all 3 test profiles (is_admin=true)');
    RAISE NOTICE '[PASS] #%: is_admin() & admin SELECT all profiles', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'is_admin() & admin SELECT all profiles', 'FAIL', format('student_is_admin=%s student_rows=%s admin_is_admin=%s admin_rows=%s', v_is_admin, v_rows, v_admin_check, v_count));
    RAISE NOTICE '[FAIL] #%: is_admin() & admin SELECT all profiles', v_test_no;
  END IF;

  -- ── Test 12: authenticated CANNOT read simulation_cache ──────────────────
  v_test_no := v_test_no + 1;
  v_blocked := false; v_err_state := ''; v_err_msg := '';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_b::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_b, 'role', 'authenticated')::text, true);
  BEGIN
    PERFORM count(*) FROM public.simulation_cache;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_state = RETURNED_SQLSTATE, v_err_msg = MESSAGE_TEXT;
    v_blocked := (v_err_state = '42501');
  END;
  RESET ROLE;

  IF v_blocked THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'authenticated cannot access simulation_cache', 'PASS', 'Blocked with 42501 (permission denied)');
    RAISE NOTICE '[PASS] #%: authenticated cannot access simulation_cache', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'authenticated cannot access simulation_cache', 'FAIL', format('blocked=%s state=%s msg=%s', v_blocked, v_err_state, v_err_msg));
    RAISE NOTICE '[FAIL] #%: authenticated cannot access simulation_cache', v_test_no;
  END IF;

  -- ── Test 13: workspace admin cannot add or remove an owner (no recursion) ─
  v_test_no := v_test_no + 1;
  -- Make user_b an 'admin' of user_a's workspace
  INSERT INTO public.workspace_members (workspace_id, user_id, role)
  VALUES (v_ws_a, v_user_b, 'admin');

  v_blocked := false; v_err_state := ''; v_err_msg := '';
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_b::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_b, 'role', 'authenticated')::text, true);
  BEGIN
    INSERT INTO public.workspace_members (workspace_id, user_id, role)
    VALUES (v_ws_a, v_user_c, 'owner');
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_err_state = RETURNED_SQLSTATE, v_err_msg = MESSAGE_TEXT;
    v_blocked := (v_err_state = '42501');
  END;

  -- Attempt to delete owner user_a (RLS USING excludes role = 'owner' -> 0 rows deleted)
  DELETE FROM public.workspace_members WHERE workspace_id = v_ws_a AND user_id = v_user_a;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RESET ROLE;

  SELECT count(*) INTO v_count
  FROM public.workspace_members
  WHERE workspace_id = v_ws_a AND user_id = v_user_a AND role = 'owner';

  IF v_blocked AND v_rows = 0 AND v_count = 1 THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'workspace_members: admin cannot add/remove owner', 'PASS', 'Insert owner blocked (42501); delete owner affected 0 rows; no recursion');
    RAISE NOTICE '[PASS] #%: workspace_members: admin cannot add/remove owner', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'workspace_members: admin cannot add/remove owner', 'FAIL', format('insert_blocked=%s delete_rows=%s owner_exists=%s state=%s', v_blocked, v_rows, v_count, v_err_state));
    RAISE NOTICE '[FAIL] #%: workspace_members: admin cannot add/remove owner', v_test_no;
  END IF;

  -- ── Test 14: academy_invites direct UPDATE blocked & atomic claim RPC ────
  v_test_no := v_test_no + 1;
  v_blocked := false; v_claimed_id := NULL; v_err_msg := '';

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_b::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_b, 'role', 'authenticated')::text, true);

  -- Direct UPDATE should affect 0 rows (no UPDATE policy exists)
  UPDATE public.academy_invites SET code = 'HACKED' WHERE code = v_invite_code;
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  -- Atomic RPC should succeed once
  BEGIN
    v_claimed_id := public.claim_academy_invite(v_invite_code);
  EXCEPTION WHEN OTHERS THEN
    v_err_msg := SQLERRM;
  END;

  -- Second claim attempt must fail
  BEGIN
    PERFORM public.claim_academy_invite(v_invite_code);
  EXCEPTION WHEN OTHERS THEN
    v_blocked := true;
  END;
  RESET ROLE;

  SELECT academy_id, account_type INTO v_acad_check, v_acct_check
  FROM public.profiles
  WHERE id = v_user_b;

  IF v_rows = 0 AND v_err_msg = '' AND v_claimed_id = v_academy_id AND v_acad_check = v_academy_id AND v_acct_check = 'academy' AND v_blocked THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'academy_invites direct UPDATE blocked & atomic RPC', 'PASS', 'Direct UPDATE affected 0 rows; RPC claimed once, updated profile, rejected replay');
    RAISE NOTICE '[PASS] #%: academy_invites direct UPDATE blocked & atomic RPC', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'academy_invites direct UPDATE blocked & atomic RPC', 'FAIL', format('direct_rows=%s claimed=%s acad=%s acct=%s replay_blocked=%s err=%s', v_rows, v_claimed_id, v_acad_check, v_acct_check, v_blocked, v_err_msg));
    RAISE NOTICE '[FAIL] #%: academy_invites direct UPDATE blocked & atomic RPC', v_test_no;
  END IF;

  -- ── Test 15: account_type='superadmin' with role='student' is NOT admin ──
  v_test_no := v_test_no + 1;

  -- Set user_c to role='student' and legacy account_type='superadmin' via service_role
  SET LOCAL ROLE service_role;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}'::text, true);
  UPDATE public.profiles
  SET role = 'student', account_type = 'superadmin'
  WHERE id = v_user_c;
  RESET ROLE;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_c::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_c, 'role', 'authenticated')::text, true);
  SELECT public.is_admin() INTO v_is_admin;
  SELECT count(*) INTO v_rows FROM public.profiles WHERE id IN (v_user_a, v_user_b, v_user_c);
  RESET ROLE;

  -- Restore user_c's role and account_type
  SET LOCAL ROLE service_role;
  PERFORM set_config('request.jwt.claim.role', 'service_role', true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', '{"role":"service_role"}'::text, true);
  UPDATE public.profiles
  SET role = 'student', account_type = 'workspace'
  WHERE id = v_user_c;
  RESET ROLE;

  IF v_is_admin = false AND v_rows = 1 THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'role=student with account_type=superadmin is NOT admin', 'PASS', 'is_admin()=false; saw only own profile (1 row); restored user_c');
    RAISE NOTICE '[PASS] #%: role=student with account_type=superadmin is NOT admin', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'role=student with account_type=superadmin is NOT admin', 'FAIL', format('is_admin=%s visible_rows=%s', v_is_admin, v_rows));
    RAISE NOTICE '[FAIL] #%: role=student with account_type=superadmin is NOT admin', v_test_no;
  END IF;

  -- ── Test 16 (Positive): role='admin' profile still satisfies is_admin() ──
  v_test_no := v_test_no + 1;

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claim.role', 'authenticated', true);
  PERFORM set_config('request.jwt.claim.sub', v_user_a::text, true);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', v_user_a, 'role', 'authenticated')::text, true);
  SELECT public.is_admin() INTO v_admin_check;
  SELECT count(*) INTO v_count FROM public.profiles WHERE id IN (v_user_a, v_user_b, v_user_c);
  RESET ROLE;

  IF v_admin_check = true AND v_count = 3 THEN
    v_pass_count := v_pass_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Positive: role=admin profile still satisfies is_admin()', 'PASS', 'is_admin()=true; admin saw all 3 test profiles');
    RAISE NOTICE '[PASS] #%: Positive: role=admin profile still satisfies is_admin()', v_test_no;
  ELSE
    v_fail_count := v_fail_count + 1;
    INSERT INTO _auth_test_results VALUES (v_test_no, 'Positive: role=admin profile still satisfies is_admin()', 'FAIL', format('is_admin=%s visible_rows=%s', v_admin_check, v_count));
    RAISE NOTICE '[FAIL] #%: Positive: role=admin profile still satisfies is_admin()', v_test_no;
  END IF;

  RAISE NOTICE '============================================================';
  RAISE NOTICE 'AUTH HARDENING TEST SUMMARY: % PASSED, % FAILED', v_pass_count, v_fail_count;
  RAISE NOTICE '============================================================';
END;
$$;

SELECT test_no, test_name, status, detail
FROM _auth_test_results
ORDER BY test_no;

ROLLBACK;
