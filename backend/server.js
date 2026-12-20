if (process.env.NODE_ENV !== 'production') {
  try {
    require('dotenv').config();
  } catch (_) { }
}

const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const readline = require('readline');
const rateLimit = require('express-rate-limit');
const { createClient } = require('@supabase/supabase-js');
const WebSocket = require('ws');

const app = express();
const PORT = process.env.PORT || 5000;
const isProduction = process.env.NODE_ENV === 'production';

// ─── SECURITY & PROXY CONFIGURATION ─────────────────────────────────────────
const DEFAULT_IP_HASH_SALT = 'vortex-gen-salt';
const rawIpHashSalt = (process.env.IP_HASH_SALT || '').trim();
if (
  isProduction &&
  (!rawIpHashSalt ||
    rawIpHashSalt === DEFAULT_IP_HASH_SALT ||
    rawIpHashSalt.includes('replace_with') ||
    rawIpHashSalt.includes('placeholder') ||
    rawIpHashSalt.includes('your_'))
) {
  throw new Error(
    '[Vortex-Gen Backend] FATAL: IP_HASH_SALT must be set to a non-default secret in production.'
  );
}
const IP_HASH_SALT = rawIpHashSalt || DEFAULT_IP_HASH_SALT;

function parseTrustProxy(rawValue) {
  if (rawValue === undefined || rawValue === null) return false;
  const normalized = String(rawValue).trim();
  if (!normalized) return false;
  const lower = normalized.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off') return false;
  if (lower === 'true') return true;
  if (/^\d+$/.test(normalized)) return Number(normalized);
  return normalized;
}

app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY));

// ─── SUPABASE SERVICE CLIENT ────────────────────────────────────────────────
const supabaseUrl = process.env.SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const supabaseAnonKey = (process.env.SUPABASE_ANON_KEY || '').trim();
const isSupabaseConfigured =
  Boolean(supabaseUrl && supabaseServiceKey) &&
  !supabaseUrl.includes('placeholder') &&
  !supabaseUrl.includes('your_supabase') &&
  !supabaseServiceKey.includes('placeholder') &&
  !supabaseServiceKey.includes('your_supabase');
const isSupabaseAnonConfigured =
  Boolean(supabaseUrl && supabaseAnonKey) &&
  !supabaseUrl.includes('placeholder') &&
  !supabaseUrl.includes('your_supabase') &&
  !supabaseAnonKey.includes('placeholder') &&
  !supabaseAnonKey.includes('your_supabase');

const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false },
    realtime: { websocket: WebSocket, transport: WebSocket },
  })
  : null;

function createThrowawayAnonSupabaseClient() {
  if (!isSupabaseAnonConfigured) return null;
  return createClient(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

// ─── CORS & PAYLOAD LIMITS ──────────────────────────────────────────────────
const DEV_LOCALHOST_ORIGINS = [
  'http://localhost:5173',
  'http://localhost:4173',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:4173',
];

const rawAllowedOrigins = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

if (rawAllowedOrigins.includes('*')) {
  console.warn(
    '[Vortex-Gen Backend] WARNING: Wildcard "*" in ALLOWED_ORIGINS is ignored when credentials are enabled.'
  );
}

const configuredOrigins = rawAllowedOrigins.filter((o) => o !== '*');
const allowedOriginSet = new Set(
  isProduction ? configuredOrigins : [...configuredOrigins, ...DEV_LOCALHOST_ORIGINS]
);

if (isProduction && allowedOriginSet.size === 0) {
  console.warn(
    '[Vortex-Gen Backend] WARNING: ALLOWED_ORIGINS is empty in production; all cross-origin requests will be refused.'
  );
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) {
        return callback(null, true);
      }
      const normalizedOrigin = origin.trim().replace(/\/+$/, '');
      if (allowedOriginSet.has(normalizedOrigin)) {
        return callback(null, true);
      }
      const err = new Error('Origin not allowed by CORS policy.');
      err.statusCode = 403;
      err.isCorsError = true;
      return callback(err);
    },
    credentials: true,
  })
);

app.use((err, req, res, next) => {
  if (err && err.isCorsError) {
    return res.status(403).json({ error: err.message });
  }
  return next(err);
});

app.use(express.json({ limit: '256kb' }));

// ─── RATE LIMITERS ──────────────────────────────────────────────────────────
const rateLimitValidate = {
  xForwardedForHeader: false,
  forwardedHeader: false,
};

const analysisLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 90,
  standardHeaders: true,
  legacyHeaders: false,
  validate: rateLimitValidate,
  message: { error: 'Rate limit exceeded for aerodynamic solver. Please wait a moment.' },
});

const sessionLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  validate: rateLimitValidate,
  message: { error: 'Too many session requests from this address.' },
});

const statusLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  validate: rateLimitValidate,
  message: { error: 'Too many status requests. Please slow down.' },
});

const sessionStatusLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  validate: rateLimitValidate,
  message: { error: 'Too many session status requests from this address.' },
});

const eventsReadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  validate: rateLimitValidate,
  message: { error: 'Too many event listing requests. Please slow down.' },
});

const adminReadLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  validate: rateLimitValidate,
  message: { error: 'Too many admin requests. Please slow down.' },
});

const mutationLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  validate: rateLimitValidate,
  message: { error: 'Too many write requests. Please slow down.' },
});

const loginIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  validate: rateLimitValidate,
  message: { error: 'Too many failed login attempts from this network. Please try again later.' },
});

// ─── BOUNDED LOGIN ATTEMPT LOCKOUT STORE (PER EMAIL + IP PAIR) ──────────────
const LOGIN_LOCKOUT_MAX_ATTEMPTS = 5;
const parsedLoginLockoutWindowMs = Number.parseInt(
  process.env.LOGIN_LOCKOUT_WINDOW_MS || String(15 * 60 * 1000),
  10
);
const LOGIN_LOCKOUT_WINDOW_MS =
  Number.isFinite(parsedLoginLockoutWindowMs) && parsedLoginLockoutWindowMs > 0
    ? parsedLoginLockoutWindowMs
    : 15 * 60 * 1000;
const parsedMaxLoginAttemptEntries = Number.parseInt(
  process.env.MAX_LOGIN_ATTEMPT_ENTRIES || '5000',
  10
);
const MAX_LOGIN_ATTEMPT_ENTRIES =
  Number.isFinite(parsedMaxLoginAttemptEntries) && parsedMaxLoginAttemptEntries > 0
    ? parsedMaxLoginAttemptEntries
    : 5000;
const loginAttempts = new Map();

function hashLoginAttemptKey(normalizedEmail, req) {
  const rawIp = req.ip || req.socket?.remoteAddress || '0.0.0.0';
  return crypto
    .createHash('sha256')
    .update(`${normalizedEmail}|${rawIp}|${IP_HASH_SALT}`)
    .digest('hex');
}

function setLoginAttemptEntry(key, entry) {
  if (!key) return;
  if (loginAttempts.has(key)) {
    loginAttempts.delete(key);
  }
  loginAttempts.set(key, entry);
  while (loginAttempts.size > MAX_LOGIN_ATTEMPT_ENTRIES) {
    const oldestKey = loginAttempts.keys().next().value;
    loginAttempts.delete(oldestKey);
  }
}

function sendLockoutResponse(res, lockedUntil, now = Date.now()) {
  const retryAfterSeconds = Math.max(1, Math.ceil((lockedUntil - now) / 1000));
  const retryAfterMinutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
  res.set('Retry-After', String(retryAfterSeconds));
  return res.status(429).json({
    error: `Too many attempts. Try again in ${retryAfterMinutes} minute${
      retryAfterMinutes === 1 ? '' : 's'
    }.`,
  });
}

function isInvalidCredentialsError(err) {
  if (!err) return false;
  if (err.code === 'invalid_credentials') return true;
  const msg = String(err.message || '');
  return /invalid login credentials/i.test(msg);
}

function isEmailNotConfirmedError(err) {
  if (!err) return false;
  if (err.code === 'email_not_confirmed') return true;
  const msg = String(err.message || '');
  return /email not confirmed/i.test(msg);
}

function isUpstreamRateLimitError(err) {
  if (!err) return false;
  if (err.status === 429 || err.code === 'over_request_rate_limit') return true;
  const msg = String(err.message || '');
  return /rate limit/i.test(msg);
}

// ─── IN-MEMORY DEVICE & EVENT REGISTRY (FAST CACHE + LOCAL FALLBACK) ────────
// Synced with Supabase tables `device_guest_sessions` and `event_cohorts` when configured.
const parsedMaxDeviceSessions = Number.parseInt(process.env.MAX_DEVICE_SESSIONS || '5000', 10);
const MAX_DEVICE_SESSIONS =
  Number.isFinite(parsedMaxDeviceSessions) && parsedMaxDeviceSessions > 0
    ? parsedMaxDeviceSessions
    : 5000;
const deviceSessions = new Map();

function setDeviceSession(fingerprint, record) {
  if (!fingerprint) return;
  if (deviceSessions.has(fingerprint)) {
    deviceSessions.delete(fingerprint);
  }
  deviceSessions.set(fingerprint, record);
  while (deviceSessions.size > MAX_DEVICE_SESSIONS) {
    const oldestKey = deviceSessions.keys().next().value;
    deviceSessions.delete(oldestKey);
  }
}
const eventCohorts = new Map([
  [
    'VG-YOUTH',
    {
      code: 'VG-YOUTH',
      title: 'Pre-Aviation Youth Discovery Camp',
      audience_track: 'foundation',
      unlocked_tier: 'event_cohort',
      unlocked_modules: ['fuselage', 'wings', 'airfoil', 'tail', 'engines'],
      active: true,
      created_at: new Date().toISOString(),
    },
  ],
  [
    'VG-UNI26',
    {
      code: 'VG-UNI26',
      title: 'University Aerospace & Propulsion Workshop',
      audience_track: 'engineering',
      unlocked_tier: 'pro_student',
      unlocked_modules: ['fuselage', 'wings', 'airfoil', 'tail', 'engines'],
      active: true,
      created_at: new Date().toISOString(),
    },
  ],
]);

function hashIpAddress(req) {
  const rawIp = req.ip || req.socket?.remoteAddress || '0.0.0.0';
  return crypto.createHash('sha256').update(rawIp + IP_HASH_SALT).digest('hex').slice(0, 16);
}

