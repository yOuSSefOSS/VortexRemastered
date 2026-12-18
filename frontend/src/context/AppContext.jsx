import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { supabase, isSupabaseConfigured } from '../services/supabaseClient';
import {
  getOrCreateDeviceFingerprint,
  loadStoredSession,
  saveStoredSession,
  getTierCapabilities,
} from '../domain/accessControl';
import {
  registerGuestOrEventSession,
  pollDeviceSessionStatus,
  recordModuleProgress,
} from '../services/apiService';
import { STANDARD_AIRFOILS } from '../domain/nacaGeometry';

const AppContext = createContext(null);

function buildDefaultGuestSession(deviceFingerprint) {
  return {
    id: `guest_${deviceFingerprint.slice(0, 12)}`,
    display_name: 'Guest Student',
    device_fingerprint: deviceFingerprint,
    role: 'guest',
    access_tier: 'guest_restricted',
    audience_track: 'foundation',
    event_code: null,
    progress: {},
    quiz_scores: {},
    is_guest: true,
    is_initialized: false,
  };
}

function buildAuthenticatedSession(sbUser, profile, deviceFingerprint) {
  const hasProfile = Boolean(profile);
  const resolvedRole = hasProfile && profile.role ? profile.role : 'student';
  const isProfileAdmin = resolvedRole === 'admin' || resolvedRole === 'superadmin';
  const resolvedTier = hasProfile
    ? profile.access_tier || (isProfileAdmin ? 'vip_full' : 'guest_restricted')
    : 'guest_restricted';
  const resolvedTrack =
    resolvedTier === 'guest_restricted'
      ? 'foundation'
      : hasProfile && profile.audience_track
      ? profile.audience_track
      : 'engineering';

  return {
    id: sbUser.id,
    email: sbUser.email || null,
    display_name:
      (hasProfile && profile.display_name) ||
      sbUser.user_metadata?.full_name ||
      sbUser.email?.split('@')[0] ||
      'Student',
    device_fingerprint: deviceFingerprint,
    role: resolvedRole,
    account_type: hasProfile ? profile.account_type || null : null,
    access_tier: resolvedTier,
    audience_track: resolvedTrack,
    active_workspace_id: hasProfile ? profile.active_workspace_id || null : null,
    event_code: hasProfile ? profile.event_code || null : null,
    progress: {},
    quiz_scores: {},
    is_guest: false,
    is_initialized: true,
  };
}

