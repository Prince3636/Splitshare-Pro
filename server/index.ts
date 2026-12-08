import bcrypt from 'bcryptjs';
import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import mongoose, { Schema } from 'mongoose';
import { initializeApp, cert, applicationDefault, getApps } from 'firebase-admin/app';
import { getAuth, DecodedIdToken } from 'firebase-admin/auth';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Auto-load environment variables from .env
if (typeof (process as any).loadEnvFile === 'function') {
  try {
    (process as any).loadEnvFile();
  } catch {}
} else {
  try {
    const envPath = path.resolve(process.cwd(), '.env');
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, 'utf8');
      for (const line of content.split('\n')) {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
          const idx = trimmed.indexOf('=');
          if (idx !== -1) {
            const key = trimmed.slice(0, idx).trim();
            const val = trimmed.slice(idx + 1).trim();
            if (key && !process.env[key]) {
              process.env[key] = val.replace(/^["']|["']$/g, '');
            }
          }
        }
      }
    }
  } catch {}
}

const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'database.json');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Secure JWT Secret from environment (mandatory in production; never hardcode fallback)
const rawJwtSecret = process.env.JWT_SECRET;
const isWeakJwtSecret =
  !rawJwtSecret ||
  rawJwtSecret.includes('splitshare-prod-secret') ||
  rawJwtSecret.length < 16;

if (process.env.NODE_ENV === 'production' && isWeakJwtSecret) {
  throw new Error(
    'FATAL SECURITY ERROR: JWT_SECRET environment variable must be set (min 16 characters) in production.'
  );
}
const JWT_SECRET = !isWeakJwtSecret ? rawJwtSecret! : crypto.randomBytes(32).toString('hex');

// Initialize Firebase Admin SDK for server-side cryptographic ID token verification
let isFirebaseAdminReady = false;
try {
  if (getApps().length === 0) {
    const rawSa = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID;
    if (rawSa) {
      const jsonStr = rawSa.trim().startsWith('{')
        ? rawSa
        : Buffer.from(rawSa, 'base64').toString('utf8');
      const serviceAccount = JSON.parse(jsonStr);
      initializeApp({
        credential: cert(serviceAccount),
      });
      isFirebaseAdminReady = true;
    } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
      initializeApp({
        credential: applicationDefault(),
      });
      isFirebaseAdminReady = true;
    } else if (projectId) {
      initializeApp({ projectId });
      isFirebaseAdminReady = true;
    } else {
      console.warn(
        '⚠️ Firebase Admin SDK not configured (set FIREBASE_SERVICE_ACCOUNT_JSON or FIREBASE_PROJECT_ID). Federated login will fail closed.'
      );
    }
  } else {
    isFirebaseAdminReady = true;
  }
} catch (fbErr: any) {
  console.error('⚠️ Firebase Admin initialization failed (federated auth will fail closed):', fbErr?.message || fbErr);
}

// MongoDB Atlas Configuration & Flexible Auto-Sync
const MONGODB_URI = process.env.MONGODB_URI || '';
let isMongoConnected = false;

const MongoAccount = mongoose.model('Account', new Schema({}, { strict: false }));
const MongoGroup = mongoose.model('Group', new Schema({}, { strict: false }));
const MongoExpense = mongoose.model('Expense', new Schema({}, { strict: false }));
const MongoSettlement = mongoose.model('Settlement', new Schema({}, { strict: false }));
const MongoKittyContribution = mongoose.model('KittyContribution', new Schema({}, { strict: false }));
const MongoKittyExpense = mongoose.model('KittyExpense', new Schema({}, { strict: false }));
const MongoInvite = mongoose.model('Invite', new Schema({}, { strict: false }));
const MongoNotification = mongoose.model('Notification', new Schema({}, { strict: false }));
const MongoMessage = mongoose.model('ChatMessage', new Schema({}, { strict: false }));

const INITIAL_DATA = {
  accounts: [],
  groups: [],
  expenses: [],
  settlements: [],
  kittyContributions: [],
  kittyExpenses: [],
  invites: [],
  notifications: [],
  messages: [],
};

function loadDatabase() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const data = fs.readFileSync(DB_FILE, 'utf-8');
      return JSON.parse(data);
    }
  } catch (e) {
    console.error('Error loading database:', e);
  }
  return INITIAL_DATA;
}

let db = loadDatabase();
let isMongoSyncedOnce = false;
let mongoSyncChain: Promise<void> = Promise.resolve();

function writeLocalDatabaseFile() {
  const tmpFile = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), 'utf-8');
  fs.renameSync(tmpFile, DB_FILE);
}

async function syncMongoToMemory() {
  try {
    const [accounts, groups, expenses, settlements, kittyContributions, kittyExpenses, invites, notifications, messages] =
      await Promise.all([
        MongoAccount.find({}).lean(),
        MongoGroup.find({}).lean(),
        MongoExpense.find({}).lean(),
        MongoSettlement.find({}).lean(),
        MongoKittyContribution.find({}).lean(),
        MongoKittyExpense.find({}).lean(),
        MongoInvite.find({}).lean(),
        MongoNotification.find({}).lean(),
        MongoMessage.find({}).lean(),
      ]);

    db.accounts = accounts.map(({ _id, __v, ...rest }: any) => rest);
    db.groups = groups.map(({ _id, __v, ...rest }: any) => rest);
    db.expenses = expenses.map(({ _id, __v, ...rest }: any) => rest);
    db.settlements = settlements.map(({ _id, __v, ...rest }: any) => rest);
    db.kittyContributions = kittyContributions.map(({ _id, __v, ...rest }: any) => rest);
    db.kittyExpenses = kittyExpenses.map(({ _id, __v, ...rest }: any) => rest);
    db.invites = invites.map(({ _id, __v, ...rest }: any) => rest);
    db.notifications = notifications.map(({ _id, __v, ...rest }: any) => rest);
    db.messages = messages.map(({ _id, __v, ...rest }: any) => rest);
    isMongoSyncedOnce = true;

    console.log('🍃 Loaded database state from MongoDB Atlas.');
    try {
      writeLocalDatabaseFile();
    } catch (e) {
      console.error('Error writing local cache during Mongo hydrate:', e);
    }
    broadcastScopedState();
  } catch (err: any) {
    console.error('Error syncing from MongoDB:', err.message);
  }
}

let isDatabaseReady = !MONGODB_URI;
const dbReadyPromise: Promise<void> = MONGODB_URI
  ? mongoose
      .connect(MONGODB_URI, { serverSelectionTimeoutMS: 8000 })
      .then(async () => {
        isMongoConnected = true;
        console.log('🍃 MongoDB Atlas Connected Successfully!');
        await syncMongoToMemory();
        isDatabaseReady = true;
      })
      .catch((err) => {
        console.error('⚠️ MongoDB connection error, falling back to local database:', err.message);
        isDatabaseReady = true;
      })
  : Promise.resolve();

if (!MONGODB_URI) {
  console.log('ℹ️ Running on local database. Set MONGODB_URI in .env to connect MongoDB Atlas.');
}

