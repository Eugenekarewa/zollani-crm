import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { hashPassword } from './auth.js';

const { Pool } = pg;

function toPgSql(sql) {
  let idx = 0;
  let inSingle = false;
  let out = '';
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inSingle && sql[i + 1] === "'") {
        out += "''";
        i++;
        continue;
      }
      inSingle = !inSingle;
      out += ch;
      continue;
    }
    if (ch === '?' && !inSingle) {
      idx += 1;
      out += `$${idx}`;
    } else {
      out += ch;
    }
  }
  return out;
}

const SQLITE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'sales' CHECK (role IN ('admin', 'sales', 'technician', 'inventory')),
    title TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS companies (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    industry TEXT DEFAULT '',
    website TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    email TEXT DEFAULT '',
    address TEXT DEFAULT '',
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS contacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    full_name TEXT NOT NULL,
    email TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    job_title TEXT DEFAULT '',
    stage TEXT NOT NULL DEFAULT 'Lead' CHECK (stage IN ('Lead', 'Prospect', 'Customer', 'VIP', 'Inactive')),
    source TEXT DEFAULT 'Direct',
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    tags TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS interactions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_id INTEGER REFERENCES contacts(id) ON DELETE CASCADE,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    type TEXT NOT NULL DEFAULT 'Note' CHECK (type IN ('Call', 'Email', 'Meeting', 'Note', 'WhatsApp')),
    summary TEXT NOT NULL,
    occurred_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS suppliers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    contact_name TEXT DEFAULT '',
    email TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    website TEXT DEFAULT '',
    lead_time_days INTEGER NOT NULL DEFAULT 5,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS inventory_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sku TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'General',
    item_type TEXT NOT NULL DEFAULT 'Hardware' CHECK (item_type IN ('Hardware', 'Software', 'Service')),
    supplier_id INTEGER REFERENCES suppliers(id) ON DELETE SET NULL,
    cost_price REAL NOT NULL DEFAULT 0,
    sell_price REAL NOT NULL DEFAULT 0,
    stock_qty INTEGER NOT NULL DEFAULT 0,
    reorder_level INTEGER NOT NULL DEFAULT 5,
    location TEXT DEFAULT '',
    warranty_months INTEGER NOT NULL DEFAULT 12,
    description TEXT DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS stock_movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    movement_type TEXT NOT NULL CHECK (movement_type IN ('IN', 'OUT', 'TICKET_USE', 'ADJUST')),
    quantity_delta INTEGER NOT NULL,
    balance_after INTEGER NOT NULL,
    reference_type TEXT DEFAULT '',
    reference_id INTEGER,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS licenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    item_id INTEGER REFERENCES inventory_items(id) ON DELETE SET NULL,
    product_name TEXT NOT NULL,
    license_key TEXT DEFAULT '',
    seats INTEGER NOT NULL DEFAULT 1,
    billing_cycle TEXT NOT NULL DEFAULT 'Annual' CHECK (billing_cycle IN ('Monthly', 'Annual', 'One-Time')),
    start_date TEXT NOT NULL,
    renewal_date TEXT DEFAULT '',
    annual_value REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Expiring Soon', 'Expired', 'Cancelled')),
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS deals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    stage TEXT NOT NULL DEFAULT 'New Lead' CHECK (stage IN ('New Lead', 'Qualified', 'Proposal Sent', 'Negotiation', 'Won', 'Lost')),
    value REAL NOT NULL DEFAULT 0,
    probability INTEGER NOT NULL DEFAULT 25,
    expected_close_date TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_number TEXT NOT NULL UNIQUE,
    doc_type TEXT NOT NULL DEFAULT 'Quote' CHECK (doc_type IN ('Quote', 'Invoice')),
    status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft', 'Sent', 'Approved', 'Paid', 'Overdue', 'Cancelled')),
    contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    deal_id INTEGER REFERENCES deals(id) ON DELETE SET NULL,
    owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    issue_date TEXT NOT NULL,
    due_date TEXT DEFAULT '',
    subtotal REAL NOT NULL DEFAULT 0,
    discount_amount REAL NOT NULL DEFAULT 0,
    tax_rate REAL NOT NULL DEFAULT 0,
    tax_amount REAL NOT NULL DEFAULT 0,
    total REAL NOT NULL DEFAULT 0,
    stock_deducted INTEGER NOT NULL DEFAULT 0,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    inventory_item_id INTEGER REFERENCES inventory_items(id) ON DELETE SET NULL,
    description TEXT NOT NULL,
    item_type TEXT NOT NULL DEFAULT 'Hardware',
    quantity INTEGER NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL DEFAULT 0,
    line_total REAL NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_number TEXT NOT NULL UNIQUE,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Support' CHECK (category IN ('Installation', 'Repair', 'Consulting', 'Support')),
    priority TEXT NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Low', 'Medium', 'High', 'Urgent')),
    status TEXT NOT NULL DEFAULT 'Open' CHECK (status IN ('Open', 'Diagnosing', 'In Progress', 'Waiting Parts', 'Resolved', 'Closed')),
    contact_id INTEGER REFERENCES contacts(id) ON DELETE SET NULL,
    company_id INTEGER REFERENCES companies(id) ON DELETE SET NULL,
    assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    due_date TEXT DEFAULT '',
    labor_hours REAL NOT NULL DEFAULT 0,
    labor_rate REAL NOT NULL DEFAULT 85,
    description TEXT DEFAULT '',
    resolution_notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS ticket_parts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ticket_id INTEGER NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
    inventory_item_id INTEGER NOT NULL REFERENCES inventory_items(id) ON DELETE RESTRICT,
    quantity INTEGER NOT NULL DEFAULT 1,
    unit_price REAL NOT NULL DEFAULT 0,
    added_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'Todo' CHECK (status IN ('Todo', 'In Progress', 'Done')),
    priority TEXT NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Low', 'Medium', 'High')),
    due_date TEXT DEFAULT '',
    assigned_to INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
    linked_type TEXT DEFAULT '',
    linked_id INTEGER,
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    user_name TEXT NOT NULL DEFAULT 'System',
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id INTEGER,
    details TEXT DEFAULT '',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  CREATE INDEX IF NOT EXISTS idx_contacts_company ON contacts(company_id);
  CREATE INDEX IF NOT EXISTS idx_contacts_owner ON contacts(owner_id);
  CREATE INDEX IF NOT EXISTS idx_deals_stage ON deals(stage);
  CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
  CREATE INDEX IF NOT EXISTS idx_tickets_status ON tickets(status);
  CREATE INDEX IF NOT EXISTS idx_stock_movements_item ON stock_movements(item_id);
  CREATE INDEX IF NOT EXISTS idx_tasks_assigned ON tasks(assigned_to);
`;

const POSTGRES_SCHEMA = SQLITE_SCHEMA
  .replace(/INTEGER PRIMARY KEY AUTOINCREMENT/g, 'SERIAL PRIMARY KEY')
  .replace(/\bREAL\b/g, 'DOUBLE PRECISION')
  .replace(/created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP/g, 'created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP')
  .replace(/updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP/g, 'updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP');

function wrapSqlite(rawDb) {
  const adapter = {
    dialect: 'sqlite',
    async all(sql, params = []) {
      return rawDb.prepare(sql).all(...params);
    },
    async get(sql, params = []) {
      return rawDb.prepare(sql).get(...params);
    },
    async run(sql, params = []) {
      const info = rawDb.prepare(sql).run(...params);
      return { changes: info.changes, lastInsertRowid: Number(info.lastInsertRowid || 0) };
    },
    async exec(sql) {
      rawDb.exec(sql);
    },
    async transaction(fn) {
      rawDb.exec('BEGIN');
      try {
        const res = await fn(adapter);
        rawDb.exec('COMMIT');
        return res;
      } catch (err) {
        try { rawDb.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    },
    async close() {
      rawDb.close();
    },
  };
  return adapter;
}

function wrapPgClient(client, pool = null) {
  const runner = {
    dialect: 'postgres',
    async all(sql, params = []) {
      const res = await client.query(toPgSql(sql), params);
      return res.rows;
    },
    async get(sql, params = []) {
      const res = await client.query(toPgSql(sql), params);
      return res.rows[0];
    },
    async run(sql, params = []) {
      const res = await client.query(toPgSql(sql), params);
      return {
        changes: res.rowCount || 0,
        lastInsertRowid: res.rows?.[0]?.id ? Number(res.rows[0].id) : 0,
      };
    },
    async exec(sql) {
      await client.query(sql);
    },
    async transaction(fn) {
      if (!pool) return fn(runner);
      const txClient = await pool.connect();
      const tx = wrapPgClient(txClient, null);
      await txClient.query('BEGIN');
      try {
        const result = await fn(tx);
        await txClient.query('COMMIT');
        return result;
      } catch (err) {
        try { await txClient.query('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      } finally {
        txClient.release();
      }
    },
    async close() {
      if (pool) await pool.end();
    },
  };
  return runner;
}

export async function logAudit(db, user, action, entityType, entityId, details = '') {
  await db.run(
    `INSERT INTO audit_logs (user_id, user_name, action, entity_type, entity_id, details)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [user?.id ?? null, user?.name ?? 'System', action, entityType, entityId ?? null, details]
  );
}