// ─── PYTHON NEURALFOIL DAEMON WITH CORRELATION-ID IPC MAP ───────────────────
let pythonProcess = null;
let daemonRestartTimer = null;
const pendingRequests = new Map(); // requestId -> { resolve, reject, timer }

function rejectAllPending(reason) {
  for (const [, entry] of pendingRequests.entries()) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
  }
  pendingRequests.clear();
}

function startPythonDaemon() {
  if (pythonProcess && !pythonProcess.killed) return;

  try {
    const venvPython =
      process.platform === 'win32'
        ? path.join(__dirname, 'venv', 'Scripts', 'python.exe')
        : path.join(__dirname, 'venv', 'bin', 'python');
    const dockerVenvPython = '/opt/venv/bin/python';

    const pythonCmd = fs.existsSync(venvPython)
      ? venvPython
      : fs.existsSync(dockerVenvPython)
        ? dockerVenvPython
        : process.platform === 'win32'
          ? 'python'
          : 'python3';

    pythonProcess = spawn(pythonCmd, ['run_nf.py', '--daemon'], {
      cwd: __dirname,
    });

    const rl = readline.createInterface({
      input: pythonProcess.stdout,
      terminal: false,
    });

    rl.on('line', (line) => {
      try {
        const parsed = JSON.parse(line);
        const reqId = parsed.request_id;
        if (reqId && pendingRequests.has(reqId)) {
          const entry = pendingRequests.get(reqId);
          pendingRequests.delete(reqId);
          clearTimeout(entry.timer);
          entry.resolve(parsed);
        }
      } catch (err) {
        console.error('[Daemon] Invalid JSON from Python:', err.message);
      }
    });

    pythonProcess.stderr.on('data', (data) => {
      const msg = data.toString().trim();
      if (msg) console.error(`[Python]: ${msg}`);
    });

    pythonProcess.on('close', (code) => {
      console.warn(`[Daemon] Python process exited with code ${code}`);
      pythonProcess = null;
      rejectAllPending('Aerodynamic solver process restarted.');
      if (!daemonRestartTimer) {
        daemonRestartTimer = setTimeout(() => {
          daemonRestartTimer = null;
          startPythonDaemon();
        }, 2000);
      }
    });

    pythonProcess.on('error', (err) => {
      console.error(`[Daemon] Failed to spawn Python solver: ${err.message}`);
      pythonProcess = null;
      rejectAllPending('Aerodynamic solver unavailable.');
    });
  } catch (err) {
    console.error('[Daemon] Startup exception:', err.message);
    pythonProcess = null;
  }
}

startPythonDaemon();

function queryPythonDaemon(payload, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (!pythonProcess || pythonProcess.killed || !pythonProcess.stdin.writable) {
      startPythonDaemon();
      return reject(new Error('Python solver daemon is warming up.'));
    }

    const requestId = crypto.randomUUID();
    const timer = setTimeout(() => {
      pendingRequests.delete(requestId);
      reject(new Error('Aerodynamic solver timed out after 10s.'));
    }, timeoutMs);

    pendingRequests.set(requestId, { resolve, reject, timer });

    try {
      const message = JSON.stringify({ ...payload, request_id: requestId }) + '\n';
      pythonProcess.stdin.write(message);
    } catch (writeErr) {
      clearTimeout(timer);
      pendingRequests.delete(requestId);
      reject(writeErr);
    }
  });
}

// ─── UNIFIED AUTH & DEVICE SESSION MIDDLEWARE ───────────────────────────────
const ALLOWED_GUEST_ROLES = new Set(['guest', 'event_participant', 'vip_professor']);