async function syncMemoryToMongo() {
  if (!isMongoConnected || !isMongoSyncedOnce) return;

  const snapshot = {
    accounts: [...(db.accounts || [])],
    groups: [...(db.groups || [])],
    expenses: [...(db.expenses || [])],
    settlements: [...(db.settlements || [])],
    kittyContributions: [...(db.kittyContributions || [])],
    kittyExpenses: [...(db.kittyExpenses || [])],
    invites: [...(db.invites || [])],
    notifications: [...(db.notifications || [])],
    messages: [...(db.messages || [])],
  };

  const collections = [
    { model: MongoAccount, data: snapshot.accounts, key: 'id' },
    { model: MongoGroup, data: snapshot.groups, key: 'id' },
    { model: MongoExpense, data: snapshot.expenses, key: 'id' },
    { model: MongoSettlement, data: snapshot.settlements, key: 'id' },
    { model: MongoKittyContribution, data: snapshot.kittyContributions, key: 'id' },
    { model: MongoKittyExpense, data: snapshot.kittyExpenses, key: 'id' },
    { model: MongoInvite, data: snapshot.invites, key: 'id' },
    { model: MongoNotification, data: snapshot.notifications, key: 'id' },
    { model: MongoMessage, data: snapshot.messages, key: 'id' },
  ];

  for (const { model, data, key } of collections) {
    const activeIds = data.map((item: any) => item[key]).filter(Boolean);

    // Reconcile deletions in MongoDB so deleted groups/accounts never resurrect on restart
    if (activeIds.length === 0) {
      await (model as any).deleteMany({});
      continue;
    }

    await (model as any).deleteMany({ [key]: { $nin: activeIds } });

    const ops = data.map((item: any) => ({
      updateOne: {
        filter: { [key]: item[key] },
        update: { $set: item },
        upsert: true,
      },
    }));
    await (model as any).bulkWrite(ops);
  }
}

function saveDatabase() {
  try {
    writeLocalDatabaseFile();
  } catch (e) {
    console.error('Error saving database:', e);
  }

  if (isMongoConnected && isMongoSyncedOnce) {
    mongoSyncChain = mongoSyncChain
      .then(() => syncMemoryToMongo())
      .catch((err) => console.error('Error syncing to MongoDB:', err.message));
  }
}

// Sanitize account (remove password hash)
function sanitizeAccount(account: any) {
  if (!account) return account;
  const { password, ...safe } = account;
  return safe;
}

// Computes exact integer paise net balance for a user within a group (confirmed expenses + settlements)
function getUserNetPaiseInGroup(groupId: string, userId: string): number {
  let netPaise = 0;

  (db.expenses || [])
    .filter((e: any) => e.groupId === groupId && e.status === 'CONFIRMED')
    .forEach((e: any) => {
      if (e.paidById === userId) {
        netPaise += Math.round((Number(e.amount) || 0) * 100);
      }
      (e.splits || []).forEach((s: any) => {
        if (s.memberId === userId) {
          netPaise -= Math.round((Number(s.amount) || 0) * 100);
        }
      });
    });

  (db.settlements || [])
    .filter((s: any) => s.groupId === groupId && s.confirmed)
    .forEach((s: any) => {
      if (s.fromMemberId === userId) {
        netPaise += Math.round((Number(s.amount) || 0) * 100);
      }
      if (s.toMemberId === userId) {
        netPaise -= Math.round((Number(s.amount) || 0) * 100);
      }
    });

  return netPaise;
}

const ALLOWED_BASE64_IMAGE_REGEX = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const MAX_IMAGE_DATA_URL_LENGTH = 800 * 1024;

function validateBase64Image(
  raw: unknown,
  label: string = 'Image'
): { valid: boolean; value?: string; error?: string } {
  if (raw === undefined || raw === null || raw === '') {
    return { valid: true, value: undefined };
  }
  if (typeof raw !== 'string') {
    return { valid: false, error: `${label} must be a valid base64 image string.` };
  }
  if (raw.length > MAX_IMAGE_DATA_URL_LENGTH) {
    return { valid: false, error: `${label} is too large (max 600KB allowed).` };
  }
  if (!ALLOWED_BASE64_IMAGE_REGEX.test(raw)) {
    return {
      valid: false,
      error: `${label} must be a PNG, JPEG, WEBP, or GIF base64 image.`,
    };
  }
  return { valid: true, value: raw };
}

// Scoped state: Only return data that belongs to the user or groups user is in (Multi-Tenancy)
function getScopedStateForUser(userId: string, userEmail?: string) {
  const cleanEmail = (userEmail || '').toLowerCase();

  const userGroups = (db.groups || []).filter((g: any) =>
    g.members && g.members.some(
      (m: any) =>
        m.id === userId ||
        (cleanEmail && m.email && m.email.toLowerCase() === cleanEmail)
    )
  );

  const userGroupIds = new Set(userGroups.map((g: any) => g.id));

  const userExpenses = (db.expenses || []).filter((e: any) => userGroupIds.has(e.groupId));
  const userSettlements = (db.settlements || []).filter(
    (s: any) =>
      userGroupIds.has(s.groupId) || s.fromMemberId === userId || s.toMemberId === userId
  );
  const userKittyContr = (db.kittyContributions || []).filter((k: any) => userGroupIds.has(k.groupId));
  const userKittyExp = (db.kittyExpenses || []).filter((ke: any) => userGroupIds.has(ke.groupId));

  const userInvites = (db.invites || []).filter(
    (inv: any) =>
      cleanEmail && inv.invitedEmail && inv.invitedEmail.toLowerCase() === cleanEmail
  );

  const userNotifications = (db.notifications || []).filter(
    (n: any) =>
      n.recipientUserId === userId ||
      (cleanEmail && n.recipientEmail && n.recipientEmail.toLowerCase() === cleanEmail)
  );

  const userMessages = (db.messages || []).filter((m: any) => userGroupIds.has(m.groupId));

  // Return public sanitized profiles of members in user's groups
  const visibleMemberIds = new Set<string>();
  userGroups.forEach((g: any) => {
    (g.members || []).forEach((m: any) => visibleMemberIds.add(m.id));
  });

  const visibleAccounts = (db.accounts || [])
    .filter((a: any) => visibleMemberIds.has(a.id) || a.id === userId)
    .map(sanitizeAccount);

  return {
    accounts: visibleAccounts,
    groups: userGroups,
    expenses: userExpenses,
    settlements: userSettlements,
    kittyContributions: userKittyContr,
    kittyExpenses: userKittyExp,
    invites: userInvites,
    notifications: userNotifications,
    messages: userMessages,
  };
}

const app = express();

// Security Headers & Rate Limiting
app.use(
  helmet({
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
  })
);

// Hardened CORS policy: Strict exact-origin allowlist configured via environment variables
const defaultAllowedOrigins =
  process.env.NODE_ENV === 'production'
    ? [
        'https://split-share-puce.vercel.app',
        'capacitor://localhost',
        'ionic://localhost',
        'http://localhost',
        'https://localhost',
      ]
    : [
        'https://split-share-puce.vercel.app',
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        'capacitor://localhost',
        'ionic://localhost',
        'http://localhost',
        'https://localhost',
      ];

const envAllowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);

const allowedOrigins = Array.from(new Set([...defaultAllowedOrigins, ...envAllowedOrigins]));

app.use(
  cors({
    origin: (origin, callback) => {
      // Allow requests with no Origin header (native mobile apps, Capacitor webviews, server-to-server)
      if (!origin) return callback(null, true);
      const cleanOrigin = origin.replace(/\/$/, '');
      if (allowedOrigins.includes(cleanOrigin)) {
        return callback(null, true);
      }
      return callback(new Error('Blocked by SplitShare CORS policy'));
    },
    credentials: true,
  })
);

app.use(express.json({ limit: '2mb' })); // Reduced from 10MB to protect memory

// Global API rate limiter: max 300 requests per 15 minutes per IP
const globalApiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: { success: false, error: 'Too many requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});
app.use('/api/', globalApiLimiter);

// Ensure startup MongoDB hydration completes before serving API routes (prevents startup race condition)
app.use('/api/', async (req: Request, _res: Response, next: NextFunction) => {
  if (!isDatabaseReady && req.path !== '/health') {
    await dbReadyPromise;
  }
  next();
});

// Rate limiter for auth endpoints: max 30 requests per 15 minutes per IP
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: { success: false, error: 'Too many authentication attempts. Please try again after 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Authentication Middleware
export interface AuthenticatedRequest extends Request {
  user?: {
    id: string;
    email: string;
    username: string;
  };
}

function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Authentication token required.' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET) as any;
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ success: false, error: 'Unauthorized: Token is invalid or expired.' });
  }
}

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