export function AppProvider({ children }) {
  const deviceFingerprint = useMemo(() => getOrCreateDeviceFingerprint(), []);

  // Theme polarity: Default Orbital Dark mode (EnduroSat × ArcMarumo aesthetic)
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem('vg_theme_v3') || 'dark';
    } catch (_) {
      return 'dark';
    }
  });

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    try {
      localStorage.setItem('vg_theme_v3', theme);
    } catch (_) {}
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));
  }, []);

  // Verified Supabase authenticated user (non-anonymous); null for guests
  const [authUser, setAuthUser] = useState(null);
  const isAuthenticated = Boolean(authUser);
  const isAuthenticatedRef = useRef(false);
  const authUserRef = useRef(null);
  const authSeqRef = useRef(0);

  // Session & Identity State (Supports Registered User, Device-Bound Guest, and Live Event Participant)
  // Never trust role or tier from localStorage (for guests or logged-in users); default to guest_restricted/guest until confirmed by server.
  const [session, setSession] = useState(() => {
    const base = buildDefaultGuestSession(deviceFingerprint);
    const cached = loadStoredSession();
    if (cached && cached.is_guest !== false) {
      return {
        ...base,
        display_name: cached.display_name || base.display_name,
        event_code: cached.event_code || null,
        progress: cached.progress || {},
        quiz_scores: cached.quiz_scores || {},
        is_initialized: Boolean(cached.is_initialized),
      };
    }
    return base;
  });

  const [authLoading, setAuthLoading] = useState(true);

  // Audience depth mode ('foundation' for K-12/High School vs 'engineering' for University/Faculty)
  const [audienceTrack, setAudienceTrackState] = useState(() =>
    session?.access_tier === 'guest_restricted'
      ? 'foundation'
      : session?.audience_track || 'foundation'
  );

  // Shared Aerospace Environment & Active NACA Parameters
  const [altitudeMeters, setAltitudeMeters] = useState(0);
  const [windSpeedMs, setWindSpeedMs] = useState(70);
  const [units, setUnits] = useState('metric'); // 'metric' | 'imperial'
  const [activeShapeId, setActiveShapeId] = useState('naca2412');
  const [compareShapeId, setCompareShapeId] = useState('naca0012');
  const [activeAirfoil, setActiveAirfoil] = useState({
    camber: 2,
    maxCamberLoc: 4,
    thickness: 12,
    aoa: 4,
  });
  const [compareAirfoil, setCompareAirfoil] = useState({
    camber: 0,
    maxCamberLoc: 4,
    thickness: 12,
    aoa: 4,
  });
  const [flightConditions, setFlightConditions] = useState({
    altitudeMeters: 1500,
    airspeedMs: 75,
    chordMeters: 1.6,
  });
  const [customAirfoils, setCustomAirfoils] = useState(() => {
    try {
      const saved = localStorage.getItem('vg_custom_airfoils_v2');
      return saved ? JSON.parse(saved) : [];
    } catch (_) {
      return [];
    }
  });

  const addCustomAirfoil = useCallback((newShape) => {
    setCustomAirfoils((prev) => {
      const updated = [newShape, ...prev.filter((s) => s.id !== newShape.id)];
      try {
        localStorage.setItem('vg_custom_airfoils_v2', JSON.stringify(updated));
      } catch (_) {}
      return updated;
    });
    setActiveShapeId(newShape.id);
  }, []);

  const allAirfoils = useMemo(
    () => [...customAirfoils, ...STANDARD_AIRFOILS],
    [customAirfoils]
  );

  // Sync session changes to localStorage (guest sessions only; never persist role or access_tier)
  const updateSessionState = useCallback((nextSession) => {
    setSession((prev) => {
      const merged = { ...prev, ...nextSession, is_initialized: true };
      const effectiveTier = merged.access_tier || 'guest_restricted';
      if (effectiveTier === 'guest_restricted') {
        merged.audience_track = 'foundation';
      }
      if (merged.is_guest === false) {
        saveStoredSession(null);
      } else {
        const { access_tier: _ignoredTier, role: _ignoredRole, ...safeGuestCache } = merged;
        saveStoredSession(safeGuestCache);
      }
      if (merged.audience_track) {
        setAudienceTrackState(merged.audience_track);
      }
      return merged;
    });
  }, []);

  // Fetch authoritative profile for a verified Supabase user (missing profile -> guest_restricted)
  const fetchAndApplyProfile = useCallback(
    async (sbUser, expectedSeq = authSeqRef.current) => {
      if (!isSupabaseConfigured || !sbUser?.id) return null;
      try {
        const { data: profile, error } = await supabase
          .from('profiles')
          .select(
            'id, display_name, role, account_type, access_tier, audience_track, active_workspace_id, event_code'
          )
          .eq('id', sbUser.id)
          .maybeSingle();

        if (expectedSeq !== authSeqRef.current) return null;

        const nextSession = buildAuthenticatedSession(
          sbUser,
          error ? null : profile,
          deviceFingerprint
        );
        updateSessionState(nextSession);
        return nextSession;
      } catch (_) {
        if (expectedSeq !== authSeqRef.current) return null;
        const fallbackAuth = buildAuthenticatedSession(sbUser, null, deviceFingerprint);
        updateSessionState(fallbackAuth);
        return fallbackAuth;
      }
    },
    [deviceFingerprint, updateSessionState]
  );

  // Initialize session on mount AND subscribe to supabase.auth.onAuthStateChange.
  // Keeps authLoading = true until session is resolved AND (if logged in) profile is loaded.
  useEffect(() => {
    let mounted = true;

    async function bootstrapIdentity() {
      const seq = ++authSeqRef.current;
      try {
        if (isSupabaseConfigured) {
          const { data } = await supabase.auth.getSession();
          const sbUser = data?.session?.user;
          if (sbUser && !sbUser.is_anonymous) {
            isAuthenticatedRef.current = true;
            authUserRef.current = sbUser;
            if (mounted) {
              setAuthUser(sbUser);
            }
            await fetchAndApplyProfile(sbUser, seq);
            if (mounted && seq === authSeqRef.current) {
              setAuthLoading(false);
            }
            return;
          }
        }

        // Not logged in -> restore or re-register Device-Bound Guest Session
        isAuthenticatedRef.current = false;
        authUserRef.current = null;
        if (mounted) {
          setAuthUser(null);
        }

        const stored = loadStoredSession();
        if (stored?.is_initialized && stored.is_guest !== false) {
          try {
            const { session: remoteSession } = await pollDeviceSessionStatus(
              window.location.pathname
            );
            if (mounted && !isAuthenticatedRef.current && seq === authSeqRef.current && remoteSession) {
              updateSessionState({ ...remoteSession, is_guest: true });
            }
          } catch (_) {
            // Re-register cached guest session if backend restarted
            const { session: reRegistered } = await registerGuestOrEventSession({
              displayName: stored.display_name,
              eventCode: stored.event_code,
              audienceTrack: stored.audience_track,
              currentRoute: window.location.pathname,
            }).catch(() => ({}));
            if (mounted && !isAuthenticatedRef.current && seq === authSeqRef.current && reRegistered) {
              updateSessionState({ ...reRegistered, is_guest: true });
            }
          }
        }
      } finally {
        if (mounted && seq === authSeqRef.current) {
          setAuthLoading(false);
        }
      }
    }

    bootstrapIdentity();

    let authSubscription = null;
    if (isSupabaseConfigured) {
      const { data: listenerData } = supabase.auth.onAuthStateChange((event, sbSession) => {
        if (!mounted) return;
        // Initial session is resolved atomically by bootstrapIdentity() so authLoading
        // never clears before the profile finishes loading.
        if (event === 'INITIAL_SESSION') {
          return;
        }

        const sbUser = sbSession?.user;
        if (event === 'SIGNED_OUT' || !sbUser || sbUser.is_anonymous) {
          authSeqRef.current += 1;
          isAuthenticatedRef.current = false;
          authUserRef.current = null;
          setAuthUser(null);
          saveStoredSession(null);
          setSession(buildDefaultGuestSession(deviceFingerprint));
          setAudienceTrackState('foundation');
          setAuthLoading(false);
          return;
        }

        const isNewLogin = !isAuthenticatedRef.current || authUserRef.current?.id !== sbUser.id;
        const seq = ++authSeqRef.current;
        isAuthenticatedRef.current = true;
        authUserRef.current = sbUser;
        setAuthUser(sbUser);

        if (isNewLogin) {
          setAuthLoading(true);
        }

        // Defer Supabase query outside the synchronous auth callback to avoid auth-lock deadlocks
        setTimeout(async () => {
          await fetchAndApplyProfile(sbUser, seq);
          if (mounted && seq === authSeqRef.current) {
            setAuthLoading(false);
          }
        }, 0);
      });
      authSubscription = listenerData?.subscription || null;
    }

    return () => {
      mounted = false;
      if (authSubscription) {
        authSubscription.unsubscribe();
      }
    };
  }, [deviceFingerprint, fetchAndApplyProfile, updateSessionState]);

  // Logged-in User Realtime Subscription on public.profiles (UPDATE filtered by user id)
  // Refetches profile once upon reaching SUBSCRIBED (including after reconnects) and unsubscribes on logout.
  const authUserId = authUser?.id || null;
  useEffect(() => {
    if (!isSupabaseConfigured || !authUserId) {
      return undefined;
    }

    let active = true;
    const channel = supabase
      .channel(`profile_updates_${authUserId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'profiles',
          filter: `id=eq.${authUserId}`,
        },
        (payload) => {
          if (!active || !isAuthenticatedRef.current) return;
          const currentUser = authUserRef.current;
          if (payload?.new && currentUser?.id === authUserId) {
            updateSessionState(
              buildAuthenticatedSession(currentUser, payload.new, deviceFingerprint)
            );
          }
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED' && active && isAuthenticatedRef.current) {
          const currentUser = authUserRef.current;
          if (currentUser?.id === authUserId) {
            fetchAndApplyProfile(currentUser, authSeqRef.current);
          }
        }
      });

    return () => {
      active = false;
      supabase.removeChannel(channel);
    };
  }, [authUserId, deviceFingerprint, fetchAndApplyProfile, updateSessionState]);

  // Guest-Only Real-Time Override Listener (Supabase Realtime + 6s poll)
  // Never runs for logged-in users so guest polling/overrides cannot overwrite a logged-in user's role or tier.
  useEffect(() => {
    if (authLoading || isAuthenticated) {
      return undefined;
    }

    let active = true;
    let channel = null;

    if (isSupabaseConfigured) {
      channel = supabase
        .channel(`device_override_${deviceFingerprint}`)
        .on(
          'postgres_changes',
          {
            event: 'UPDATE',
            schema: 'public',
            table: 'device_guest_sessions',
            filter: `device_fingerprint=eq.${deviceFingerprint}`,
          },
          (payload) => {
            if (!active || isAuthenticatedRef.current) return;
            if (payload.new) {
              updateSessionState({ ...payload.new, is_guest: true });
            }
          }
        )
        .subscribe();
    }

    const interval = setInterval(async () => {
      if (!active || isAuthenticatedRef.current) return;
      try {
        const { session: fresh } = await pollDeviceSessionStatus(window.location.pathname);
        if (!active || isAuthenticatedRef.current) return;
        if (
          fresh &&
          (fresh.access_tier !== session.access_tier ||
            fresh.role !== session.role ||
            fresh.display_name !== session.display_name ||
            fresh.event_code !== session.event_code)
        ) {
          updateSessionState({ ...fresh, is_guest: true });
        }
      } catch (_) {}
    }, 6000);

    return () => {
      active = false;
      clearInterval(interval);
      if (channel && isSupabaseConfigured) {
        supabase.removeChannel(channel);
      }
    };
  }, [
    authLoading,
    isAuthenticated,
    deviceFingerprint,
    session.access_tier,
    session.role,
    session.display_name,
    session.event_code,
    updateSessionState,
  ]);

  // Start or update a Guest / Event Code session
  const enterAsGuestOrEvent = useCallback(
    async ({ displayName, eventCode = null, track = 'foundation' }) => {
      // Never let guest/device session registration overwrite a logged-in user's role or tier
      if (isAuthenticatedRef.current) {
        return { session, cohort: null };
      }

      const cleanName = String(displayName || 'Guest Student').trim() || 'Guest Student';
      const cleanCode = eventCode ? String(eventCode).trim().toUpperCase() : null;

      try {
        const { session: registered, cohort } = await registerGuestOrEventSession({
          displayName: cleanName,
          eventCode: cleanCode,
          audienceTrack: track,
          currentRoute: window.location.pathname,
        });
        if (isAuthenticatedRef.current) {
          return { session, cohort: null };
        }
        updateSessionState({ ...registered, is_guest: true });
        return { session: registered, cohort };
      } catch (err) {
        // Offline / local fallback if backend is not reachable:
        // never grant elevated access or roles for any code without server verification.
        if (cleanCode && err.status === 404) {
          throw err;
        }
        if (isAuthenticatedRef.current) {
          return { session, cohort: null };
        }
        const fallbackSession = {
          id: `guest_${deviceFingerprint.slice(0, 12)}`,
          display_name: cleanName,
          device_fingerprint: deviceFingerprint,
          role: 'guest',
          access_tier: 'guest_restricted',
          audience_track: 'foundation',
          event_code: null,
          progress: session.progress || {},
          quiz_scores: session.quiz_scores || {},
          is_guest: true,
        };
        updateSessionState(fallbackSession);
        return { session: fallbackSession, cohort: null };
      }
    },
    [deviceFingerprint, session, updateSessionState]
  );

  // Save module quiz completion & score
  const saveProgress = useCallback(
    async (moduleId, scorePct) => {
      const completed = scorePct >= 70;
      const nextProgress = {
        ...(session.progress || {}),
        [moduleId]: { completed, score: scorePct, updated_at: new Date().toISOString() },
      };
      const nextScores = {
        ...(session.quiz_scores || {}),
        [moduleId]: scorePct,
      };
      updateSessionState({ progress: nextProgress, quiz_scores: nextScores });

      try {
        await recordModuleProgress({
          moduleId,
          completed,
          score: scorePct,
          currentRoute: window.location.pathname,
        });
      } catch (_) {}
    },
    [session.progress, session.quiz_scores, updateSessionState]
  );

  const capabilities = useMemo(
    () => getTierCapabilities(session.access_tier, session.role),
    [session.access_tier, session.role]
  );

  const setAudienceTrack = useCallback(
    (nextTrack) => {
      if (nextTrack === 'engineering' && !capabilities.allowEngineeringDepth) {
        return false;
      }
      setAudienceTrackState(nextTrack);
      updateSessionState({ audience_track: nextTrack });
      return true;
    },
    [capabilities.allowEngineeringDepth, updateSessionState]
  );

  const signOut = useCallback(async () => {
    authSeqRef.current += 1;
    isAuthenticatedRef.current = false;
    authUserRef.current = null;
    setAuthUser(null);
    if (isSupabaseConfigured) {
      await supabase.auth.signOut().catch(() => {});
    }
    const resetGuest = buildDefaultGuestSession(deviceFingerprint);
    saveStoredSession(null);
    setSession(resetGuest);
    setAudienceTrackState('foundation');
    setAuthLoading(false);
  }, [deviceFingerprint]);

  const canAccessSubsystem = useCallback(
    (subsystemId) => {
      const allowed = capabilities.allowedHangarZones || [];
      return allowed.includes(subsystemId);
    },
    [capabilities.allowedHangarZones]
  );

  const canAccessCockpitStation = useCallback(
    (stationId) => {
      if (
        session.access_tier === 'vip_full' ||
        session.access_tier === 'event_cohort' ||
        session.access_tier === 'pro_student'
      ) {
        return true;
      }
      return stationId === 'aircraft';
    },
    [session.access_tier]
  );

  const startGuestSession = useCallback(
    async (name) => {
      return enterAsGuestOrEvent({
        displayName: name,
        eventCode: null,
        track: audienceTrack,
      });
    },
    [enterAsGuestOrEvent, audienceTrack]
  );

  const joinEventCohort = useCallback(
    async (name, code) => {
      const cleanCode = String(code || '').trim().toUpperCase();
      const track = cleanCode === 'VG-YOUTH' ? 'foundation' : 'engineering';
      return enterAsGuestOrEvent({
        displayName: name,
        eventCode: cleanCode,
        track,
      });
    },
    [enterAsGuestOrEvent]
  );

  const progressObj = useMemo(
    () => ({
      completedSubsystems: Object.keys(session.progress || {}).filter(
        (k) => session.progress[k]?.completed
      ),
      quizScores: session.quiz_scores || {},
    }),
    [session.progress, session.quiz_scores]
  );

  const value = useMemo(
    () => ({
      theme,
      toggleTheme,
      session,
      user: authUser,
      isAuthenticated,
      displayName: session.display_name || 'Guest Student',
      accessTier: session.access_tier || 'guest_restricted',
      role: session.role || 'guest',
      eventCode: session.event_code || null,
      authLoading,
      deviceFingerprint,
      capabilities,
      tierPolicy: capabilities,
      audienceTrack,
      setAudienceTrack,
      curriculumDepth: audienceTrack,
      setCurriculumDepth: setAudienceTrack,
      canAccessSubsystem,
      canAccessCockpitStation,
      enterAsGuestOrEvent,
      startGuestSession,
      joinEventCohort,
      updateSessionState,
      saveProgress,
      saveModuleProgress: saveProgress,
      progress: progressObj,
      signOut,
      altitudeMeters,
      setAltitudeMeters,
      windSpeedMs,
      setWindSpeedMs,
      units,
      setUnits,
      activeShapeId,
      setActiveShapeId,
      compareShapeId,
      setCompareShapeId,
      activeAirfoil,
      setActiveAirfoil,
      compareAirfoil,
      setCompareAirfoil,
      flightConditions,
      setFlightConditions,
      allAirfoils,
      customAirfoils,
      addCustomAirfoil,
    }),
    [
      theme,
      toggleTheme,
      session,
      authUser,
      isAuthenticated,
      authLoading,
      deviceFingerprint,
      capabilities,
      audienceTrack,
      setAudienceTrack,
      canAccessSubsystem,
      canAccessCockpitStation,
      enterAsGuestOrEvent,
      startGuestSession,
      joinEventCohort,
      updateSessionState,
      saveProgress,
      progressObj,
      signOut,
      altitudeMeters,
      windSpeedMs,
      units,
      activeShapeId,
      compareShapeId,
      activeAirfoil,
      compareAirfoil,
      flightConditions,
      allAirfoils,
      customAirfoils,
      addCustomAirfoil,
    ]
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside an AppProvider');
  }
  return ctx;
}
