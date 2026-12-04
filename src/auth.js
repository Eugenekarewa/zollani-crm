import crypto from 'node:crypto';

const PBKDF2_ITERATIONS = 100_000;
const KEY_LENGTH = 64;
const DIGEST = 'sha512';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto
    .pbkdf2Sync(String(password), salt, PBKDF2_ITERATIONS, KEY_LENGTH, DIGEST)
    .toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, originalHash] = stored.split(':');
  const derived = crypto
    .pbkdf2Sync(String(password), salt, PBKDF2_ITERATIONS, KEY_LENGTH, DIGEST)
    .toString('hex');
  const a = Buffer.from(originalHash, 'hex');
  const b = Buffer.from(derived, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function createSession(db, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_TTL_MS);
  await db.run(
    `INSERT INTO sessions (token, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)`,
    [token, userId, expires.toISOString(), now.toISOString()]
  );
  return { token, expiresAt: expires.toISOString() };
}

export async function getSessionUser(db, token) {
  if (!token) return null;
  const row = await db.get(
    `SELECT s.token, s.expires_at, u.id, u.name, u.email, u.role, u.title, u.phone, u.active
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = ?`,
    [token]
  );

  if (!row) return null;
  if (!row.active || new Date(row.expires_at).getTime() < Date.now()) {
    await db.run(`DELETE FROM sessions WHERE token = ?`, [token]);
    return null;
  }
  return {
    id: Number(row.id),
    name: row.name,
    email: row.email,
    role: row.role,
    title: row.title,
    phone: row.phone,
    active: Boolean(row.active),
  };
}

export async function deleteSession(db, token) {
  if (!token) return;
  await db.run(`DELETE FROM sessions WHERE token = ?`, [token]);
}

export function parseCookies(cookieHeader = '') {
  const out = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    if (key) out[key] = val;
  }
  return out;
}

export const ROLE_PERMISSIONS = {
  admin: ['*'],
  sales: [
    'dashboard:read',
    'contacts:read', 'contacts:write',
    'companies:read', 'companies:write',
    'inventory:read',
    'licenses:read', 'licenses:write',
    'deals:read', 'deals:write',
    'orders:read', 'orders:write',
    'tickets:read', 'tickets:write',
    'tasks:read', 'tasks:write',
    'suppliers:read',
  ],
  technician: [
    'dashboard:read',
    'contacts:read',
    'companies:read',
    'inventory:read', 'inventory:consume',
    'licenses:read',
    'tickets:read', 'tickets:write',
    'tasks:read', 'tasks:write',
    'orders:read',
  ],
  inventory: [
    'dashboard:read',
    'contacts:read',
    'companies:read',
    'inventory:read', 'inventory:write', 'inventory:consume',
    'suppliers:read', 'suppliers:write',
    'licenses:read', 'licenses:write',
    'orders:read',
    'tickets:read',
    'tasks:read', 'tasks:write',
  ],
};

export function hasPermission(user, perm) {
  if (!user) return false;
  const perms = ROLE_PERMISSIONS[user.role] || [];
  return perms.includes('*') || perms.includes(perm);
}