interface AuthenticatedSocket extends WebSocket {
  userId?: string;
  userEmail?: string;
}

const WS_AUTH_TIMEOUT_MS = Number(process.env.WS_AUTH_TIMEOUT_MS) || 5000;

wss.on('connection', (ws: AuthenticatedSocket) => {
  const authTimer = setTimeout(() => {
    if (!ws.userId) {
      ws.close(4001, 'Authentication timeout');
    }
  }, WS_AUTH_TIMEOUT_MS);

  ws.on('close', () => {
    clearTimeout(authTimer);
  });

  ws.on('message', async (rawData) => {
    // Already authenticated: ignore further messages
    if (ws.userId) return;

    let msg: any;
    try {
      msg = JSON.parse(rawData.toString());
    } catch {
      clearTimeout(authTimer);
      ws.close(4001, 'Invalid auth payload');
      return;
    }

    if (msg?.type !== 'AUTH' || typeof msg?.token !== 'string' || !msg.token) {
      clearTimeout(authTimer);
      ws.close(4001, 'Authentication required');
      return;
    }

    try {
      const decoded = jwt.verify(msg.token, JWT_SECRET) as any;
      clearTimeout(authTimer);
      ws.userId = decoded.id;
      ws.userEmail = decoded.email;

      if (!isDatabaseReady) {
        await dbReadyPromise;
      }

      if (ws.readyState === WebSocket.OPEN) {
        ws.send(
          JSON.stringify({
            type: 'INIT_STATE',
            payload: getScopedStateForUser(ws.userId, ws.userEmail),
          })
        );
      }
    } catch {
      clearTimeout(authTimer);
      ws.close(4001, 'Unauthorized');
    }
  });
});

// Broadcast scoped update to each connected client individually
function broadcastScopedState() {
  wss.clients.forEach((client: any) => {
    if (client.readyState === WebSocket.OPEN && client.userId) {
      const scopedData = getScopedStateForUser(client.userId, client.userEmail);
      client.send(
        JSON.stringify({
          type: 'STATE_UPDATED',
          payload: scopedData,
          timestamp: new Date().toISOString(),
        })
      );
    }
  });
}

// --- REST API ENDPOINTS ---

// Health check endpoint (for monitoring, auto-recovery & Render free tier anti-sleep ping)
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    database: isMongoConnected ? 'mongodb-atlas' : 'local-json',
  });
});

// Scoped State Endpoint (Requires Auth)
app.get('/api/state', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const state = getScopedStateForUser(req.user!.id, req.user!.email);
  res.json({ success: true, data: state });
});

