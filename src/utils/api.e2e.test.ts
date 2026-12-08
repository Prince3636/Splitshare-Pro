import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import WebSocket from 'ws';

const TEST_PORT = 3099;
const BASE_URL = `http://127.0.0.1:${TEST_PORT}`;
const DB_FILE = path.resolve(process.cwd(), 'server/data/database.json');

let serverProc: ChildProcess | null = null;
let originalDbContent: string | null = null;

async function waitForServer(url: string, timeoutMs = 15000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/health`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Test server failed to start within timeout');
}

async function api(endpoint: string, options: RequestInit = {}, token?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string>),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(`${BASE_URL}${endpoint}`, { ...options, headers });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, ok: res.ok, json, text };
}

describe('Phase 3, 4 & 5 Audit: Backend API & WebSocket E2E Integration Tests', () => {
  beforeAll(async () => {
    if (fs.existsSync(DB_FILE)) {
      originalDbContent = fs.readFileSync(DB_FILE, 'utf-8');
    }
    // Start with a clean database for deterministic E2E test execution
    fs.writeFileSync(
      DB_FILE,
      JSON.stringify(
        {
          accounts: [],
          groups: [],
          expenses: [],
          settlements: [],
          kittyContributions: [],
          kittyExpenses: [],
          invites: [],
          notifications: [],
          messages: [],
        },
        null,
        2
      ),
      'utf-8'
    );

    let serverLogs = '';
    serverProc = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], {
      cwd: process.cwd(),
      shell: false,
      env: {
        ...process.env,
        PORT: String(TEST_PORT),
        MONGODB_URI: '',
        NODE_ENV: 'production',
        JWT_SECRET: 'e2e-audit-test-secret-key-123456',
        FIREBASE_PROJECT_ID: 'demo-e2e-project',
      },
      stdio: 'pipe',
    });

    serverProc.stdout?.on('data', (d) => {
      serverLogs += d.toString();
    });
    serverProc.stderr?.on('data', (d) => {
      serverLogs += d.toString();
    });

    try {
      await waitForServer(BASE_URL, 30000);
    } catch (e: any) {
      throw new Error(`${e.message}\nServer logs:\n${serverLogs}`);
    }
  }, 35000);

  afterAll(async () => {
    if (serverProc && !serverProc.killed) {
      if (process.platform === 'win32' && serverProc.pid) {
        spawn('taskkill', ['/pid', String(serverProc.pid), '/f', '/t']);
      } else {
        serverProc.kill('SIGTERM');
      }
      await new Promise((r) => setTimeout(r, 400));
    }
    if (originalDbContent !== null) {
      fs.writeFileSync(DB_FILE, originalDbContent, 'utf-8');
    }
  });

  let tokenA = '';
  let userAId = '';
  let tokenB = '';
  let userBId = '';
  let tokenC = '';
  let groupId = '';
  let inviteId = '';
  let expensePendingId = '';

  it('enforces authentication, removes dangerous /api/reset, and validates signup edge cases', async () => {
    const health = await api('/api/health');
    expect(health.status).toBe(200);
    expect(health.json.status).toBe('ok');

    // Removed dangerous endpoints must stay 404
    const resetRes = await api('/api/reset', { method: 'POST' });
    expect(resetRes.status).toBe(404);

    // Unauthenticated state request blocked
    const unauth = await api('/api/state');
    expect(unauth.status).toBe(401);

    // Short password rejected
    const weak = await api('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ name: 'Test', email: 'weak@test.com', password: '123' }),
    });
    expect(weak.status).toBe(400);

    // Sign up User A with emoji & special chars
    const signupA = await api('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Rahul 🚀 Sharma',
        email: 'rahul@test.com',
        password: 'password123',
        upiId: 'rahul@okaxis',
      }),
    });
    expect(signupA.status).toBe(200);
    expect(signupA.json.token).toBeTruthy();
    expect(signupA.json.account.password).toBeUndefined();
    tokenA = signupA.json.token;
    userAId = signupA.json.account.id;

    // Duplicate email rejected
    const dup = await api('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        name: 'Rahul Duplicate',
        email: 'RAHUL@test.com',
        password: 'password123',
      }),
    });
    expect(dup.status).toBe(400);

    // Sign up User B (group mate) & User C (outsider)
    const signupB = await api('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ name: 'Priya', email: 'priya@test.com', password: 'password123' }),
    });
    tokenB = signupB.json.token;
    userBId = signupB.json.account.id;

    const signupC = await api('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ name: 'Outsider', email: 'outsider@test.com', password: 'password123' }),
    });
    tokenC = signupC.json.token;
  });

  it('creates group, tests invite authorization, and enforces multi-tenant isolation via REST & WebSocket', async () => {
    const createGroup = await api(
      '/api/groups',
      {
        method: 'POST',
        body: JSON.stringify({
          name: 'Goa Trip 🏖️',
          emoji: '🏖️',
          members: [],
        }),
      },
      tokenA
    );
    expect(createGroup.status).toBe(200);
    groupId = createGroup.json.group.id;

    // Invite User B
    const inviteRes = await api(
      `/api/groups/${groupId}/invite`,
      {
        method: 'POST',
        body: JSON.stringify({ email: 'priya@test.com' }),
      },
      tokenA
    );
    expect(inviteRes.status).toBe(200);
    inviteId = inviteRes.json.invite.id;

    // User C (outsider) CANNOT invite to Group A
    const unauthInvite = await api(
      `/api/groups/${groupId}/invite`,
      { method: 'POST', body: JSON.stringify({ email: 'evil@test.com' }) },
      tokenC
    );
    expect(unauthInvite.status).toBe(403);

    // User C CANNOT accept User B's invite
    const stealInvite = await api(`/api/invites/${inviteId}/accept`, { method: 'POST' }, tokenC);
    expect(stealInvite.status).toBe(403);

    // User C CANNOT see Group A in /api/state
    const stateC = await api('/api/state', {}, tokenC);
    expect(stateC.json.data.groups).toHaveLength(0);

    // User B accepts invite
    const acceptB = await api(`/api/invites/${inviteId}/accept`, { method: 'POST' }, tokenB);
    expect(acceptB.status).toBe(200);

    // Verify User B receives scoped INIT_STATE via WebSocket using first-message AUTH (never URL query token)
    const wsPayload = await new Promise<any>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('WS timeout'));
      }, 5000);
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'AUTH', token: tokenB }));
      });
      ws.on('message', (raw) => {
        clearTimeout(timer);
        const parsed = JSON.parse(raw.toString());
        ws.close();
        resolve(parsed);
      });
      ws.on('error', reject);
    });
    expect(wsPayload.type).toBe('INIT_STATE');
    expect(wsPayload.payload.groups.some((g: any) => g.id === groupId)).toBe(true);

    // Reject WebSocket if invalid token is sent in first AUTH message
    const badAuthCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`);
      const timer = setTimeout(() => reject(new Error('Expected close 4001')), 4000);
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'AUTH', token: 'invalid.jwt.token' }));
      });
      ws.on('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      ws.on('error', reject);
    });
    expect(badAuthCode).toBe(4001);

    // Reject WebSocket if query param token is used without sending AUTH message (first message not AUTH)
    const queryIgnoredCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws?token=${encodeURIComponent(tokenB)}`);
      const timer = setTimeout(() => reject(new Error('Expected close 4001')), 4000);
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'PING' }));
      });
      ws.on('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      ws.on('error', reject);
    });
    expect(queryIgnoredCode).toBe(4001);

    // Close unauthenticated WebSocket automatically on auth timeout (WS_AUTH_TIMEOUT_MS = 5s)
    const timeoutCloseCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${TEST_PORT}/ws`);
      const timer = setTimeout(() => reject(new Error('Expected WS timeout close 4001')), 8000);
      ws.on('message', () => {
        clearTimeout(timer);
        ws.close();
        reject(new Error('Unauthenticated WS should never receive state'));
      });
      ws.on('close', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
      ws.on('error', reject);
    });
    expect(timeoutCloseCode).toBe(4001);
  }, 15000);

  it('validates expense edge cases (0, negative, split mismatch) and exposes negative split item gap', async () => {
    // Zero amount rejected
    const zeroExp = await api(
      '/api/expenses',
      { method: 'POST', body: JSON.stringify({ groupId, title: 'Zero', amount: 0, splits: [] }) },
      tokenA
    );
    expect(zeroExp.status).toBe(400);

    // Negative amount rejected
    const negExp = await api(
      '/api/expenses',
      { method: 'POST', body: JSON.stringify({ groupId, title: 'Neg', amount: -500, splits: [] }) },
      tokenA
    );
    expect(negExp.status).toBe(400);

    // Mismatched splits sum rejected
    const mismatch = await api(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          title: 'Bad Split',
          amount: 100,
          splits: [
            { memberId: userAId, amount: 40 },
            { memberId: userBId, amount: 40 },
          ],
        }),
      },
      tokenA
    );
    expect(mismatch.status).toBe(400);

    // Negative individual split item that sums to total MUST be rejected
    const negSplitItem = await api(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          title: 'Negative Split Exploit',
          amount: 100,
          splits: [
            { memberId: userAId, amount: 150 },
            { memberId: userBId, amount: -50 },
          ],
        }),
      },
      tokenA
    );
    expect(negSplitItem.status).toBe(400);
  });

  it('[BUG-02 REPRO] preserves selected paidById when a group member logs an expense paid by a friend', async () => {
    const res = await api(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          title: 'Friend Paid Dinner',
          amount: 600,
          paidById: userBId, // User A adds bill that Priya (B) paid
          category: 'food',
          splitType: 'EQUAL',
          requiresApproval: true,
          splits: [
            { memberId: userAId, amount: 300 },
            { memberId: userBId, amount: 300 },
          ],
        }),
      },
      tokenA
    );
    expect(res.status).toBe(200);
    expensePendingId = res.json.expense.id;
    // Correct spec: paidById must remain userBId (group member), NOT overwritten to caller userAId!
    expect(res.json.expense.paidById).toBe(userBId);
  });

  it('exercises approval workflow, creator-only reminder, cooldown, and REMINDER notification (BUG-09)', async () => {
    const createPendingRes = await api(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          title: 'Hotel Deposit',
          amount: 1000,
          paidById: userAId,
          category: 'stay',
          splitType: 'EQUAL',
          requiresApproval: true,
          splits: [
            { memberId: userAId, amount: 500 },
            { memberId: userBId, amount: 500 },
          ],
        }),
      },
      tokenA
    );
    expect(createPendingRes.status).toBe(200);
    const remindExpenseId = createPendingRes.json.expense.id;

    // Non-creator (User B) cannot trigger reminder (403)
    const nonCreatorRemind = await api(
      `/api/expenses/${remindExpenseId}/remind`,
      {
        method: 'POST',
        body: JSON.stringify({ memberId: userBId, senderName: 'Priya' }),
      },
      tokenB
    );
    expect(nonCreatorRemind.status).toBe(403);

    // Creator (User A) can send reminder (200)
    const remindRes = await api(
      `/api/expenses/${remindExpenseId}/remind`,
      {
        method: 'POST',
        body: JSON.stringify({ memberId: userBId, senderName: 'Rahul' }),
      },
      tokenA
    );
    expect(remindRes.status).toBe(200);

    // REMINDER notification created for User B
    const stateB = await api('/api/state', {}, tokenB);
    expect(
      stateB.json.data.notifications.some(
        (n: any) => n.type === 'REMINDER' && n.relatedId === remindExpenseId
      )
    ).toBe(true);

    // Cooldown prevents immediate spam (429)
    const spamRemind = await api(
      `/api/expenses/${remindExpenseId}/remind`,
      {
        method: 'POST',
        body: JSON.stringify({ memberId: userBId, senderName: 'Rahul' }),
      },
      tokenA
    );
    expect(spamRemind.status).toBe(429);
  });

  it('[BUG-03 REPRO] POST /api/settlements respects client toMemberId and fromMemberId instead of leaving toMemberId undefined', async () => {
    const settleRes = await api(
      '/api/settlements',
      {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          fromMemberId: userBId,
          toMemberId: userAId,
          amount: 250,
          confirmed: true,
        }),
      },
      tokenB
    );
    expect(settleRes.status).toBe(200);
    // Correct spec: server must store toMemberId = userAId (not undefined!)
    expect(settleRes.json.settlement.toMemberId).toBe(userAId);
    expect(settleRes.json.settlement.fromMemberId).toBe(userBId);
  });

  it('tests Kitty pool, chat length/media DoS caps, and federated auth security checks', async () => {
    const kAdd = await api('/api/kitty/contribute', { method: 'POST', body: JSON.stringify({ groupId, amount: 1000 }) }, tokenA);
    expect(kAdd.status).toBe(200);

    const kSpend = await api(
      '/api/kitty/expense',
      { method: 'POST', body: JSON.stringify({ groupId, title: 'Toll', amount: 250, category: 'travel' }) },
      tokenB
    );
    expect(kSpend.status).toBe(200);

    // Chat validation
    const longChat = await api(
      `/api/groups/${groupId}/messages`,
      { method: 'POST', body: JSON.stringify({ text: 'A'.repeat(2001) }) },
      tokenA
    );
    expect(longChat.status).toBe(400);

    const badMedia = await api(
      `/api/groups/${groupId}/messages`,
      { method: 'POST', body: JSON.stringify({ text: 'hi', mediaUrl: 'javascript:alert(1)' }) },
      tokenA
    );
    expect(badMedia.status).toBe(400);

    // Block SVG in chat & proofImage, allow valid PNG base64 (BUG-13)
    const svgChat = await api(
      `/api/groups/${groupId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          text: 'svg test',
          mediaUrl: 'data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PC9zdmc+',
        }),
      },
      tokenA
    );
    expect(svgChat.status).toBe(400);

    const svgProof = await api(
      '/api/settlements',
      {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          fromMemberId: userBId,
          toMemberId: userAId,
          amount: 10,
          proofImage: 'data:image/svg+xml;base64,PHN2Zy8+',
        }),
      },
      tokenB
    );
    expect(svgProof.status).toBe(400);

    const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const okChatImg = await api(
      `/api/groups/${groupId}/messages`,
      { method: 'POST', body: JSON.stringify({ text: 'receipt', mediaUrl: validPng }) },
      tokenA
    );
    expect(okChatImg.status).toBe(200);

    // Profile update whitelist: cannot alter email, emailVerified, id, or username (BUG-13)
    const updateRes = await api(
      '/api/auth/update',
      {
        method: 'POST',
        body: JSON.stringify({
          updates: {
            id: 'hijacked_id',
            email: 'hijacked@evil.com',
            emailVerified: true,
            username: 'hijacked_user',
            name: 'Rahul Updated',
          },
        }),
      },
      tokenA
    );
    expect(updateRes.status).toBe(200);
    expect(updateRes.json.account.id).toBe(userAId);
    expect(updateRes.json.account.email).toBe('rahul@test.com');
    expect(updateRes.json.account.emailVerified).toBeUndefined();
    expect(updateRes.json.account.username).toBe('rahul');
    expect(updateRes.json.account.name).toBe('Rahul Updated');

    // Federated auth rejects missing or invalid/forged idToken (fails closed)
    const fedNoToken = await api('/api/auth/federated', {
      method: 'POST',
      body: JSON.stringify({ account: { id: userAId, email: 'rahul@test.com', name: 'Attacker' } }),
    });
    expect(fedNoToken.status).toBe(401);

    const fedFakeToken = await api('/api/auth/federated', {
      method: 'POST',
      body: JSON.stringify({
        account: { id: userAId, email: 'rahul@test.com', name: 'Attacker' },
        idToken: 'eyJhbGciOiJIUzI1NiJ9.eyJlbWFpbCI6InJhaHVsQHRlc3QuY29tIn0.fake',
      }),
    });
    expect(fedFakeToken.status).toBe(401);
    expect(fedFakeToken.json.error).toBe('Invalid or expired federated identity token.');

    // CORS strict allowlist: arbitrary .vercel.app origin must NOT receive Access-Control-Allow-Origin
    const evilCors = await fetch(`${BASE_URL}/api/health`, {
      headers: { Origin: 'https://evil-phishing.vercel.app' },
    });
    expect(evilCors.headers.get('access-control-allow-origin')).toBeNull();

    const okCors = await fetch(`${BASE_URL}/api/health`, {
      headers: { Origin: 'https://split-share-puce.vercel.app' },
    });
    expect(okCors.headers.get('access-control-allow-origin')).toBe('https://split-share-puce.vercel.app');

    // BUG-14: Edit & Delete expense with creator/payer auth, split validation, approval reset, and zero-sum recomputation
    const bug14Create = await api(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          title: 'Editable Dinner',
          amount: 400,
          paidById: userAId,
          category: 'food',
          splitType: 'EQUAL',
          requiresApproval: true,
          splits: [
            { memberId: userAId, amount: 200 },
            { memberId: userBId, amount: 200 },
          ],
        }),
      },
      tokenA
    );
    expect(bug14Create.status).toBe(200);
    const editableId = bug14Create.json.expense.id;

    // User B accepts -> becomes CONFIRMED
    const acceptBeforeEdit = await api(
      `/api/expenses/${editableId}/respond`,
      { method: 'POST', body: JSON.stringify({ status: 'ACCEPTED' }) },
      tokenB
    );
    expect(acceptBeforeEdit.status).toBe(200);
    expect(acceptBeforeEdit.json.expense.status).toBe('CONFIRMED');

    // Outsider User C cannot edit or delete -> 403
    const outsiderEdit = await api(
      `/api/expenses/${editableId}`,
      { method: 'PATCH', body: JSON.stringify({ title: 'Hacked' }) },
      tokenC
    );
    expect(outsiderEdit.status).toBe(403);
    const outsiderDelete = await api(`/api/expenses/${editableId}`, { method: 'DELETE' }, tokenC);
    expect(outsiderDelete.status).toBe(403);

    // Non-creator / non-payer User B cannot edit or delete -> 403
    const nonCreatorEdit = await api(
      `/api/expenses/${editableId}`,
      { method: 'PATCH', body: JSON.stringify({ title: 'Unauthorized' }) },
      tokenB
    );
    expect(nonCreatorEdit.status).toBe(403);
    const nonCreatorDelete = await api(`/api/expenses/${editableId}`, { method: 'DELETE' }, tokenB);
    expect(nonCreatorDelete.status).toBe(403);

    // Negative split on PATCH rejected -> 400
    const negPatch = await api(
      `/api/expenses/${editableId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          amount: 500,
          splits: [
            { memberId: userAId, amount: 600 },
            { memberId: userBId, amount: -100 },
          ],
        }),
      },
      tokenA
    );
    expect(negPatch.status).toBe(400);

    // Exact split mismatch on PATCH rejected -> 400
    const mismatchPatch = await api(
      `/api/expenses/${editableId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          amount: 500,
          splits: [
            { memberId: userAId, amount: 250 },
            { memberId: userBId, amount: 249 },
          ],
        }),
      },
      tokenA
    );
    expect(mismatchPatch.status).toBe(400);

    // Valid edit resets approvals to PENDING and updates amount/title
    const validPatch = await api(
      `/api/expenses/${editableId}`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          title: 'Editable Dinner v2',
          amount: 600,
          splits: [
            { memberId: userAId, amount: 300 },
            { memberId: userBId, amount: 300 },
          ],
        }),
      },
      tokenA
    );
    expect(validPatch.status).toBe(200);
    expect(validPatch.json.expense.title).toBe('Editable Dinner v2');
    expect(validPatch.json.expense.amount).toBe(600);
    expect(validPatch.json.expense.status).toBe('PENDING_APPROVAL');
    expect(validPatch.json.expense.approvals[userBId].status).toBe('PENDING');

    // Creator User A deletes the expense -> disappears cleanly & keeps prior group balances untouched
    const validDelete = await api(`/api/expenses/${editableId}`, { method: 'DELETE' }, tokenA);
    expect(validDelete.status).toBe(200);
    const stateAfterDel = await api('/api/state', {}, tokenA);
    expect(stateAfterDel.json.data.expenses.some((e: any) => e.id === editableId)).toBe(false);

    // BUG-10: Block leaving group or deleting account while user has unsettled non-zero balance
    const balExp = await api(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          title: 'Unsettled Dinner',
          amount: 500,
          paidById: userAId,
          category: 'food',
          splitType: 'EQUAL',
          requiresApproval: false,
          splits: [
            { memberId: userAId, amount: 250 },
            { memberId: userBId, amount: 250 },
          ],
        }),
      },
      tokenA
    );
    expect(balExp.status).toBe(200);

    // User B currently owes ₹0? Wait: earlier settled ₹250, now User B owes ₹250 - ₹250 = ₹0, wait let's check exact net balance!
    // Earlier in test: User A & B settled 250 (from B to A), and expensePendingId is PENDING_APPROVAL (ignored).
    // Now balExp adds +250 to A and -250 to B, while earlier settlement added +250 to B and -250 to A -> net balance for B is 0!
    // Let's add one more confirmed ₹200 expense so User B strictly owes ₹200:
    const balExp2 = await api(
      '/api/expenses',
      {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          title: 'Cab Fair',
          amount: 200,
          paidById: userAId,
          category: 'travel',
          splitType: 'EQUAL',
          requiresApproval: false,
          splits: [
            { memberId: userAId, amount: 100 },
            { memberId: userBId, amount: 100 },
          ],
        }),
      },
      tokenA
    );
    expect(balExp2.status).toBe(200);

    // User B owes ₹100 -> leaving group & deleting account MUST be blocked (400)
    const leaveBlocked = await api(`/api/groups/${groupId}/leave`, { method: 'POST' }, tokenB);
    expect(leaveBlocked.status).toBe(400);
    const delAccBlocked = await api('/api/auth/account', { method: 'DELETE' }, tokenB);
    expect(delAccBlocked.status).toBe(400);

    // Settle remaining ₹100 so User B balance becomes ₹0
    const settleRemaining = await api(
      '/api/settlements',
      {
        method: 'POST',
        body: JSON.stringify({
          groupId,
          fromMemberId: userBId,
          toMemberId: userAId,
          amount: 100,
          confirmed: true,
        }),
      },
      tokenB
    );
    expect(settleRemaining.status).toBe(200);

    // Now User B has ₹0 balance -> can leave group & delete account cleanly (200)
    const leaveAllowed = await api(`/api/groups/${groupId}/leave`, { method: 'POST' }, tokenB);
    expect(leaveAllowed.status).toBe(200);
    const delAccAllowed = await api('/api/auth/account', { method: 'DELETE' }, tokenB);
    expect(delAccAllowed.status).toBe(200);

    // Creator can delete group and it stays deleted from persisted JSON state
    const delGroup = await api(`/api/groups/${groupId}`, { method: 'DELETE' }, tokenA);
    expect(delGroup.status).toBe(200);
    const afterDelState = await api('/api/state', {}, tokenA);
    expect(afterDelState.json.data.groups.some((g: any) => g.id === groupId)).toBe(false);
    expect(afterDelState.json.data.expenses.some((e: any) => e.groupId === groupId)).toBe(false);
  });
});