function hasValidAdminOverrideKey(req) {
  const expected = process.env.ADMIN_OVERRIDE_KEY;
  const provided = req.headers['x-admin-key'];
  if (!expected || typeof provided !== 'string' || !provided) {
    return false;
  }
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

function sanitizePublicSession(session) {
  if (!session || typeof session !== 'object') return session;
  const { ip_hash, user_agent, ...safeSession } = session;
  return safeSession;
}

function isAdminCaller(caller) {
  if (!caller) return false;
  if (caller.auth_source === 'admin_override_key') return true;
  return (
    caller.auth_source === 'supabase_jwt' &&
    !caller.is_guest &&
    (caller.role === 'admin' || caller.role === 'superadmin')
  );
}

async function verifySupabaseBearerToken(token, deviceFingerprint = null) {
  if (!token || token.startsWith('vg_guest_') || !supabase) {
    return null;
  }
  const { data: authData, error } = await supabase.auth.getUser(token);
  if (error || !authData?.user) {
    return null;
  }

  const user = authData.user;
  const { data: profile, error: profileError } = await supabase
    .from('profiles')
    .select('id, display_name, role, account_type, access_tier, active_workspace_id, event_code')
    .eq('id', user.id)
    .maybeSingle();

  const hasProfile = !profileError && Boolean(profile);
  const resolvedRole = hasProfile && profile.role ? profile.role : 'student';
  const isProfileAdmin = resolvedRole === 'admin' || resolvedRole === 'superadmin';
  const resolvedTier = hasProfile
    ? profile.access_tier || (isProfileAdmin ? 'vip_full' : 'guest_restricted')
    : 'guest_restricted';

  return {
    id: user.id,
    email: user.email,
    display_name: (hasProfile && profile.display_name) || user.email?.split('@')[0] || 'Student',
    role: resolvedRole,
    account_type: hasProfile ? profile.account_type || null : null,
    access_tier: resolvedTier,
    workspace_id: hasProfile ? profile.active_workspace_id || null : null,
    is_guest: Boolean(user.is_anonymous),
    auth_source: 'supabase_jwt',
    device_fingerprint: deviceFingerprint || null,
  };
}

const resolveCallerMiddleware = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  const deviceFingerprint = req.headers['x-device-fingerprint'] || req.body?.device_fingerprint;

  // 1. If Authorization header is provided, strictly verify Bearer JWT (no guest fallback)
  if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
    if (!/^Bearer\s+/i.test(authHeader)) {
      return res.status(401).json({ error: 'Invalid authorization header format.' });
    }
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    const verifiedCaller = await verifySupabaseBearerToken(token, deviceFingerprint);
    if (!verifiedCaller) {
      return res.status(401).json({ error: 'Invalid or expired authentication token.' });
    }
    req.caller = verifiedCaller;
    return next();
  }

  // 2. Allow server-to-server ADMIN_OVERRIDE_KEY when no Bearer header was provided
  if (hasValidAdminOverrideKey(req)) {
    req.caller = {
      id: 'admin_override_key',
      display_name: 'Admin Override',
      role: 'superadmin',
      access_tier: 'vip_full',
      is_guest: false,
      auth_source: 'admin_override_key',
      device_fingerprint: deviceFingerprint || null,
    };
    return next();
  }

  // 3. Check registered Device-Bound Guest Session
  if (deviceFingerprint && deviceSessions.has(deviceFingerprint)) {
    const guest = deviceSessions.get(deviceFingerprint);
    guest.last_seen_at = new Date().toISOString();
    setDeviceSession(deviceFingerprint, guest);
    req.caller = {
      ...guest,
      is_guest: true,
      auth_source: 'device_guest',
    };
    return next();
  }

  // 4. If Supabase has a persistent record for this device fingerprint, hydrate it
  if (deviceFingerprint && supabase) {
    const { data: dbGuest } = await supabase
      .from('device_guest_sessions')
      .select('*')
      .eq('device_fingerprint', deviceFingerprint)
      .maybeSingle();

    if (dbGuest) {
      const hydrated = {
        ...dbGuest,
        is_guest: true,
        auth_source: 'device_guest',
      };
      setDeviceSession(deviceFingerprint, hydrated);
      req.caller = hydrated;
      return next();
    }
  }

  return res.status(401).json({
    error: 'Authentication or active guest session required.',
  });
};

const requireAdminMiddleware = (req, res, next) => {
  if (hasValidAdminOverrideKey(req) || isAdminCaller(req.caller)) {
    return next();
  }
  return res.status(403).json({ error: 'Administrator privileges required.' });
};

// ─── HEALTH & STATUS ────────────────────────────────────────────────────────
app.get('/api/status', statusLimiter, (req, res) => {
  res.json({
    status: 'ok',
    solver_ready: Boolean(pythonProcess && !pythonProcess.killed),
    timestamp: new Date().toISOString(),
  });
});