// Sign Up Endpoint (Generates JWT)
app.post('/api/auth/signup', authLimiter, async (req: Request, res: Response) => {
  try {
    const { email, password, name, upiId, avatar } = req.body;
    const cleanEmail = email?.trim().toLowerCase();
    const cleanName = name?.trim();

    if (!cleanEmail || !password || !cleanName) {
      return res.status(400).json({ success: false, error: 'Name, email, and password are required.' });
    }

    if (password.length < 6) {
      return res.status(400).json({ success: false, error: 'Password must be at least 6 characters.' });
    }

    if ((db.accounts || []).some((a: any) => a.email && a.email.toLowerCase() === cleanEmail)) {
      return res.status(400).json({ success: false, error: 'This email is already registered. Please sign in.' });
    }

    let baseUsername = req.body.username?.trim().toLowerCase() || cleanEmail.split('@')[0].replace(/[^a-zA-Z0-9_]/g, '');
    if (!baseUsername) baseUsername = 'user';
    let cleanUsername = baseUsername;
    let count = 1;
    while ((db.accounts || []).some((a: any) => a.username && a.username.toLowerCase() === cleanUsername)) {
      cleanUsername = `${baseUsername}_${Math.floor(Math.random() * 8999 + 1000)}`;
      count++;
      if (count > 10) break;
    }

    const hashedPassword = await bcrypt.hash(password, 10);
    const newUserId = 'u_' + crypto.randomUUID();

    const newAccount = {
      id: newUserId,
      username: cleanUsername,
      email: cleanEmail,
      password: hashedPassword,
      name: cleanName,
      avatar: avatar || '😎',
      upiId: upiId?.trim() || undefined,
      phone: req.body.phone?.trim() || undefined,
      upiAccounts: upiId?.trim()
        ? [
            {
              id: 'upi_' + crypto.randomUUID(),
              label: 'Primary UPI',
              upiId: upiId.trim(),
              isDefault: true,
              createdAt: new Date().toISOString(),
            },
          ]
        : [],
      createdAt: new Date().toISOString(),
    };

    db.accounts.push(newAccount);
    saveDatabase();
    broadcastScopedState();

    const token = jwt.sign(
      { id: newAccount.id, email: newAccount.email, username: newAccount.username },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.json({ success: true, token, account: sanitizeAccount(newAccount) });
  } catch (err: any) {
    console.error('Signup error:', err);
    res.status(500).json({ success: false, error: 'Service is temporarily busy. Please try signing up again in a moment.' });
  }
});

// Sign In Endpoint (Email & Password Login)
app.post('/api/auth/signin', authLimiter, async (req: Request, res: Response) => {
  try {
    const { email, identifier, password } = req.body;
    const loginEmail = (email || identifier)?.trim().toLowerCase();
    if (!loginEmail || !password) {
      return res.status(400).json({ success: false, error: 'Email and password are required.' });
    }

    const found = (db.accounts || []).find(
      (a: any) =>
        (a.email && a.email.toLowerCase() === loginEmail) ||
        (a.username && a.username.toLowerCase() === loginEmail)
    );

    if (!found) {
      return res.status(401).json({ success: false, error: 'Invalid email or password.' });
    }

    if (!found.password) {
      return res.status(401).json({
        success: false,
        error: 'This account uses Google Sign-In. Please tap "Continue with Google" above.',
      });
    }

    const isMatch = await bcrypt.compare(password, found.password);
    if (!isMatch) {
      return res.status(401).json({ success: false, error: 'Invalid email or password.' });
    }

    const token = jwt.sign(
      { id: found.id, email: found.email, username: found.username },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.json({ success: true, token, account: sanitizeAccount(found) });
  } catch (err: any) {
    console.error('Signin error:', err);
    res.status(500).json({ success: false, error: 'Service is temporarily busy. Please try signing in again in a moment.' });
  }
});

// Federated / Social Sign-In (Verifies Firebase ID Token via firebase-admin & exchanges for SplitShare JWT)
app.post('/api/auth/federated', authLimiter, async (req: Request, res: Response) => {
  try {
    const { account, idToken } = req.body;
    const rawToken = idToken || account?.idToken;
    if (!rawToken || typeof rawToken !== 'string') {
      return res.status(401).json({ success: false, error: 'Cryptographic identity token is required for federated sign-in.' });
    }

    if (!isFirebaseAdminReady) {
      return res.status(401).json({
        success: false,
        error: 'Federated authentication verification is unavailable on server.',
      });
    }

    // Fail closed: cryptographically verify Firebase ID token using firebase-admin
    let decodedToken: DecodedIdToken;
    try {
      decodedToken = await getAuth().verifyIdToken(rawToken);
    } catch {
      return res.status(401).json({ success: false, error: 'Invalid or expired federated identity token.' });
    }

    const verifiedEmail = (decodedToken.email || '').trim().toLowerCase();
    const verifiedUid = decodedToken.uid;
    if (!verifiedEmail || !verifiedUid) {
      return res.status(401).json({ success: false, error: 'Verified identity token lacks a valid email or UID.' });
    }

    if (account?.email && account.email.trim().toLowerCase() !== verifiedEmail) {
      return res.status(401).json({ success: false, error: 'Email does not match verified identity token.' });
    }

    // NEVER trust client-supplied account.id to look up or overwrite existing accounts
    let found = (db.accounts || []).find(
      (a: any) =>
        a.firebaseUid === verifiedUid ||
        (a.email && a.email.toLowerCase() === verifiedEmail)
    );

    if (!found) {
      found = {
        id: 'u_' + crypto.randomUUID(),
        firebaseUid: verifiedUid,
        username: (account?.username || verifiedEmail.split('@')[0]).trim().toLowerCase(),
        email: verifiedEmail,
        name: account?.name?.trim() || decodedToken.name || 'SplitShare User',
        avatar: account?.avatar || '😎',
        phone: account?.phone || undefined,
        upiId: account?.upiId || undefined,
        upiAccounts: Array.isArray(account?.upiAccounts) ? account.upiAccounts : [],
        createdAt: new Date().toISOString(),
      };
      db.accounts.push(found);
      saveDatabase();
      broadcastScopedState();
    } else if (!found.firebaseUid) {
      found.firebaseUid = verifiedUid;
      saveDatabase();
    }

    const token = jwt.sign(
      { id: found.id, email: found.email, username: found.username },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    res.json({ success: true, token, account: sanitizeAccount(found) });
  } catch (err: any) {
    console.error('Federated auth error:', err);
    res.status(500).json({ success: false, error: 'Authentication service temporarily busy. Please try again shortly.' });
  }
});

// Update Profile (IDOR Protected + Strict Editable Field Whitelist)
app.post('/api/auth/update', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.id;
  const { updates } = req.body;
  const idx = (db.accounts || []).findIndex((a: any) => a.id === userId);

  if (idx === -1) {
    return res.status(404).json({ success: false, error: 'User not found.' });
  }

  if (!updates || typeof updates !== 'object' || Array.isArray(updates)) {
    return res.status(400).json({ success: false, error: 'Valid profile updates object is required.' });
  }

  // Strictly whitelist editable fields only (never allow email, emailVerified, id, username, firebaseUid, or password)
  const safeUpdates: Record<string, any> = {};

  if (typeof updates.name === 'string') {
    const trimmedName = updates.name.trim();
    if (!trimmedName || trimmedName.length > 80) {
      return res.status(400).json({ success: false, error: 'Name must be between 1 and 80 characters.' });
    }
    safeUpdates.name = trimmedName;
  }
  if (typeof updates.avatar === 'string' && updates.avatar.length <= 20) {
    safeUpdates.avatar = updates.avatar;
  }
  if (updates.phone === undefined || typeof updates.phone === 'string') {
    if (updates.phone !== undefined) {
      safeUpdates.phone = updates.phone.trim().slice(0, 30) || undefined;
    }
  }
  if (updates.upiId === undefined || typeof updates.upiId === 'string') {
    if (updates.upiId !== undefined) {
      safeUpdates.upiId = updates.upiId.trim().slice(0, 100) || undefined;
    }
  }
  if (typeof updates.preferredCurrency === 'string' && updates.preferredCurrency.length <= 10) {
    safeUpdates.preferredCurrency = updates.preferredCurrency.trim().toUpperCase();
  }
  if (Array.isArray(updates.upiAccounts)) {
    const cleanAccounts: any[] = [];
    for (const acc of updates.upiAccounts.slice(0, 10)) {
      if (!acc || typeof acc !== 'object') continue;
      const qrCheck = validateBase64Image(acc.customQrImage, 'Custom QR image');
      if (!qrCheck.valid) {
        return res.status(400).json({ success: false, error: qrCheck.error });
      }
      cleanAccounts.push({
        id: typeof acc.id === 'string' ? acc.id : 'upi_' + crypto.randomUUID(),
        label: String(acc.label || 'Primary UPI').trim().slice(0, 50),
        upiId: String(acc.upiId || '').trim().slice(0, 100),
        isDefault: Boolean(acc.isDefault),
        customQrImage: qrCheck.value,
        createdAt: typeof acc.createdAt === 'string' ? acc.createdAt : new Date().toISOString(),
      });
    }
    safeUpdates.upiAccounts = cleanAccounts;
  }

  db.accounts[idx] = { ...db.accounts[idx], ...safeUpdates };

  // Sync profile details in groups
  (db.groups || []).forEach((g: any) => {
    g.members = (g.members || []).map((m: any) => {
      if (m.id === userId) {
        return {
          ...m,
          name: safeUpdates.name || m.name,
          avatar: safeUpdates.avatar || m.avatar,
          phone: safeUpdates.phone !== undefined ? safeUpdates.phone : m.phone,
          upiId: safeUpdates.upiId !== undefined ? safeUpdates.upiId : m.upiId,
          upiAccounts: safeUpdates.upiAccounts !== undefined ? safeUpdates.upiAccounts : m.upiAccounts,
        };
      }
      return m;
    });
  });

  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, account: sanitizeAccount(db.accounts[idx]) });
});

// Account Deletion (Google Play Compliance Mandatory Requirement)
app.delete('/api/auth/account', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const userId = req.user!.id;
  const userEmail = (req.user!.email || '').toLowerCase();

  // Block account deletion if user has an unsettled non-zero balance in any group
  for (const g of db.groups || []) {
    const isMember =
      g.createdBy === userId ||
      (g.members || []).some((m: any) => m.id === userId || (userEmail && m.email?.toLowerCase() === userEmail));
    if (!isMember) continue;

    const netPaise = getUserNetPaiseInGroup(g.id, userId);
    if (netPaise !== 0) {
      return res.status(400).json({
        success: false,
        error: `Cannot delete account while you have an unsettled balance in "${g.name}" (₹${(Math.abs(netPaise) / 100).toFixed(2)}). Please settle all balances first.`,
      });
    }
  }

  // Remove account
  db.accounts = (db.accounts || []).filter((a: any) => a.id !== userId);

  // Remove from groups or remove groups created by this user
  db.groups = (db.groups || []).filter((g: any) => g.createdBy !== userId);
  db.groups.forEach((g: any) => {
    g.members = (g.members || []).filter((m: any) => m.id !== userId && m.email?.toLowerCase() !== userEmail);
  });

  // Remove related notifications and invites
  db.notifications = (db.notifications || []).filter((n: any) => n.recipientUserId !== userId && n.recipientEmail?.toLowerCase() !== userEmail);
  db.invites = (db.invites || []).filter((i: any) => i.inviterId !== userId && i.invitedEmail?.toLowerCase() !== userEmail);

  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, message: 'Account and associated personal data successfully deleted.' });
});

// Create Group
app.post('/api/groups', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { name, emoji, description, currency, members, targetBudget, kittyActive } = req.body;
  if (!name || !name.trim()) {
    return res.status(400).json({ success: false, error: 'Group name is required.' });
  }

  const creatorId = req.user!.id;
  let groupMembers = Array.isArray(members) ? [...members] : [];

  if (!groupMembers.some((m: any) => m.id === creatorId)) {
    const creatorAccount = (db.accounts || []).find((a: any) => a.id === creatorId);
    groupMembers.unshift({
      id: creatorId,
      name: creatorAccount?.name || 'Creator',
      avatar: creatorAccount?.avatar || '👑',
      email: creatorAccount?.email,
      upiId: creatorAccount?.upiId,
      upiAccounts: creatorAccount?.upiAccounts || [],
    });
  }

  const newGroup = {
    id: 'g_' + crypto.randomUUID(),
    name: name.trim(),
    emoji: emoji || '🏖️',
    description: description?.trim() || undefined,
    currency: currency || '₹',
    members: groupMembers,
    createdBy: creatorId,
    targetBudget: Number(targetBudget) || undefined,
    kittyActive: kittyActive !== undefined ? kittyActive : true,
    createdAt: new Date().toISOString(),
  };

  db.groups.unshift(newGroup);
  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, group: newGroup });
});