async function seedInitialData(db) {
  const defaultSettings = {
    company_name: 'Zollani Tech Limited',
    company_tagline: '',
    company_email: process.env.COMPANY_EMAIL || '',
    company_phone: '',
    company_address: '',
    currency: 'USD',
    currency_symbol: '$',
    default_tax_rate: '0',
    invoice_prefix: 'ZTL-INV-',
    quote_prefix: 'ZTL-QT-',
    ticket_prefix: 'ZTL-TKT-',
  };

  for (const [k, v] of Object.entries(defaultSettings)) {
    await db.run(
      `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO NOTHING`,
      [k, v]
    );
  }

  const row = await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS c FROM users`);
  if (Number(row?.c || 0) > 0) return;

  const ownerEmail = process.env.ADMIN_EMAIL || '';
  const ownerPassword = process.env.ADMIN_PASSWORD || '';
  if (!ownerEmail || ownerPassword.length < 12) {
    throw new Error(
      'Set ADMIN_EMAIL and an ADMIN_PASSWORD of at least 12 characters before initializing a new database'
    );
  }
  const ownerName = process.env.ADMIN_NAME || 'Owner';

  await db.transaction(async (tx) => {
    const inserted = await tx.get(
      `INSERT INTO users (name, email, password_hash, role, title, phone)
       VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
      [
        ownerName,
        ownerEmail,
        hashPassword(ownerPassword),
        'admin',
        'Owner & Administrator',
        '',
      ]
    );
    await logAudit(
      tx,
      { id: inserted.id, name: ownerName },
      'SYSTEM_INIT',
      'system',
      null,
      'Initialized clean Zollani Tech Limited CRM workspace'
    );
  });
}