// ─── AUTH LOGIN WITH TEMPORARY PER-(EMAIL, IP) LOCKOUT ──────────────────────
app.post('/api/auth/login', loginIpLimiter, async (req, res) => {
  const { email, password } = req.body || {};

  if (
    typeof email !== 'string' ||
    typeof password !== 'string' ||
    email.trim().length === 0 ||
    email.trim().length > 254 ||
    password.length === 0 ||
    password.length > 1024
  ) {
    return res.status(400).json({ error: 'Valid email and password are required.' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  if (/\s/.test(normalizedEmail) || !normalizedEmail.includes('@')) {
    return res.status(400).json({ error: 'Valid email and password are required.' });
  }

  const authClient = createThrowawayAnonSupabaseClient();
  if (!authClient) {
    return res.status(503).json({ error: 'Authentication service is not configured.' });
  }

  const attemptKey = hashLoginAttemptKey(normalizedEmail, req);
  const now = Date.now();
  const existingEntry = loginAttempts.get(attemptKey);

  if (existingEntry) {
    if (existingEntry.lockedUntil) {
      if (now < existingEntry.lockedUntil) {
        return sendLockoutResponse(res, existingEntry.lockedUntil, now);
      }
      loginAttempts.delete(attemptKey);
    } else if (now >= existingEntry.windowExpiresAt) {
      loginAttempts.delete(attemptKey);
    }
  }

  try {
    const { data, error } = await authClient.auth.signInWithPassword({
      email: normalizedEmail,
      password,
    });

    if (error) {
      if (isEmailNotConfirmedError(error)) {
        return res.status(403).json({
          error: 'Please confirm your email address before signing in.',
        });
      }

      if (isUpstreamRateLimitError(error)) {
        return res.status(429).json({
          error: 'Too many authentication requests. Please try again shortly.',
        });
      }

      if (isInvalidCredentialsError(error)) {
        const failNow = Date.now();
        let current = loginAttempts.get(attemptKey);
        if (current) {
          if (current.lockedUntil) {
            if (failNow < current.lockedUntil) {
              return sendLockoutResponse(res, current.lockedUntil, failNow);
            }
            loginAttempts.delete(attemptKey);
            current = null;
          } else if (failNow >= current.windowExpiresAt) {
            loginAttempts.delete(attemptKey);
            current = null;
          }
        }

        const nextCount = (current ? current.count : 0) + 1;
        const windowExpiresAt = current
          ? current.windowExpiresAt
          : failNow + LOGIN_LOCKOUT_WINDOW_MS;
        const lockedUntil =
          nextCount >= LOGIN_LOCKOUT_MAX_ATTEMPTS
            ? failNow + LOGIN_LOCKOUT_WINDOW_MS
            : null;

        setLoginAttemptEntry(attemptKey, {
          count: nextCount,
          windowExpiresAt,
          lockedUntil,
        });

        if (lockedUntil) {
          console.warn(
            `[Auth Login Lockout] key=${attemptKey.slice(0, 12)} locked_until=${new Date(
              lockedUntil
            ).toISOString()}`
          );
          return sendLockoutResponse(res, lockedUntil, failNow);
        }

        return res.status(401).json({ error: 'Invalid email or password.' });
      }

      console.error(
        `[Auth Login Upstream Error] key=${attemptKey.slice(0, 12)} status=${
          error.status || 'unknown'
        } code=${error.code || 'unknown'}`
      );
      return res.status(503).json({
        error: 'Authentication service is temporarily unavailable. Please try again.',
      });
    }

    if (!data?.session?.access_token || !data?.session?.refresh_token) {
      console.error(`[Auth Login Error] key=${attemptKey.slice(0, 12)} missing session payload`);
      return res.status(503).json({
        error: 'Authentication service returned an incomplete session. Please try again.',
      });
    }

    loginAttempts.delete(attemptKey);

    return res.json({
      access_token: data.session.access_token,
      refresh_token: data.session.refresh_token,
      expires_in: data.session.expires_in,
      user: data.user
        ? {
            id: data.user.id,
            email: data.user.email,
          }
        : null,
    });
  } catch (err) {
    console.error(
      `[Auth Login Exception] key=${attemptKey.slice(0, 12)} name=${err?.name || 'Error'}`
    );
    return res.status(503).json({
      error: 'Authentication service is temporarily unavailable. Please try again.',
    });
  }
});

// ─── DEVICE-BOUND GUEST & EVENT CODE REGISTRATION ───────────────────────────
app.post('/api/session/register', sessionLimiter, async (req, res) => {
  try {
    const {
      display_name,
      device_fingerprint,
      event_code,
      audience_track,
      current_route,
    } = req.body || {};

    if (!device_fingerprint || typeof device_fingerprint !== 'string' || device_fingerprint.length < 8) {
      return res.status(400).json({ error: 'Valid device_fingerprint is required.' });
    }

    const cleanName = String(display_name || 'Guest Student').trim().slice(0, 60) || 'Guest Student';
    const cleanCode = event_code ? String(event_code).trim().toUpperCase() : null;
    const ipHash = hashIpAddress(req);
    const userAgent = String(req.headers['user-agent'] || '').slice(0, 180);

    let existing = deviceSessions.get(device_fingerprint);
    if (!existing && supabase) {
      const { data: dbGuest, error: lookupError } = await supabase
        .from('device_guest_sessions')
        .select('*')
        .eq('device_fingerprint', device_fingerprint)
        .maybeSingle();
      if (lookupError) {
        console.error('[Session Register Lookup Error]:', lookupError.message);
        return res.status(500).json({ error: 'Could not verify existing device session.' });
      }
      if (dbGuest) {
        existing = { ...dbGuest, is_guest: true };
        setDeviceSession(device_fingerprint, existing);
      }
    }
    let resolvedTier = existing?.access_tier || 'guest_restricted';
    let resolvedRole = ALLOWED_GUEST_ROLES.has(existing?.role) ? existing.role : 'guest';
    let resolvedTrack = audience_track || existing?.audience_track || 'foundation';
    let matchedCohort = null;

    if (cleanCode) {
      matchedCohort = eventCohorts.get(cleanCode) || null;
      if (supabase) {
        const { data: dbCohort } = await supabase
          .from('event_cohorts')
          .select('*')
          .eq('code', cleanCode)
          .maybeSingle();
        if (dbCohort) {
          matchedCohort = dbCohort;
          if (dbCohort.active) {
            eventCohorts.set(cleanCode, dbCohort);
          } else {
            eventCohorts.delete(cleanCode);
          }
        }
      }
      if (!matchedCohort || matchedCohort.active === false) {
        return res.status(404).json({ error: `Event code "${cleanCode}" was not found or is inactive.` });
      }
      resolvedTier = matchedCohort.unlocked_tier || 'event_cohort';
      resolvedTrack = matchedCohort.audience_track || resolvedTrack;
      if (resolvedTier === 'vip_full') {
        resolvedRole = 'vip_professor';
      } else if (resolvedRole === 'guest') {
        resolvedRole = 'event_participant';
      }
    }

    // Never allow guest or event-code registration to grant an admin role
    if (!ALLOWED_GUEST_ROLES.has(resolvedRole)) {
      resolvedRole = 'guest';
    }

    const now = new Date().toISOString();
    const sessionRecord = {
      id: existing?.id || `guest_${device_fingerprint.slice(0, 12)}`,
      display_name: cleanName,
      device_fingerprint,
      ip_hash: ipHash,
      user_agent: userAgent,
      role: resolvedRole,
      access_tier: resolvedTier,
      audience_track: resolvedTrack,
      event_code: cleanCode || existing?.event_code || null,
      current_route: current_route || existing?.current_route || '/explore',
      progress: existing?.progress || {},
      quiz_scores: existing?.quiz_scores || {},
      is_guest: true,
      created_at: existing?.created_at || now,
      last_seen_at: now,
    };

    if (supabase) {
      const { error: upsertError } = await supabase
        .from('device_guest_sessions')
        .upsert(
          {
            device_fingerprint: sessionRecord.device_fingerprint,
            display_name: sessionRecord.display_name,
            ip_hash: sessionRecord.ip_hash,
            user_agent: sessionRecord.user_agent,
            role: sessionRecord.role,
            access_tier: sessionRecord.access_tier,
            audience_track: sessionRecord.audience_track,
            event_code: sessionRecord.event_code,
            current_route: sessionRecord.current_route,
            progress: sessionRecord.progress,
            quiz_scores: sessionRecord.quiz_scores,
            last_seen_at: now,
          },
          { onConflict: 'device_fingerprint' }
        );
      if (upsertError) {
        console.error('[Session Register Upsert Error]:', upsertError.message);
        return res.status(500).json({ error: 'Failed to register session.' });
      }
    }

    setDeviceSession(device_fingerprint, sessionRecord);

    return res.json({
      session: sanitizePublicSession(sessionRecord),
      cohort: matchedCohort,
    });
  } catch (err) {
    console.error('[Session Register Error]:', err.message);
    return res.status(500).json({ error: 'Could not initialize session.' });
  }
});

// Poll or verify live session state (picks up Founder Admin overrides in real time)
app.get('/api/session/status', sessionStatusLimiter, async (req, res) => {
  const fp = req.headers['x-device-fingerprint'] || req.query.device_fingerprint;
  if (!fp) return res.status(400).json({ error: 'Missing device_fingerprint' });

  let session = deviceSessions.get(fp);
  if (supabase) {
    const { data: dbGuest } = await supabase
      .from('device_guest_sessions')
      .select('*')
      .eq('device_fingerprint', fp)
      .maybeSingle();
    if (dbGuest) {
      session = { ...(session || {}), ...dbGuest };
      setDeviceSession(fp, session);
    }
  }

  if (!session) {
    return res.status(404).json({ error: 'No session registered for this device.' });
  }

  session.last_seen_at = new Date().toISOString();
  if (req.query.route) {
    session.current_route = String(req.query.route).slice(0, 80);
  }
  setDeviceSession(fp, session);
  return res.json({ session: sanitizePublicSession(session) });
});

// Save progress / quiz score for Guest or Event participant
app.post('/api/session/progress', mutationLimiter, resolveCallerMiddleware, async (req, res) => {
  const { module_id, completed, score, current_route } = req.body || {};
  const fp = req.caller.device_fingerprint;

  if (fp && deviceSessions.has(fp)) {
    const record = deviceSessions.get(fp);
    if (module_id) {
      record.progress = {
        ...(record.progress || {}),
        [module_id]: {
          completed: Boolean(completed),
          score: typeof score === 'number' ? score : record.progress?.[module_id]?.score || 0,
          updated_at: new Date().toISOString(),
        },
      };
      if (typeof score === 'number') {
        record.quiz_scores = { ...(record.quiz_scores || {}), [module_id]: score };
      }
    }
    if (current_route) record.current_route = String(current_route).slice(0, 80);
    record.last_seen_at = new Date().toISOString();
    setDeviceSession(fp, record);

    if (supabase) {
      await supabase
        .from('device_guest_sessions')
        .update({
          progress: record.progress,
          quiz_scores: record.quiz_scores,
          current_route: record.current_route,
          last_seen_at: record.last_seen_at,
        })
        .eq('device_fingerprint', fp);
    }
    return res.json({ session: sanitizePublicSession(record) });
  }

  return res.json({ ok: true });
});

// ─── AERODYNAMIC SOLVER ENDPOINTS ───────────────────────────────────────────
app.post('/api/analyze', analysisLimiter, resolveCallerMiddleware, async (req, res) => {
  try {
    const result = await queryPythonDaemon(req.body, 10000);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    return res.json(result);
  } catch (err) {
    return res.status(503).json({ error: err.message || 'Solver unavailable.' });
  }
});

app.post('/api/analyze-batch', analysisLimiter, resolveCallerMiddleware, async (req, res) => {
  if (req.caller.access_tier === 'guest_restricted') {
    return res.status(403).json({
      error: 'Batch airfoil autotune requires an active Event Code, Pro Student, or VIP session.',
    });
  }

  const batch = req.body?.batch;
  if (!Array.isArray(batch) || batch.length === 0 || batch.length > 160) {
    return res.status(400).json({ error: 'batch must be an array of 1 to 160 airfoil candidates.' });
  }

  try {
    const result = await queryPythonDaemon({ batch }, 25000);
    if (result.error) {
      return res.status(400).json({ error: result.error });
    }
    return res.json(result);
  } catch (err) {
    return res.status(503).json({ error: err.message || 'Batch solver unavailable.' });
  }
});

// ─── FOUNDER / INSTRUCTOR LIVE OVERRIDE & EVENT HOSTING ENDPOINTS ───────────
app.get('/api/admin/sessions', adminReadLimiter, resolveCallerMiddleware, requireAdminMiddleware, async (req, res) => {
  const guests = Array.from(deviceSessions.values());
  let registeredProfiles = [];

  if (supabase) {
    const { data: dbGuests } = await supabase
      .from('device_guest_sessions')
      .select('*')
      .order('last_seen_at', { ascending: false })
      .limit(200);

    if (Array.isArray(dbGuests)) {
      for (const g of dbGuests) {
        if (!deviceSessions.has(g.device_fingerprint)) {
          setDeviceSession(g.device_fingerprint, g);
          guests.push(g);
        }
      }
    }

    const { data: profiles } = await supabase
      .from('profiles')
      .select('id, display_name, role, account_type, access_tier, event_code, created_at')
      .order('created_at', { ascending: false })
      .limit(200);

    if (Array.isArray(profiles)) {
      registeredProfiles = profiles;
    }
  }

  return res.json({
    guest_sessions: Array.from(deviceSessions.values()).sort(
      (a, b) => new Date(b.last_seen_at || 0) - new Date(a.last_seen_at || 0)
    ),
    registered_profiles: registeredProfiles,
    events: Array.from(eventCohorts.values()),
  });
});

app.post('/api/admin/override-access', mutationLimiter, resolveCallerMiddleware, requireAdminMiddleware, async (req, res) => {
  const { device_fingerprint, user_id, access_tier, role, audience_track, display_name } = req.body || {};

  const validTiers = ['guest_restricted', 'event_cohort', 'pro_student', 'vip_full'];
  const validProfileRoles = ['guest', 'event_participant', 'student', 'vip_professor', 'instructor', 'admin', 'superadmin'];
  const validGuestRoles = ['guest', 'event_participant', 'student', 'vip_professor', 'instructor'];

  if (access_tier && !validTiers.includes(access_tier)) {
    return res.status(400).json({ error: `Invalid access_tier. Must be one of: ${validTiers.join(', ')}` });
  }
  if (role && !validProfileRoles.includes(role)) {
    return res.status(400).json({ error: `Invalid role. Must be one of: ${validProfileRoles.join(', ')}` });
  }

  // 1. Override a Device-Bound Guest Session (instant unlock without registration)
  if (device_fingerprint) {
    if (role && !validGuestRoles.includes(role)) {
      return res.status(400).json({ error: 'Admin roles can only be assigned to registered user profiles.' });
    }
    let existingGuest = deviceSessions.get(device_fingerprint);
    if (!existingGuest && supabase) {
      const { data: dbGuest, error: lookupError } = await supabase
        .from('device_guest_sessions')
        .select('*')
        .eq('device_fingerprint', device_fingerprint)
        .maybeSingle();
      if (lookupError) {
        console.error('[Admin Override Guest Lookup Error]:', lookupError.message);
        return res.status(500).json({ error: 'Failed to load device session.' });
      }
      if (dbGuest) {
        existingGuest = { ...dbGuest, is_guest: true };
      }
    }

    const current = existingGuest
      ? { ...existingGuest }
      : {
        id: `guest_${device_fingerprint.slice(0, 12)}`,
        device_fingerprint,
        display_name: display_name || 'VIP Guest',
        access_tier: 'guest_restricted',
        role: 'guest',
        event_code: null,
        is_guest: true,
        created_at: new Date().toISOString(),
      };

    if (access_tier) {
      current.access_tier = access_tier;
      current.event_code = null;
      if (access_tier === 'guest_restricted') {
        current.audience_track = 'foundation';
      }
    }
    if (role) current.role = role;
    if (audience_track && current.access_tier !== 'guest_restricted') {
      current.audience_track = audience_track;
    }
    if (display_name) current.display_name = String(display_name).trim().slice(0, 60);
    current.overridden_at = new Date().toISOString();
    current.last_seen_at = new Date().toISOString();

    const resolvedAudienceTrack =
      current.access_tier === 'guest_restricted'
        ? 'foundation'
        : current.audience_track || 'engineering';
    current.audience_track = resolvedAudienceTrack;

    if (supabase) {
      const { error: upsertError } = await supabase
        .from('device_guest_sessions')
        .upsert(
          {
            device_fingerprint,
            display_name: current.display_name,
            access_tier: current.access_tier,
            role: current.role,
            audience_track: resolvedAudienceTrack,
            event_code: current.event_code ?? null,
            last_seen_at: current.last_seen_at,
          },
          { onConflict: 'device_fingerprint' }
        );
      if (upsertError) {
        console.error('[Admin Override Guest Upsert Error]:', upsertError.message);
        return res.status(500).json({ error: 'Failed to update session.' });
      }
    }

    setDeviceSession(device_fingerprint, current);

    return res.json({ success: true, updated_guest: current });
  }

  // 2. Override a Registered Supabase User Profile
  if (user_id && supabase) {
    const callerIsSuperadmin =
      hasValidAdminOverrideKey(req) || req.caller?.role === 'superadmin';
    const adminRoles = ['admin', 'superadmin'];

    const { data: targetProfile, error: targetError } = await supabase
      .from('profiles')
      .select('id, role, account_type')
      .eq('id', user_id)
      .maybeSingle();

    if (targetError) return res.status(500).json({ error: targetError.message });
    if (!targetProfile) return res.status(404).json({ error: 'Target user profile not found.' });

    if (role && req.caller?.id === user_id && role !== targetProfile.role) {
      return res.status(403).json({ error: 'You cannot change your own role.' });
    }

    const targetIsAdminProfile =
      adminRoles.includes(targetProfile.role) ||
      targetProfile.account_type === 'superadmin';

    if (targetIsAdminProfile && !callerIsSuperadmin) {
      return res.status(403).json({
        error: 'Only a superadmin or valid ADMIN_OVERRIDE_KEY may modify an admin or superadmin profile.',
      });
    }

    if (role && adminRoles.includes(role) && !callerIsSuperadmin) {
      return res.status(403).json({
        error: 'Only a superadmin or valid ADMIN_OVERRIDE_KEY may grant admin or superadmin roles.',
      });
    }

    const updates = {};
    if (access_tier) updates.access_tier = access_tier;
    if (role) updates.role = role;
    if (
      role &&
      role !== 'superadmin' &&
      (targetProfile.role === 'superadmin' || targetProfile.account_type === 'superadmin')
    ) {
      updates.account_type = 'workspace';
    }
    if (display_name) updates.display_name = String(display_name).trim().slice(0, 60);

    const { data, error } = await supabase
      .from('profiles')
      .update(updates)
      .eq('id', user_id)
      .select()
      .maybeSingle();

    if (error) return res.status(500).json({ error: error.message });
    return res.json({ success: true, updated_profile: data });
  }

  return res.status(400).json({ error: 'Provide either device_fingerprint or user_id.' });
});

app.get('/api/events', eventsReadLimiter, async (req, res) => {
  const authHeader = req.headers.authorization;
  let verifiedCaller = null;

  if (typeof authHeader === 'string' && authHeader.trim().length > 0) {
    if (!/^Bearer\s+/i.test(authHeader)) {
      return res.status(401).json({ error: 'Invalid authorization header format.' });
    }
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    verifiedCaller = await verifySupabaseBearerToken(token);
    if (!verifiedCaller) {
      return res.status(401).json({ error: 'Invalid or expired authentication token.' });
    }
  }

  const callerIsAdmin = hasValidAdminOverrideKey(req) || isAdminCaller(verifiedCaller);

  const list = Array.from(eventCohorts.values())
    .filter((ev) => callerIsAdmin || ev.active !== false)
    .map((ev) => {
      const publicCohort = {
        code: ev.code,
        title: ev.title,
        audience_track: ev.audience_track,
        unlocked_tier: ev.unlocked_tier,
        unlocked_modules: ev.unlocked_modules,
        active: ev.active,
        created_at: ev.created_at,
      };

      if (!callerIsAdmin) {
        return publicCohort;
      }

      const participants = Array.from(deviceSessions.values()).filter(
        (s) => s.event_code === ev.code
      );
      return {
        ...publicCohort,
        participant_count: participants.length,
        participants: participants.map((p) => ({
          display_name: p.display_name,
          device_fingerprint: p.device_fingerprint.slice(0, 10),
          access_tier: p.access_tier,
          quiz_scores: p.quiz_scores || {},
          last_seen_at: p.last_seen_at,
        })),
      };
    });

  return res.json({ events: list });
});

app.post('/api/events', mutationLimiter, resolveCallerMiddleware, requireAdminMiddleware, async (req, res) => {
  const { code, title, audience_track, unlocked_tier } = req.body || {};
  const cleanCode = String(code || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, '');

  if (!cleanCode || cleanCode.length < 3 || cleanCode.length > 16) {
    return res.status(400).json({ error: 'Event code must be 3–16 alphanumeric characters.' });
  }

  const cohort = {
    code: cleanCode,
    title: String(title || cleanCode).trim().slice(0, 100),
    audience_track: audience_track === 'engineering' ? 'engineering' : 'foundation',
    unlocked_tier: ['guest_restricted', 'event_cohort', 'pro_student', 'vip_full'].includes(unlocked_tier)
      ? unlocked_tier
      : 'event_cohort',
    unlocked_modules: ['fuselage', 'wings', 'airfoil', 'tail', 'engines'],
    active: true,
    created_at: new Date().toISOString(),
  };

  eventCohorts.set(cleanCode, cohort);

  if (supabase) {
    await supabase.from('event_cohorts').upsert(cohort, { onConflict: 'code' });
  }

  return res.json({ success: true, event: cohort });
});

app.listen(PORT, () => {
  console.log(`[Vortex-Gen Backend] Listening on port ${PORT}`);
});