// Delete Group (Creator Only)
app.delete('/api/groups/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const userId = req.user!.id;

  const group = (db.groups || []).find((g: any) => g.id === id);
  if (!group) return res.status(404).json({ success: false, error: 'Group not found.' });

  if (group.createdBy !== userId) {
    return res.status(403).json({ success: false, error: 'Only the creator can delete this group.' });
  }

  db.groups = db.groups.filter((g: any) => g.id !== id);
  db.expenses = (db.expenses || []).filter((e: any) => e.groupId !== id);
  db.settlements = (db.settlements || []).filter((s: any) => s.groupId !== id);
  db.kittyContributions = (db.kittyContributions || []).filter((k: any) => k.groupId !== id);
  db.kittyExpenses = (db.kittyExpenses || []).filter((ke: any) => ke.groupId !== id);

  saveDatabase();
  broadcastScopedState();

  res.json({ success: true });
});

// Leave Group
app.post('/api/groups/:id/leave', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const userId = req.user!.id;

  const group = (db.groups || []).find((g: any) => g.id === id);
  if (!group) return res.status(404).json({ success: false, error: 'Group not found.' });

  if (!(group.members || []).some((m: any) => m.id === userId)) {
    return res.status(403).json({ success: false, error: 'You are not a member of this group.' });
  }

  if (group.createdBy === userId) {
    return res.status(400).json({ success: false, error: 'Group creator cannot leave. You can delete the group instead.' });
  }

  const netPaise = getUserNetPaiseInGroup(id, userId);
  if (netPaise !== 0) {
    return res.status(400).json({
      success: false,
      error: `Cannot leave group while you have an unsettled balance (₹${(Math.abs(netPaise) / 100).toFixed(2)}). Please settle up first.`,
    });
  }

  group.members = (group.members || []).filter((m: any) => m.id !== userId);
  saveDatabase();
  broadcastScopedState();

  res.json({ success: true });
});

// Invite to Group
app.post('/api/groups/:id/invite', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { email } = req.body;
  const inviterId = req.user!.id;

  const group = (db.groups || []).find((g: any) => g.id === id);
  if (!group) return res.status(404).json({ success: false, error: 'Group not found.' });

  // Authorization check: Only existing group members can invite others
  if (!(group.members || []).some((m: any) => m.id === inviterId)) {
    return res.status(403).json({ success: false, error: 'Only members of this group can send invitations.' });
  }

  const inviter = (db.accounts || []).find((a: any) => a.id === inviterId);
  const inviterName = inviter?.name || 'A group member';
  const cleanEmail = (email || '').trim().toLowerCase();

  if (!cleanEmail) {
    return res.status(400).json({ success: false, error: 'Valid email required.' });
  }

  const newInvite = {
    id: 'inv_' + crypto.randomUUID(),
    groupId: group.id,
    groupName: group.name,
    groupEmoji: group.emoji,
    invitedEmail: cleanEmail,
    inviterName,
    inviterId,
    status: 'PENDING',
    createdAt: new Date().toISOString(),
  };

  const newNotif = {
    id: 'notif_' + crypto.randomUUID(),
    recipientEmail: cleanEmail,
    type: 'INVITE',
    title: 'Group Invitation ✉️',
    message: `${inviterName} invited you to join "${group.name}"`,
    relatedId: newInvite.id,
    groupId: group.id,
    createdAt: new Date().toISOString(),
    read: false,
  };

  db.invites.unshift(newInvite);
  db.notifications.unshift(newNotif);
  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, invite: newInvite });
});

// Accept Invite
app.post('/api/invites/:id/accept', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const userId = req.user!.id;
  const user = (db.accounts || []).find((a: any) => a.id === userId);

  const invite = (db.invites || []).find((i: any) => i.id === id);
  if (!invite) return res.status(404).json({ success: false, error: 'Invite not found.' });

  // Authorization check: User email must match invite email
  const cleanUserEmail = (req.user!.email || user?.email || '').toLowerCase();
  if (invite.invitedEmail && invite.invitedEmail.toLowerCase() !== cleanUserEmail) {
    return res.status(403).json({ success: false, error: 'You are not authorized to accept this invite.' });
  }

  const group = (db.groups || []).find((g: any) => g.id === invite.groupId);
  if (group && user) {
    if (!group.members.some((m: any) => m.id === user.id || m.email === user.email)) {
      group.members.push({
        id: user.id,
        name: user.name,
        avatar: user.avatar,
        color: '#10b981',
        email: user.email,
        upiId: user.upiId,
        upiAccounts: user.upiAccounts || [],
        phone: user.phone,
      });
    }
  }

  invite.status = 'ACCEPTED';
  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, group });
});

// Decline Invite
app.post('/api/invites/:id/decline', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const invite = (db.invites || []).find((i: any) => i.id === id);
  if (!invite) return res.status(404).json({ success: false, error: 'Invite not found.' });

  // Authorization check: User email must match invite email
  const cleanUserEmail = (req.user!.email || '').toLowerCase();
  if (invite.invitedEmail && invite.invitedEmail.toLowerCase() !== cleanUserEmail) {
    return res.status(403).json({ success: false, error: 'You are not authorized to decline this invite.' });
  }

  invite.status = 'DECLINED';
  saveDatabase();
  broadcastScopedState();
  res.json({ success: true });
});

function validateExpensePayload(expenseData: any, group: any, callerId: string): {
  valid: true;
  totalAmount: number;
  actualPayerId: string;
} | {
  valid: false;
  status: number;
  error: string;
} {
  const title = typeof expenseData?.title === 'string' ? expenseData.title.trim() : '';
  if (!title) {
    return { valid: false, status: 400, error: 'Expense title is required.' };
  }

  const totalAmount = Number(expenseData.amount);
  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    return { valid: false, status: 400, error: 'Valid positive finite expense amount is required.' };
  }

  const actualPayerId = expenseData.paidById ? String(expenseData.paidById) : callerId;
  if (!(group.members || []).some((m: any) => m.id === actualPayerId)) {
    return { valid: false, status: 400, error: 'Selected payer must be a member of this group.' };
  }

  if (Array.isArray(expenseData.splits) && expenseData.splits.length > 0) {
    let sumSplitsPaise = 0;
    for (const s of expenseData.splits) {
      const sAmt = Number(s?.amount);
      if (!Number.isFinite(sAmt) || sAmt < 0) {
        return { valid: false, status: 400, error: 'Individual split amounts cannot be negative or invalid.' };
      }
      if (s?.percentage !== undefined) {
        const sPct = Number(s.percentage);
        if (!Number.isFinite(sPct) || sPct < 0) {
          return { valid: false, status: 400, error: 'Individual split percentages cannot be negative.' };
        }
      }
      if (!s?.memberId || !(group.members || []).some((m: any) => m.id === s.memberId)) {
        return { valid: false, status: 400, error: 'All split participants must be members of this group.' };
      }
      sumSplitsPaise += Math.round(sAmt * 100);
    }

    const totalPaise = Math.round(totalAmount * 100);
    if (sumSplitsPaise !== totalPaise) {
      return {
        valid: false,
        status: 400,
        error: `Sum of splits (₹${(sumSplitsPaise / 100).toFixed(2)}) must match total amount (₹${totalAmount.toFixed(2)}).`,
      };
    }
  }

  return { valid: true, totalAmount, actualPayerId };
}