export async function initDatabase(sqlitePath = null) {
  const pgUrl =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    '';

  if (process.env.VERCEL && !pgUrl && !sqlitePath) {
    throw new Error('Configure DATABASE_URL for a persistent PostgreSQL database on Vercel');
  }

  if (pgUrl && !sqlitePath) {
    const pool = new Pool({
      connectionString: pgUrl,
      ssl: pgUrl.includes('localhost') || pgUrl.includes('127.0.0.1') ? false : { rejectUnauthorized: false },
    });
    const db = wrapPgClient(pool, pool);
    await db.exec(POSTGRES_SCHEMA);
    await seedInitialData(db);
    return db;
  }

  const { DatabaseSync } = await import('node:sqlite');
  const targetPath = sqlitePath || path.join(process.cwd(), 'data', 'zollani-crm.db');
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const rawDb = new DatabaseSync(targetPath);
  rawDb.exec('PRAGMA journal_mode = WAL;');
  rawDb.exec('PRAGMA foreign_keys = ON;');
  const db = wrapSqlite(rawDb);
  await db.exec(SQLITE_SCHEMA);
  await seedInitialData(db);
  return db;
}

let cachedDbPromise = null;
export function getDatabase() {
  if (!cachedDbPromise) {
    cachedDbPromise = initDatabase();
  }
  return cachedDbPromise;
}