// Add Expense (Validates Amount > 0 and Sum of Splits)
app.post('/api/expenses', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const expenseData = req.body;
  const callerId = req.user!.id;

  const group = (db.groups || []).find((g: any) => g.id === expenseData.groupId);
  if (!group || !(group.members || []).some((m: any) => m.id === callerId)) {
    return res.status(403).json({ success: false, error: 'You are not a member of this group.' });
  }

  const validation = validateExpensePayload(expenseData, group, callerId);
  if (!validation.valid) {
    return res.status(validation.status).json({ success: false, error: validation.error });
  }
  const { totalAmount, actualPayerId } = validation;

  const isApprovalReq = Boolean(expenseData.requiresApproval);
  const approvals: Record<string, any> = {};
  const newNotifs: any[] = [];
  const payerAccount = (db.accounts || []).find((a: any) => a.id === actualPayerId);
  const payerMember = (group.members || []).find((m: any) => m.id === actualPayerId);
  const payerName = payerAccount?.name || payerMember?.name || 'Someone';

  const newExpenseId = 'e_' + crypto.randomUUID();

  if (isApprovalReq && Array.isArray(expenseData.splits)) {
    expenseData.splits.forEach((s: any) => {
      if (s.memberId !== actualPayerId) {
        approvals[s.memberId] = {
          memberId: s.memberId,
          status: 'PENDING',
        };
        newNotifs.push({
          id: 'notif_' + crypto.randomUUID(),
          recipientUserId: s.memberId,
          type: 'BILL_APPROVAL',
          title: 'New Bill Awaiting Approval 🧾',
          message: `${payerName} split "${expenseData.title}" in ${group.name} (Your share: ₹${Number(s.amount).toFixed(0)})`,
          groupId: group.id,
          relatedId: newExpenseId,
          createdAt: new Date().toISOString(),
          read: false,
        });
      }
    });
  } else {
    // Notify other members that a new bill was added
    (group.members || []).forEach((m: any) => {
      if (m.id !== callerId) {
        newNotifs.push({
          id: 'notif_' + crypto.randomUUID(),
          recipientUserId: m.id,
          type: 'EXPENSE_ADDED',
          title: 'New Expense Added 💸',
          message: `${payerName} added "${expenseData.title}" in ${group.name} (₹${totalAmount.toFixed(0)})`,
          groupId: group.id,
          relatedId: newExpenseId,
          createdAt: new Date().toISOString(),
          read: false,
        });
      }
    });
  }

  const newExpense = {
    ...expenseData,
    currency: expenseData.currency || 'INR',
    originalAmount: expenseData.originalAmount ? Number(expenseData.originalAmount) : undefined,
    exchangeRate: expenseData.exchangeRate ? Number(expenseData.exchangeRate) : undefined,
    id: newExpenseId,
    amount: totalAmount,
    paidById: actualPayerId,
    createdBy: callerId,
    date: new Date().toISOString(),
    status: isApprovalReq && Object.keys(approvals).length > 0 ? 'PENDING_APPROVAL' : 'CONFIRMED',
    approvals,
  };

  db.expenses.unshift(newExpense);
  db.notifications.unshift(...newNotifs);
  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, expense: newExpense });
});

// Edit Expense (Creator or Payer Only; Resets Approvals if Required)
app.patch('/api/expenses/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const updates = req.body || {};
  const callerId = req.user!.id;

  const expenseIdx = (db.expenses || []).findIndex((e: any) => e.id === id);
  if (expenseIdx === -1) {
    return res.status(404).json({ success: false, error: 'Expense not found.' });
  }
  const existing = db.expenses[expenseIdx];

  const group = (db.groups || []).find((g: any) => g.id === existing.groupId);
  if (!group || !(group.members || []).some((m: any) => m.id === callerId)) {
    return res.status(403).json({ success: false, error: 'You are not a member of this group.' });
  }

  const isCreatorOrPayer =
    (existing.createdBy && existing.createdBy === callerId) || existing.paidById === callerId;
  if (!isCreatorOrPayer) {
    return res.status(403).json({ success: false, error: 'Only the expense creator or payer can edit this expense.' });
  }

  const mergedPayload = {
    groupId: existing.groupId,
    title: updates.title !== undefined ? updates.title : existing.title,
    amount: updates.amount !== undefined ? updates.amount : existing.amount,
    currency: updates.currency !== undefined ? updates.currency : existing.currency,
    originalAmount: updates.originalAmount !== undefined ? updates.originalAmount : existing.originalAmount,
    exchangeRate: updates.exchangeRate !== undefined ? updates.exchangeRate : existing.exchangeRate,
    paidById: updates.paidById !== undefined ? updates.paidById : existing.paidById,
    category: updates.category !== undefined ? updates.category : existing.category,
    splitType: updates.splitType !== undefined ? updates.splitType : existing.splitType,
    splits: updates.splits !== undefined ? updates.splits : existing.splits,
    requiresApproval: updates.requiresApproval !== undefined ? updates.requiresApproval : existing.requiresApproval,
    notes: updates.notes !== undefined ? updates.notes : existing.notes,
  };

  const validation = validateExpensePayload(mergedPayload, group, callerId);
  if (!validation.valid) {
    return res.status(validation.status).json({ success: false, error: validation.error });
  }
  const { totalAmount, actualPayerId } = validation;

  const isApprovalReq = Boolean(mergedPayload.requiresApproval);
  const resetApprovals: Record<string, any> = {};
  const newNotifs: any[] = [];
  const payerAccount = (db.accounts || []).find((a: any) => a.id === actualPayerId);
  const payerMember = (group.members || []).find((m: any) => m.id === actualPayerId);
  const payerName = payerAccount?.name || payerMember?.name || 'Someone';
  const cleanTitle = String(mergedPayload.title).trim();

  if (isApprovalReq && Array.isArray(mergedPayload.splits)) {
    mergedPayload.splits.forEach((s: any) => {
      if (s.memberId !== actualPayerId) {
        resetApprovals[s.memberId] = {
          memberId: s.memberId,
          status: 'PENDING',
        };
        newNotifs.push({
          id: 'notif_' + crypto.randomUUID(),
          recipientUserId: s.memberId,
          type: 'BILL_APPROVAL',
          title: 'Updated Bill Needs Approval 🧾',
          message: `${payerName} updated "${cleanTitle}" in ${group.name} (Your share: ₹${Number(s.amount).toFixed(0)})`,
          groupId: group.id,
          relatedId: existing.id,
          createdAt: new Date().toISOString(),
          read: false,
        });
      }
    });
  }

  const updatedExpense = {
    ...existing,
    title: cleanTitle,
    amount: totalAmount,
    currency: mergedPayload.currency || 'INR',
    originalAmount: mergedPayload.currency && mergedPayload.currency !== 'INR' && mergedPayload.originalAmount
      ? Number(mergedPayload.originalAmount)
      : undefined,
    exchangeRate: mergedPayload.currency && mergedPayload.currency !== 'INR' && mergedPayload.exchangeRate
      ? Number(mergedPayload.exchangeRate)
      : undefined,
    paidById: actualPayerId,
    category: mergedPayload.category || 'other',
    splitType: mergedPayload.splitType || 'EQUAL',
    splits: mergedPayload.splits,
    requiresApproval: isApprovalReq,
    notes: typeof mergedPayload.notes === 'string' ? mergedPayload.notes.trim() : '',
    createdBy: existing.createdBy || existing.paidById,
    updatedAt: new Date().toISOString(),
    status: isApprovalReq && Object.keys(resetApprovals).length > 0 ? 'PENDING_APPROVAL' : 'CONFIRMED',
    approvals: resetApprovals,
  };

  db.expenses[expenseIdx] = updatedExpense;
  if (newNotifs.length > 0) {
    db.notifications.unshift(...newNotifs);
  }
  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, expense: updatedExpense });
});

// Delete Expense (Creator or Payer Only)
app.delete('/api/expenses/:id', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const callerId = req.user!.id;

  const expenseIdx = (db.expenses || []).findIndex((e: any) => e.id === id);
  if (expenseIdx === -1) {
    return res.status(404).json({ success: false, error: 'Expense not found.' });
  }
  const existing = db.expenses[expenseIdx];

  const group = (db.groups || []).find((g: any) => g.id === existing.groupId);
  if (!group || !(group.members || []).some((m: any) => m.id === callerId)) {
    return res.status(403).json({ success: false, error: 'You are not a member of this group.' });
  }

  const isCreatorOrPayer =
    (existing.createdBy && existing.createdBy === callerId) || existing.paidById === callerId;
  if (!isCreatorOrPayer) {
    return res.status(403).json({ success: false, error: 'Only the expense creator or payer can delete this expense.' });
  }

  db.expenses.splice(expenseIdx, 1);
  db.notifications = (db.notifications || []).filter((n: any) => n.relatedId !== id);
  saveDatabase();
  broadcastScopedState();

  res.json({ success: true });
});

// Respond to Bill Approval
app.post('/api/expenses/:id/respond', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { status, queryNote } = req.body;
  const memberId = req.user!.id;

  const expense = (db.expenses || []).find((e: any) => e.id === id);
  if (!expense) return res.status(404).json({ success: false, error: 'Expense not found.' });

  // Authorization check: Caller must be a member of the group where the bill was added
  const group = (db.groups || []).find((g: any) => g.id === expense.groupId);
  if (!group || !(group.members || []).some((m: any) => m.id === memberId)) {
    return res.status(403).json({ success: false, error: 'Access denied: You are not a member of this group.' });
  }

  if (!['ACCEPTED', 'DISPUTED'].includes(status)) {
    return res.status(400).json({ success: false, error: 'Status must be ACCEPTED or DISPUTED.' });
  }

  expense.approvals = expense.approvals || {};
  expense.approvals[memberId] = {
    memberId,
    status,
    respondedAt: new Date().toISOString(),
    queryNote: queryNote?.trim() || undefined,
  };

  const approvalValues = Object.values(expense.approvals);
  const hasDispute = approvalValues.some((a: any) => a.status === 'DISPUTED');
  const allAccepted = approvalValues.length > 0 && approvalValues.every((a: any) => a.status === 'ACCEPTED');

  if (hasDispute) {
    expense.status = 'PENDING_APPROVAL';
  } else if (allAccepted) {
    expense.status = 'CONFIRMED';
  }

  // Notify the bill payer about the response
  if (expense.paidById && expense.paidById !== memberId) {
    const responder = (db.accounts || []).find((a: any) => a.id === memberId);
    const responderName = responder?.name || 'A member';
    db.notifications.unshift({
      id: 'notif_' + crypto.randomUUID(),
      recipientUserId: expense.paidById,
      type: status === 'ACCEPTED' ? 'EXPENSE_APPROVED' : 'BILL_APPROVAL',
      title: status === 'ACCEPTED' ? 'Bill Approved ✅' : 'Bill Query Raised ⚠️',
      message:
        status === 'ACCEPTED'
          ? `${responderName} accepted your bill "${expense.title}".`
          : `${responderName} questioned "${expense.title}": "${queryNote || 'Needs check'}"`,
      groupId: expense.groupId,
      relatedId: expense.id,
      createdAt: new Date().toISOString(),
      read: false,
    });
  }

  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, expense });
});

// Send Approval Re-request Reminder (Creator Only + 60s Cooldown)
const REMINDER_COOLDOWN_MS = 60 * 1000;
app.post('/api/expenses/:id/remind', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { id } = req.params;
  const { memberId, senderName } = req.body;
  const callerId = req.user!.id;

  const expense = (db.expenses || []).find((e: any) => e.id === id);
  if (!expense) {
    return res.status(404).json({ success: false, error: 'Expense not found.' });
  }

  const group = (db.groups || []).find((g: any) => g.id === expense.groupId);
  if (!group || !(group.members || []).some((m: any) => m.id === callerId)) {
    return res.status(403).json({ success: false, error: 'Access denied: You are not a member of this group.' });
  }

  const creatorId = expense.createdBy || expense.paidById;
  if (creatorId !== callerId) {
    return res.status(403).json({ success: false, error: 'Only the expense creator can send approval reminders.' });
  }

  if (expense.status !== 'PENDING_APPROVAL') {
    return res.status(400).json({ success: false, error: 'Reminders can only be sent for pending approval bills.' });
  }

  if (!memberId || !expense.approvals?.[memberId]) {
    return res.status(400).json({ success: false, error: 'Valid pending member is required.' });
  }

  const targetApproval = expense.approvals[memberId];
  if (targetApproval.status !== 'PENDING') {
    return res.status(400).json({ success: false, error: 'This member has already responded to the bill.' });
  }

  if (targetApproval.lastReminderAt) {
    const elapsed = Date.now() - new Date(targetApproval.lastReminderAt).getTime();
    if (elapsed >= 0 && elapsed < REMINDER_COOLDOWN_MS) {
      const waitSecs = Math.ceil((REMINDER_COOLDOWN_MS - elapsed) / 1000);
      return res.status(429).json({
        success: false,
        error: `Reminder already sent recently. Please wait ${waitSecs}s before reminding again.`,
      });
    }
  }

  const nowIso = new Date().toISOString();
  targetApproval.lastReminderAt = nowIso;

  const callerAccount = (db.accounts || []).find((a: any) => a.id === callerId);
  const displaySender = (senderName || callerAccount?.name || 'Someone').trim();
  const splitShare = (expense.splits || []).find((s: any) => s.memberId === memberId)?.amount;

  db.notifications.unshift({
    id: 'notif_' + crypto.randomUUID(),
    recipientUserId: memberId,
    type: 'REMINDER',
    title: 'Approval Reminder ⏰',
    message: `${displaySender} reminded you to review "${expense.title}" in ${group.name}${splitShare !== undefined ? ` (₹${Number(splitShare).toFixed(0)})` : ''}.`,
    groupId: group.id,
    relatedId: expense.id,
    createdAt: nowIso,
    read: false,
  });

  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, expense });
});

// Settlement Recording (Two-way Handshake)
app.post('/api/settlements', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { groupId, creditorId, toMemberId, fromMemberId, amount, upiRef, proofImage } = req.body;
  const callerId = req.user!.id;
  const actualFromId = fromMemberId ? String(fromMemberId) : callerId;
  const actualToId = toMemberId ? String(toMemberId) : creditorId ? String(creditorId) : '';

  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0) {
    return res.status(400).json({ success: false, error: 'Valid positive amount required.' });
  }

  if (!actualToId) {
    return res.status(400).json({ success: false, error: 'Valid payment recipient is required.' });
  }

  if (actualFromId === actualToId) {
    return res.status(400).json({ success: false, error: 'Payer and recipient cannot be the same member.' });
  }

  const group = (db.groups || []).find((g: any) => g.id === groupId);
  if (!group) return res.status(404).json({ success: false, error: 'Group not found.' });

  // Authorization checks: Caller, Debtor, and Creditor must all be members of this group
  if (!(group.members || []).some((m: any) => m.id === callerId)) {
    return res.status(403).json({ success: false, error: 'You are not a member of this group.' });
  }

  if (!(group.members || []).some((m: any) => m.id === actualFromId)) {
    return res.status(400).json({ success: false, error: 'Payment sender is not a member of this group.' });
  }

  if (!(group.members || []).some((m: any) => m.id === actualToId)) {
    return res.status(400).json({ success: false, error: 'Payment recipient is not a member of this group.' });
  }

  const proofCheck = validateBase64Image(proofImage, 'Payment proof');
  if (!proofCheck.valid) {
    return res.status(400).json({ success: false, error: proofCheck.error });
  }

  const debtorAccount = (db.accounts || []).find((a: any) => a.id === actualFromId);
  const debtorMember = (group.members || []).find((m: any) => m.id === actualFromId);
  const debtorName = debtorAccount?.name || debtorMember?.name || 'Someone';

  const newSettlement = {
    id: 's_' + crypto.randomUUID(),
    groupId,
    fromMemberId: actualFromId,
    toMemberId: actualToId,
    amount: numAmount,
    upiRef: upiRef?.trim() || undefined,
    proofImage: proofCheck.value,
    date: new Date().toISOString(),
    confirmed: true, // Marked recorded
  };

  db.settlements.unshift(newSettlement);

  const notifyUserId = actualToId === callerId ? actualFromId : actualToId;
  db.notifications.unshift({
    id: 'notif_' + crypto.randomUUID(),
    recipientUserId: notifyUserId,
    type: 'SETTLEMENT',
    title: proofCheck.value ? 'Payment Proof Received 🧾' : 'Payment Recorded / Settled 💸',
    message: `${debtorName} recorded a ₹${numAmount.toFixed(0)} payment in "${group.name}".${proofCheck.value ? ' Screenshot attached.' : ''}`,
    groupId,
    createdAt: new Date().toISOString(),
    read: false,
  });

  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, settlement: newSettlement });
});

// Kitty: Contribute
app.post('/api/kitty/contribute', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { groupId, amount } = req.body;
  const memberId = req.user!.id;

  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0) {
    return res.status(400).json({ success: false, error: 'Valid contribution amount required.' });
  }

  const group = (db.groups || []).find((g: any) => g.id === groupId);
  if (!group) return res.status(404).json({ success: false, error: 'Group not found.' });

  // Authorization check: Caller must be a group member
  if (!(group.members || []).some((m: any) => m.id === memberId)) {
    return res.status(403).json({ success: false, error: 'You are not a member of this group.' });
  }

  const entry = {
    id: 'k_' + crypto.randomUUID(),
    groupId,
    memberId,
    amount: numAmount,
    date: new Date().toISOString(),
  };

  db.kittyContributions.unshift(entry);
  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, entry });
});

// Kitty: Spend
app.post('/api/kitty/expense', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { groupId, title, amount, category } = req.body;
  const addedById = req.user!.id;

  const numAmount = Number(amount);
  if (!numAmount || numAmount <= 0 || !title?.trim()) {
    return res.status(400).json({ success: false, error: 'Title and positive amount required.' });
  }

  const group = (db.groups || []).find((g: any) => g.id === groupId);
  if (!group) return res.status(404).json({ success: false, error: 'Group not found.' });

  // Authorization check: Caller must be a group member
  if (!(group.members || []).some((m: any) => m.id === addedById)) {
    return res.status(403).json({ success: false, error: 'You are not a member of this group.' });
  }

  const expense = {
    id: 'ke_' + crypto.randomUUID(),
    groupId,
    title: title.trim(),
    amount: numAmount,
    category: category || 'food',
    addedById,
    date: new Date().toISOString(),
  };

  db.kittyExpenses.unshift(expense);
  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, expense });
});

// --- GROUP CHAT ENDPOINTS ---

// Get group chat messages
app.get('/api/groups/:groupId/messages', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { groupId } = req.params;
  const group = (db.groups || []).find((g: any) => g.id === groupId);
  if (!group || !(group.members || []).some((m: any) => m.id === req.user!.id)) {
    return res.status(403).json({ success: false, error: 'Access denied to group chat.' });
  }

  const groupMsgs = (db.messages || []).filter((m: any) => m.groupId === groupId);
  res.json({ success: true, data: groupMsgs });
});

// Send group chat message (Text + optional receipt/media)
app.post('/api/groups/:groupId/messages', requireAuth, (req: AuthenticatedRequest, res: Response) => {
  const { groupId } = req.params;
  const { text, mediaUrl } = req.body;
  if (!text?.trim() && !mediaUrl) {
    return res.status(400).json({ success: false, error: 'Message text or media is required.' });
  }

  const cleanText = (text || '').trim();
  if (cleanText.length > 2000) {
    return res.status(400).json({ success: false, error: 'Message text cannot exceed 2000 characters.' });
  }

  // Validate and cap mediaUrl (strictly PNG/JPEG/WEBP/GIF base64, max 800KB; blocks SVG and scripts)
  const mediaCheck = validateBase64Image(mediaUrl, 'Chat image');
  if (!mediaCheck.valid) {
    return res.status(400).json({ success: false, error: mediaCheck.error });
  }
  const cleanMediaUrl = mediaCheck.value;

  const group = (db.groups || []).find((g: any) => g.id === groupId);
  if (!group || !(group.members || []).some((m: any) => m.id === req.user!.id)) {
    return res.status(403).json({ success: false, error: 'Access denied to group chat.' });
  }

  const sender = (db.accounts || []).find((a: any) => a.id === req.user!.id);

  const message = {
    id: 'msg_' + crypto.randomUUID(),
    groupId,
    senderId: req.user!.id,
    senderName: sender?.name || req.user!.username || 'Member',
    senderAvatar: sender?.avatar || '😎',
    text: cleanText,
    mediaUrl: cleanMediaUrl,
    createdAt: new Date().toISOString(),
  };

  if (!db.messages) db.messages = [];
  db.messages.push(message);
  saveDatabase();
  broadcastScopedState();

  res.json({ success: true, message });
});

// NOTE: Dangerous unauthenticated /api/reset endpoint has been PERMANENTLY REMOVED.

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3001;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`🛡️ SplitShare Production-Hardened Server running on port ${PORT}`);
});

// Render Free-Tier Anti-Sleep Self-Keepalive (Runs in production to reset 15-minute idle timer)
const KEEP_ALIVE_URL = process.env.RENDER_EXTERNAL_URL || 'https://splitshare-backend-adzd.onrender.com';
if (process.env.NODE_ENV === 'production' || process.env.RENDER) {
  const THIRTEEN_MINUTES = 13 * 60 * 1000;
  setInterval(async () => {
    try {
      const pingUrl = `${KEEP_ALIVE_URL.replace(/\/$/, '')}/api/health`;
      const res = await fetch(pingUrl);
      if (res.ok) {
        console.log(`🛡️ Render keep-alive ping successful: ${new Date().toISOString()}`);
      }
    } catch (err: any) {
      console.warn('🛡️ Render keep-alive ping non-fatal notice:', err?.message || err);
    }
  }, THIRTEEN_MINUTES);
  console.log(`🛡️ Render keep-alive scheduled for ${KEEP_ALIVE_URL}/api/health every 13 minutes.`);
}

// Process-level Crash Resilience & Graceful Shutdown
process.on('uncaughtException', (err) => {
  console.error('🛡️ Uncaught Exception intercepted:', err);
});

process.on('unhandledRejection', (reason) => {
  console.error('🛡️ Unhandled Rejection intercepted:', reason);
});

const gracefulShutdown = () => {
  console.log('🛡️ Gracefully shutting down SplitShare server...');
  server.close(() => {
    mongoose.disconnect().then(() => {
      console.log('🛡️ Closed MongoDB connection. Exiting process safely.');
      process.exit(0);
    });
  });
};

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);
