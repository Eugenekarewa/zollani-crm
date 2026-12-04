import {
  createSession,
  deleteSession,
  getSessionUser,
  hasPermission,
  hashPassword,
  parseCookies,
  verifyPassword,
} from './auth.js';
import { logAudit } from './db.js';

class HttpError extends Error {
  constructor(status, message, details = null) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function json(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    if (typeof req.body === 'string') {
      try {
        return req.body.trim() ? JSON.parse(req.body) : {};
      } catch {
        throw new HttpError(400, 'Invalid JSON body');
      }
    }
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) {
      throw new HttpError(413, 'Request payload too large');
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Invalid JSON body');
  }
}

function isSecureReq(req) {
  return req.headers['x-forwarded-proto'] === 'https' || Boolean(process.env.VERCEL);
}

function cookieAttr(req, maxAge) {
  return `HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAge}${isSecureReq(req) ? '; Secure' : ''}`;
}

async function getSettingsMap(db) {
  const rows = await db.all(`SELECT key, value FROM settings`);
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

async function nextCode(db, table, column, prefix, start = 1001) {
  const rows = await db.all(
    `SELECT ${column} AS code FROM ${table} WHERE ${column} LIKE ?`,
    [`${prefix}%`]
  );
  let max = start - 1;
  for (const r of rows) {
    const suffix = String(r.code).slice(prefix.length);
    const num = parseInt(suffix, 10);
    if (!Number.isNaN(num) && num > max) max = num;
  }
  return `${prefix}${max + 1}`;
}

async function requireAuth(db, req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const user = await getSessionUser(db, cookies.ztl_session);
  if (!user) throw new HttpError(401, 'Authentication required');
  return { user, token: cookies.ztl_session };
}

function requirePerm(user, perm) {
  if (!hasPermission(user, perm)) {
    throw new HttpError(403, `Permission denied: requires ${perm}`);
  }
}

function sanitizeInventoryRow(row, user) {
  if (!row) return row;
  if (user.role === 'admin' || user.role === 'inventory') return row;
  const { cost_price, ...rest } = row;
  return rest;
}

async function deductStockForOrder(tx, orderId, user) {
  const order = await tx.get(`SELECT * FROM orders WHERE id = ?`, [orderId]);
  if (!order) throw new HttpError(404, 'Order not found');
  if (order.stock_deducted) return { deducted: false, items: 0 };

  const items = await tx.all(
    `SELECT oi.*, ii.sku, ii.name AS inv_name, ii.item_type AS inv_type, ii.stock_qty
     FROM order_items oi
     LEFT JOIN inventory_items ii ON ii.id = oi.inventory_item_id
     WHERE oi.order_id = ?`,
    [orderId]
  );

  const hardwareItems = items.filter(
    (it) => it.inventory_item_id && it.inv_type === 'Hardware'
  );

  const shortages = [];
  for (const it of hardwareItems) {
    if (it.stock_qty < it.quantity) {
      shortages.push({
        sku: it.sku,
        name: it.inv_name,
        requested: it.quantity,
        available: it.stock_qty,
      });
    }
  }
  if (shortages.length > 0) {
    throw new HttpError(
      409,
      `Insufficient stock for ${shortages.map((s) => `${s.name} (need ${s.requested}, have ${s.available})`).join('; ')}`,
      { shortages }
    );
  }

  for (const it of hardwareItems) {
    const newQty = Number(it.stock_qty) - Number(it.quantity);
    await tx.run(
      `UPDATE inventory_items SET stock_qty = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
      [newQty, it.inventory_item_id]
    );
    await tx.run(
      `INSERT INTO stock_movements (item_id, user_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, notes)
       VALUES (?, ?, 'OUT', ?, ?, 'order', ?, ?)`,
      [
        it.inventory_item_id,
        user.id,
        -Number(it.quantity),
        newQty,
        orderId,
        `Deducted for ${order.doc_type} ${order.order_number}`,
      ]
    );
  }

  await tx.run(
    `UPDATE orders SET stock_deducted = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [orderId]
  );
  return { deducted: true, items: hardwareItems.length };
}

export async function handleApiRequest(db, req, res, url) {
  const pathname = url.pathname;
  const method = req.method.toUpperCase();

  try {
    // ---------------------------------------------------------
    // Public Auth & Health Endpoints
    // ---------------------------------------------------------
    if (pathname === '/api/health' && method === 'GET') {
      await db.get(`SELECT 1 AS ok`);
      return json(res, 200, { ok: true, db: db.dialect, time: new Date().toISOString() });
    }

    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = await readJsonBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const password = String(body.password || '');
      if (!email || !password) {
        throw new HttpError(400, 'Email and password are required');
      }
      const user = await db.get(`SELECT * FROM users WHERE LOWER(email) = ?`, [email]);
      if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
        throw new HttpError(401, 'Invalid email or password');
      }
      const session = await createSession(db, Number(user.id));
      await logAudit(db, { id: Number(user.id), name: user.name }, 'LOGIN', 'user', Number(user.id), `Signed in as ${user.role}`);
      const safeUser = {
        id: Number(user.id),
        name: user.name,
        email: user.email,
        role: user.role,
        title: user.title,
        phone: user.phone,
      };
      return json(
        res,
        200,
        { user: safeUser, settings: await getSettingsMap(db) },
        { 'Set-Cookie': `ztl_session=${encodeURIComponent(session.token)}; ${cookieAttr(req, 7 * 24 * 3600)}` }
      );
    }

    if (pathname === '/api/auth/logout' && method === 'POST') {
      const cookies = parseCookies(req.headers.cookie || '');
      if (cookies.ztl_session) {
        await deleteSession(db, cookies.ztl_session);
      }
      return json(
        res,
        200,
        { ok: true },
        { 'Set-Cookie': `ztl_session=; ${cookieAttr(req, 0)}` }
      );
    }

    // All endpoints below require authentication
    const { user } = await requireAuth(db, req);

    if (pathname === '/api/auth/me' && method === 'GET') {
      return json(res, 200, { user, settings: await getSettingsMap(db) });
    }

    if (pathname === '/api/auth/change-password' && method === 'POST') {
      const body = await readJsonBody(req);
      const current = String(body.current_password || '');
      const next = String(body.new_password || '');
      if (next.length < 6) throw new HttpError(400, 'New password must be at least 6 characters');
      const row = await db.get(`SELECT password_hash FROM users WHERE id = ?`, [user.id]);
      if (!verifyPassword(current, row.password_hash)) {
        throw new HttpError(400, 'Current password is incorrect');
      }
      await db.run(`UPDATE users SET password_hash = ? WHERE id = ?`, [hashPassword(next), user.id]);
      await logAudit(db, user, 'PASSWORD_CHANGE', 'user', user.id, 'Updated own password');
      return json(res, 200, { ok: true });
    }

    if (pathname === '/api/team' && method === 'GET') {
      const members = await db.all(
        `SELECT id, name, email, role, title, phone, active FROM users WHERE active = 1 ORDER BY name`
      );
      return json(res, 200, { items: members });
    }

    // ---------------------------------------------------------
    // Dashboard
    // ---------------------------------------------------------
    if (pathname === '/api/dashboard' && method === 'GET') {
      const cutoffDate = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);

      const pipelineRow = await db.get(
        `SELECT COALESCE(SUM(value), 0) AS total, CAST(COUNT(*) AS INTEGER) AS count FROM deals WHERE stage NOT IN ('Won', 'Lost')`
      );
      const wonRow = await db.get(
        `SELECT COALESCE(SUM(value), 0) AS total, CAST(COUNT(*) AS INTEGER) AS count FROM deals WHERE stage = 'Won'`
      );
      const paidRevenueRow = await db.get(
        `SELECT COALESCE(SUM(total), 0) AS total, CAST(COUNT(*) AS INTEGER) AS count FROM orders WHERE doc_type = 'Invoice' AND status = 'Paid'`
      );
      const outstandingRow = await db.get(
        `SELECT COALESCE(SUM(total), 0) AS total, CAST(COUNT(*) AS INTEGER) AS count FROM orders WHERE doc_type = 'Invoice' AND status IN ('Sent', 'Approved', 'Overdue')`
      );
      const contactsCount = Number((await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS c FROM contacts`)).c);
      const companiesCount = Number((await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS c FROM companies`)).c);
      const openTicketsCount = Number(
        (await db.get(`SELECT CAST(COUNT(*) AS INTEGER) AS c FROM tickets WHERE status NOT IN ('Resolved', 'Closed')`)).c
      );
      const lowStockItems = await db.all(
        `SELECT id, sku, name, category, stock_qty, reorder_level, sell_price
         FROM inventory_items
         WHERE active = 1 AND item_type = 'Hardware' AND stock_qty <= reorder_level
         ORDER BY stock_qty ASC`
      );
      const inventoryValueRow = await db.get(
        `SELECT COALESCE(SUM(stock_qty * sell_price), 0) AS retail_value,
                COALESCE(SUM(stock_qty * cost_price), 0) AS cost_value,
                CAST(COUNT(*) AS INTEGER) AS sku_count
         FROM inventory_items WHERE active = 1 AND item_type = 'Hardware'`
      );
      const expiringLicenses = await db.all(
        `SELECT l.*, c.full_name AS contact_name, co.name AS company_name
         FROM licenses l
         LEFT JOIN contacts c ON c.id = l.contact_id
         LEFT JOIN companies co ON co.id = l.company_id
         WHERE l.status IN ('Expiring Soon', 'Expired')
            OR (l.renewal_date != '' AND l.renewal_date <= ? AND l.status = 'Active')
         ORDER BY l.renewal_date ASC
         LIMIT 8`,
        [cutoffDate]
      );
      const pipelineByStage = await db.all(
        `SELECT stage, CAST(COUNT(*) AS INTEGER) AS count, COALESCE(SUM(value), 0) AS value
         FROM deals GROUP BY stage`
      );
      const ticketsByStatus = await db.all(
        `SELECT status, CAST(COUNT(*) AS INTEGER) AS count FROM tickets GROUP BY status`
      );
      const myTasks = await db.all(
        `SELECT t.*, u.name AS assignee_name
         FROM tasks t
         LEFT JOIN users u ON u.id = t.assigned_to
         WHERE t.status != 'Done'
         ORDER BY CASE t.priority WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END, t.due_date ASC
         LIMIT 8`
      );
      const recentActivity = await db.all(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 12`);

      return json(res, 200, {
        kpis: {
          pipelineValue: Number(pipelineRow.total),
          openDeals: Number(pipelineRow.count),
          wonDealsValue: Number(wonRow.total),
          paidRevenue: Number(paidRevenueRow.total),
          paidInvoicesCount: Number(paidRevenueRow.count),
          outstandingInvoices: Number(outstandingRow.total),
          outstandingCount: Number(outstandingRow.count),
          contactsCount,
          companiesCount,
          openTicketsCount,
          lowStockCount: lowStockItems.length,
          inventoryRetailValue: Number(inventoryValueRow.retail_value),
          inventoryCostValue: user.role === 'admin' || user.role === 'inventory' ? Number(inventoryValueRow.cost_value) : null,
          hardwareSkus: Number(inventoryValueRow.sku_count),
          expiringLicensesCount: expiringLicenses.length,
        },
        pipelineByStage,
        ticketsByStatus,
        lowStockItems,
        expiringLicenses,
        myTasks,
        recentActivity,
      });
    }

    // ---------------------------------------------------------
    // Companies
    // ---------------------------------------------------------
    if (pathname === '/api/companies' && method === 'GET') {
      requirePerm(user, 'companies:read');
      const q = (url.searchParams.get('q') || '').trim();
      const rows = await db.all(
        `SELECT co.*, u.name AS owner_name,
                (SELECT CAST(COUNT(*) AS INTEGER) FROM contacts c WHERE c.company_id = co.id) AS contact_count,
                (SELECT COALESCE(SUM(d.value), 0) FROM deals d WHERE d.company_id = co.id AND d.stage != 'Lost') AS deal_value
         FROM companies co
         LEFT JOIN users u ON u.id = co.owner_id
         WHERE (? = '' OR LOWER(co.name) LIKE LOWER(?) OR LOWER(co.industry) LIKE LOWER(?) OR LOWER(co.email) LIKE LOWER(?))
         ORDER BY co.name ASC`,
        [q, `%${q}%`, `%${q}%`, `%${q}%`]
      );
      return json(res, 200, { items: rows });
    }

    if (pathname === '/api/companies' && method === 'POST') {
      requirePerm(user, 'companies:write');
      const b = await readJsonBody(req);
      if (!b.name?.trim()) throw new HttpError(400, 'Company name is required');
      const inserted = await db.get(
        `INSERT INTO companies (name, industry, website, phone, email, address, owner_id, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [
          b.name.trim(),
          b.industry || '',
          b.website || '',
          b.phone || '',
          b.email || '',
          b.address || '',
          b.owner_id || user.id,
          b.notes || '',
        ]
      );
      await logAudit(db, user, 'CREATE', 'company', inserted.id, `Created company ${b.name.trim()}`);
      return json(res, 201, { item: inserted });
    }

    const companyMatch = pathname.match(/^\/api\/companies\/(\d+)$/);
    if (companyMatch) {
      const id = Number(companyMatch[1]);
      if (method === 'PATCH') {
        requirePerm(user, 'companies:write');
        const existing = await db.get(`SELECT * FROM companies WHERE id = ?`, [id]);
        if (!existing) throw new HttpError(404, 'Company not found');
        const b = await readJsonBody(req);
        const item = await db.get(
          `UPDATE companies SET
            name = ?, industry = ?, website = ?, phone = ?, email = ?, address = ?, owner_id = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? RETURNING *`,
          [
            b.name ?? existing.name,
            b.industry ?? existing.industry,
            b.website ?? existing.website,
            b.phone ?? existing.phone,
            b.email ?? existing.email,
            b.address ?? existing.address,
            b.owner_id === undefined ? existing.owner_id : b.owner_id,
            b.notes ?? existing.notes,
            id,
          ]
        );
        await logAudit(db, user, 'UPDATE', 'company', id, `Updated company ${b.name ?? existing.name}`);
        return json(res, 200, { item });
      }
      if (method === 'DELETE') {
        requirePerm(user, '*');
        const existing = await db.get(`SELECT * FROM companies WHERE id = ?`, [id]);
        if (!existing) throw new HttpError(404, 'Company not found');
        await db.run(`DELETE FROM companies WHERE id = ?`, [id]);
        await logAudit(db, user, 'DELETE', 'company', id, `Deleted company ${existing.name}`);
        return json(res, 200, { ok: true });
      }
    }

    // ---------------------------------------------------------
    // Contacts & Interactions
    // ---------------------------------------------------------
    if (pathname === '/api/contacts' && method === 'GET') {
      requirePerm(user, 'contacts:read');
      const q = (url.searchParams.get('q') || '').trim();
      const stage = (url.searchParams.get('stage') || '').trim();
      const rows = await db.all(
        `SELECT c.*, co.name AS company_name, u.name AS owner_name
         FROM contacts c
         LEFT JOIN companies co ON co.id = c.company_id
         LEFT JOIN users u ON u.id = c.owner_id
         WHERE (? = '' OR LOWER(c.full_name) LIKE LOWER(?) OR LOWER(c.email) LIKE LOWER(?) OR LOWER(c.phone) LIKE LOWER(?) OR LOWER(COALESCE(co.name, '')) LIKE LOWER(?) OR LOWER(c.tags) LIKE LOWER(?))
           AND (? = '' OR c.stage = ?)
         ORDER BY c.id DESC`,
        [q, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, stage, stage]
      );
      return json(res, 200, { items: rows });
    }

    if (pathname === '/api/contacts' && method === 'POST') {
      requirePerm(user, 'contacts:write');
      const b = await readJsonBody(req);
      if (!b.full_name?.trim()) throw new HttpError(400, 'Full name is required');
      const item = await db.get(
        `INSERT INTO contacts (company_id, full_name, email, phone, job_title, stage, source, owner_id, tags, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [
          b.company_id || null,
          b.full_name.trim(),
          b.email || '',
          b.phone || '',
          b.job_title || '',
          b.stage || 'Lead',
          b.source || 'Direct',
          b.owner_id || user.id,
          b.tags || '',
          b.notes || '',
        ]
      );
      await logAudit(db, user, 'CREATE', 'contact', item.id, `Added contact ${b.full_name.trim()}`);
      return json(res, 201, { item });
    }

    if (pathname === '/api/contacts/import' && method === 'POST') {
      requirePerm(user, 'contacts:write');
      const b = await readJsonBody(req);
      const list = Array.isArray(b.contacts) ? b.contacts : [];
      if (list.length === 0) throw new HttpError(400, 'No contacts provided for import');

      const imported = await db.transaction(async (tx) => {
        let count = 0;
        for (const row of list) {
          const name = String(row.full_name || row.name || '').trim();
          if (!name) continue;
          let companyId = null;
          if (row.company) {
            const coName = String(row.company).trim();
            const existingCo = await tx.get(`SELECT id FROM companies WHERE LOWER(name) = LOWER(?)`, [coName]);
            if (existingCo) {
              companyId = existingCo.id;
            } else {
              const newCo = await tx.get(`INSERT INTO companies (name, owner_id) VALUES (?, ?) RETURNING id`, [coName, user.id]);
              companyId = newCo.id;
            }
          }
          const stage = ['Lead', 'Prospect', 'Customer', 'VIP', 'Inactive'].includes(row.stage)
            ? row.stage
            : 'Lead';
          await tx.run(
            `INSERT INTO contacts (company_id, full_name, email, phone, job_title, stage, source, owner_id, tags, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              companyId,
              name,
              row.email || '',
              row.phone || '',
              row.job_title || '',
              stage,
              row.source || 'CSV Import',
              user.id,
              row.tags || '',
              row.notes || '',
            ]
          );
          count++;
        }
        return count;
      });
      await logAudit(db, user, 'IMPORT', 'contact', null, `Imported ${imported} contacts`);
      return json(res, 201, { imported });
    }

    const contactMatch = pathname.match(/^\/api\/contacts\/(\d+)$/);
    if (contactMatch) {
      const id = Number(contactMatch[1]);
      if (method === 'GET') {
        requirePerm(user, 'contacts:read');
        const contact = await db.get(
          `SELECT c.*, co.name AS company_name, u.name AS owner_name
           FROM contacts c
           LEFT JOIN companies co ON co.id = c.company_id
           LEFT JOIN users u ON u.id = c.owner_id
           WHERE c.id = ?`,
          [id]
        );
        if (!contact) throw new HttpError(404, 'Contact not found');
        const interactions = await db.all(
          `SELECT i.*, u.name AS user_name FROM interactions i
           LEFT JOIN users u ON u.id = i.user_id
           WHERE i.contact_id = ? ORDER BY i.occurred_at DESC, i.id DESC`,
          [id]
        );
        const deals = await db.all(`SELECT * FROM deals WHERE contact_id = ? ORDER BY id DESC`, [id]);
        const orders = await db.all(`SELECT * FROM orders WHERE contact_id = ? ORDER BY id DESC`, [id]);
        const tickets = await db.all(`SELECT * FROM tickets WHERE contact_id = ? ORDER BY id DESC`, [id]);
        const licenses = await db.all(`SELECT * FROM licenses WHERE contact_id = ? ORDER BY id DESC`, [id]);
        return json(res, 200, { contact, interactions, deals, orders, tickets, licenses });
      }
      if (method === 'PATCH') {
        requirePerm(user, 'contacts:write');
        const existing = await db.get(`SELECT * FROM contacts WHERE id = ?`, [id]);
        if (!existing) throw new HttpError(404, 'Contact not found');
        const b = await readJsonBody(req);
        const item = await db.get(
          `UPDATE contacts SET
            company_id = ?, full_name = ?, email = ?, phone = ?, job_title = ?,
            stage = ?, source = ?, owner_id = ?, tags = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? RETURNING *`,
          [
            b.company_id === undefined ? existing.company_id : (b.company_id || null),
            b.full_name ?? existing.full_name,
            b.email ?? existing.email,
            b.phone ?? existing.phone,
            b.job_title ?? existing.job_title,
            b.stage ?? existing.stage,
            b.source ?? existing.source,
            b.owner_id === undefined ? existing.owner_id : b.owner_id,
            b.tags ?? existing.tags,
            b.notes ?? existing.notes,
            id,
          ]
        );
        await logAudit(db, user, 'UPDATE', 'contact', id, `Updated contact ${b.full_name ?? existing.full_name}`);
        return json(res, 200, { item });
      }
      if (method === 'DELETE') {
        requirePerm(user, '*');
        const existing = await db.get(`SELECT * FROM contacts WHERE id = ?`, [id]);
        if (!existing) throw new HttpError(404, 'Contact not found');
        await db.run(`DELETE FROM contacts WHERE id = ?`, [id]);
        await logAudit(db, user, 'DELETE', 'contact', id, `Deleted contact ${existing.full_name}`);
        return json(res, 200, { ok: true });
      }
    }

    if (pathname === '/api/interactions' && method === 'POST') {
      requirePerm(user, 'contacts:write');
      const b = await readJsonBody(req);
      if (!b.summary?.trim()) throw new HttpError(400, 'Interaction summary is required');
      const row = await db.get(
        `INSERT INTO interactions (contact_id, company_id, user_id, type, summary, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
        [
          b.contact_id || null,
          b.company_id || null,
          user.id,
          b.type || 'Note',
          b.summary.trim(),
          b.occurred_at || new Date().toISOString().slice(0, 19).replace('T', ' '),
        ]
      );
      await logAudit(db, user, 'LOG_INTERACTION', 'contact', b.contact_id || null, `${b.type || 'Note'}: ${b.summary.trim().slice(0, 80)}`);
      return json(res, 201, { id: row.id });
    }

    // ---------------------------------------------------------
    // Suppliers
    // ---------------------------------------------------------
    if (pathname === '/api/suppliers' && method === 'GET') {
      requirePerm(user, 'suppliers:read');
      const items = await db.all(`SELECT * FROM suppliers ORDER BY name ASC`);
      return json(res, 200, { items });
    }

    if (pathname === '/api/suppliers' && method === 'POST') {
      requirePerm(user, 'suppliers:write');
      const b = await readJsonBody(req);
      if (!b.name?.trim()) throw new HttpError(400, 'Supplier name is required');
      const item = await db.get(
        `INSERT INTO suppliers (name, contact_name, email, phone, website, lead_time_days, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [
          b.name.trim(),
          b.contact_name || '',
          b.email || '',
          b.phone || '',
          b.website || '',
          Number(b.lead_time_days || 5),
          b.notes || '',
        ]
      );
      await logAudit(db, user, 'CREATE', 'supplier', item.id, `Added supplier ${b.name.trim()}`);
      return json(res, 201, { item });
    }

    // ---------------------------------------------------------
    // Inventory & Stock Movements
    // ---------------------------------------------------------
    if (pathname === '/api/inventory' && method === 'GET') {
      requirePerm(user, 'inventory:read');
      const q = (url.searchParams.get('q') || '').trim();
      const itemType = (url.searchParams.get('type') || '').trim();
      const lowOnly = url.searchParams.get('low') === '1';
      const rows = await db.all(
        `SELECT ii.*, s.name AS supplier_name
         FROM inventory_items ii
         LEFT JOIN suppliers s ON s.id = ii.supplier_id
         WHERE ii.active = 1
           AND (? = '' OR LOWER(ii.name) LIKE LOWER(?) OR LOWER(ii.sku) LIKE LOWER(?) OR LOWER(ii.category) LIKE LOWER(?))
           AND (? = '' OR ii.item_type = ?)
           AND (? = 0 OR (ii.item_type = 'Hardware' AND ii.stock_qty <= ii.reorder_level))
         ORDER BY ii.item_type ASC, ii.name ASC`,
        [q, `%${q}%`, `%${q}%`, `%${q}%`, itemType, itemType, lowOnly ? 1 : 0]
      );
      return json(res, 200, { items: rows.map((r) => sanitizeInventoryRow(r, user)) });
    }

    if (pathname === '/api/inventory' && method === 'POST') {
      requirePerm(user, 'inventory:write');
      const b = await readJsonBody(req);
      if (!b.sku?.trim() || !b.name?.trim()) {
        throw new HttpError(400, 'SKU and item name are required');
      }
      const itemType = b.item_type || 'Hardware';
      const stockQty = itemType === 'Service' ? 0 : Math.max(0, Number(b.stock_qty || 0));

      const created = await db.transaction(async (tx) => {
        const item = await tx.get(
          `INSERT INTO inventory_items (sku, name, category, item_type, supplier_id, cost_price, sell_price, stock_qty, reorder_level, location, warranty_months, description)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
          [
            b.sku.trim().toUpperCase(),
            b.name.trim(),
            b.category || 'General',
            itemType,
            b.supplier_id || null,
            Number(b.cost_price || 0),
            Number(b.sell_price || 0),
            stockQty,
            Number(b.reorder_level ?? 5),
            b.location || '',
            Number(b.warranty_months ?? 12),
            b.description || '',
          ]
        );
        if (itemType === 'Hardware' && stockQty > 0) {
          await tx.run(
            `INSERT INTO stock_movements (item_id, user_id, movement_type, quantity_delta, balance_after, reference_type, notes)
             VALUES (?, ?, 'IN', ?, ?, 'Initial Stock', 'Initial inventory entry')`,
            [item.id, user.id, stockQty, stockQty]
          );
        }
        return item;
      });
      await logAudit(db, user, 'CREATE', 'inventory', created.id, `Added SKU ${created.sku} (${created.name})`);
      return json(res, 201, { item: created });
    }

    const invMatch = pathname.match(/^\/api\/inventory\/(\d+)$/);
    if (invMatch) {
      const id = Number(invMatch[1]);
      if (method === 'PATCH') {
        requirePerm(user, 'inventory:write');
        const existing = await db.get(`SELECT * FROM inventory_items WHERE id = ?`, [id]);
        if (!existing) throw new HttpError(404, 'Inventory item not found');
        const b = await readJsonBody(req);
        const item = await db.get(
          `UPDATE inventory_items SET
            sku = ?, name = ?, category = ?, item_type = ?, supplier_id = ?,
            cost_price = ?, sell_price = ?, reorder_level = ?, location = ?,
            warranty_months = ?, description = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? RETURNING *`,
          [
            b.sku ? String(b.sku).trim().toUpperCase() : existing.sku,
            b.name ?? existing.name,
            b.category ?? existing.category,
            b.item_type ?? existing.item_type,
            b.supplier_id === undefined ? existing.supplier_id : (b.supplier_id || null),
            b.cost_price === undefined ? existing.cost_price : Number(b.cost_price),
            b.sell_price === undefined ? existing.sell_price : Number(b.sell_price),
            b.reorder_level === undefined ? existing.reorder_level : Number(b.reorder_level),
            b.location ?? existing.location,
            b.warranty_months === undefined ? existing.warranty_months : Number(b.warranty_months),
            b.description ?? existing.description,
            id,
          ]
        );
        await logAudit(db, user, 'UPDATE', 'inventory', id, `Updated SKU ${b.sku ?? existing.sku}`);
        return json(res, 200, { item });
      }
      if (method === 'DELETE') {
        requirePerm(user, '*');
        const existing = await db.get(`SELECT * FROM inventory_items WHERE id = ?`, [id]);
        if (!existing) throw new HttpError(404, 'Inventory item not found');
        await db.run(`UPDATE inventory_items SET active = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [id]);
        await logAudit(db, user, 'ARCHIVE', 'inventory', id, `Archived SKU ${existing.sku}`);
        return json(res, 200, { ok: true });
      }
    }

    const invAdjustMatch = pathname.match(/^\/api\/inventory\/(\d+)\/adjust$/);
    if (invAdjustMatch && method === 'POST') {
      requirePerm(user, 'inventory:write');
      const id = Number(invAdjustMatch[1]);
      const b = await readJsonBody(req);
      const movementType = b.movement_type || 'IN';
      const qty = parseInt(b.quantity, 10);
      if (!Number.isFinite(qty) || qty === 0) {
        throw new HttpError(400, 'A non-zero integer quantity is required');
      }

      const updated = await db.transaction(async (tx) => {
        const item = await tx.get(`SELECT * FROM inventory_items WHERE id = ?`, [id]);
        if (!item) throw new HttpError(404, 'Inventory item not found');

        let delta = qty;
        if (movementType === 'IN') delta = Math.abs(qty);
        else if (movementType === 'OUT') delta = -Math.abs(qty);

        const nextQty = Number(item.stock_qty) + delta;
        if (nextQty < 0) {
          throw new HttpError(409, `Cannot reduce stock below 0 (current: ${item.stock_qty})`);
        }
        const saved = await tx.get(
          `UPDATE inventory_items SET stock_qty = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING *`,
          [nextQty, id]
        );
        await tx.run(
          `INSERT INTO stock_movements (item_id, user_id, movement_type, quantity_delta, balance_after, reference_type, notes)
           VALUES (?, ?, ?, ?, ?, 'Manual Adjustment', ?)`,
          [id, user.id, movementType, delta, nextQty, b.notes || '']
        );
        return saved;
      });
      await logAudit(db, user, 'STOCK_ADJUST', 'inventory', id, `${movementType} ${qty} on ${updated.sku} -> balance ${updated.stock_qty}`);
      return json(res, 200, { item: updated });
    }

    if (pathname === '/api/stock-movements' && method === 'GET') {
      requirePerm(user, 'inventory:read');
      const itemIdParam = url.searchParams.get('item_id');
      const itemId = itemIdParam ? Number(itemIdParam) : null;
      const rows = await db.all(
        `SELECT sm.*, ii.sku, ii.name AS item_name, u.name AS user_name
         FROM stock_movements sm
         JOIN inventory_items ii ON ii.id = sm.item_id
         LEFT JOIN users u ON u.id = sm.user_id
         WHERE (? IS NULL OR sm.item_id = ?)
         ORDER BY sm.id DESC
         LIMIT 100`,
        [itemId, itemId]
      );
      return json(res, 200, { items: rows });
    }

    // ---------------------------------------------------------
    // Software Licenses & Renewals
    // ---------------------------------------------------------
    if (pathname === '/api/licenses' && method === 'GET') {
      requirePerm(user, 'licenses:read');
      const rows = await db.all(
        `SELECT l.*, c.full_name AS contact_name, co.name AS company_name, ii.sku
         FROM licenses l
         LEFT JOIN contacts c ON c.id = l.contact_id
         LEFT JOIN companies co ON co.id = l.company_id
         LEFT JOIN inventory_items ii ON ii.id = l.item_id
         ORDER BY l.renewal_date ASC, l.id DESC`
      );
      return json(res, 200, { items: rows });
    }

    if (pathname === '/api/licenses' && method === 'POST') {
      requirePerm(user, 'licenses:write');
      const b = await readJsonBody(req);
      if (!b.product_name?.trim()) throw new HttpError(400, 'Product name is required');
      const item = await db.get(
        `INSERT INTO licenses (contact_id, company_id, item_id, product_name, license_key, seats, billing_cycle, start_date, renewal_date, annual_value, status, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [
          b.contact_id || null,
          b.company_id || null,
          b.item_id || null,
          b.product_name.trim(),
          b.license_key || '',
          Number(b.seats || 1),
          b.billing_cycle || 'Annual',
          b.start_date || new Date().toISOString().slice(0, 10),
          b.renewal_date || '',
          Number(b.annual_value || 0),
          b.status || 'Active',
          b.notes || '',
        ]
      );
      await logAudit(db, user, 'CREATE', 'license', item.id, `Added license ${b.product_name.trim()}`);
      return json(res, 201, { item });
    }

    const licMatch = pathname.match(/^\/api\/licenses\/(\d+)$/);
    if (licMatch) {
      const id = Number(licMatch[1]);
      if (method === 'PATCH') {
        requirePerm(user, 'licenses:write');
        const ex = await db.get(`SELECT * FROM licenses WHERE id = ?`, [id]);
        if (!ex) throw new HttpError(404, 'License not found');
        const b = await readJsonBody(req);
        const item = await db.get(
          `UPDATE licenses SET
            contact_id = ?, company_id = ?, product_name = ?, license_key = ?, seats = ?,
            billing_cycle = ?, start_date = ?, renewal_date = ?, annual_value = ?, status = ?, notes = ?
           WHERE id = ? RETURNING *`,
          [
            b.contact_id === undefined ? ex.contact_id : (b.contact_id || null),
            b.company_id === undefined ? ex.company_id : (b.company_id || null),
            b.product_name ?? ex.product_name,
            b.license_key ?? ex.license_key,
            b.seats === undefined ? ex.seats : Number(b.seats),
            b.billing_cycle ?? ex.billing_cycle,
            b.start_date ?? ex.start_date,
            b.renewal_date ?? ex.renewal_date,
            b.annual_value === undefined ? ex.annual_value : Number(b.annual_value),
            b.status ?? ex.status,
            b.notes ?? ex.notes,
            id,
          ]
        );
        await logAudit(db, user, 'UPDATE', 'license', id, `Updated license ${b.product_name ?? ex.product_name}`);
        return json(res, 200, { item });
      }
      if (method === 'DELETE') {
        requirePerm(user, '*');
        await db.run(`DELETE FROM licenses WHERE id = ?`, [id]);
        await logAudit(db, user, 'DELETE', 'license', id, `Deleted license #${id}`);
        return json(res, 200, { ok: true });
      }
    }

    // ---------------------------------------------------------
    // Deals (Sales Pipeline)
    // ---------------------------------------------------------
    if (pathname === '/api/deals' && method === 'GET') {
      requirePerm(user, 'deals:read');
      const rows = await db.all(
        `SELECT d.*, c.full_name AS contact_name, co.name AS company_name, u.name AS owner_name
         FROM deals d
         LEFT JOIN contacts c ON c.id = d.contact_id
         LEFT JOIN companies co ON co.id = d.company_id
         LEFT JOIN users u ON u.id = d.owner_id
         ORDER BY d.id DESC`
      );
      return json(res, 200, { items: rows });
    }

    if (pathname === '/api/deals' && method === 'POST') {
      requirePerm(user, 'deals:write');
      const b = await readJsonBody(req);
      if (!b.title?.trim()) throw new HttpError(400, 'Deal title is required');
      const item = await db.get(
        `INSERT INTO deals (title, contact_id, company_id, owner_id, stage, value, probability, expected_close_date, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [
          b.title.trim(),
          b.contact_id || null,
          b.company_id || null,
          b.owner_id || user.id,
          b.stage || 'New Lead',
          Number(b.value || 0),
          Number(b.probability ?? 25),
          b.expected_close_date || '',
          b.notes || '',
        ]
      );
      await logAudit(db, user, 'CREATE', 'deal', item.id, `Created deal ${b.title.trim()}`);
      return json(res, 201, { item });
    }

    const dealMatch = pathname.match(/^\/api\/deals\/(\d+)$/);
    if (dealMatch) {
      const id = Number(dealMatch[1]);
      if (method === 'PATCH') {
        requirePerm(user, 'deals:write');
        const ex = await db.get(`SELECT * FROM deals WHERE id = ?`, [id]);
        if (!ex) throw new HttpError(404, 'Deal not found');
        const b = await readJsonBody(req);
        const item = await db.get(
          `UPDATE deals SET
            title = ?, contact_id = ?, company_id = ?, owner_id = ?, stage = ?,
            value = ?, probability = ?, expected_close_date = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
           WHERE id = ? RETURNING *`,
          [
            b.title ?? ex.title,
            b.contact_id === undefined ? ex.contact_id : (b.contact_id || null),
            b.company_id === undefined ? ex.company_id : (b.company_id || null),
            b.owner_id === undefined ? ex.owner_id : b.owner_id,
            b.stage ?? ex.stage,
            b.value === undefined ? ex.value : Number(b.value),
            b.probability === undefined ? ex.probability : Number(b.probability),
            b.expected_close_date ?? ex.expected_close_date,
            b.notes ?? ex.notes,
            id,
          ]
        );
        await logAudit(db, user, 'UPDATE', 'deal', id, `Deal "${b.title ?? ex.title}" -> ${b.stage ?? ex.stage}`);
        return json(res, 200, { item });
      }
      if (method === 'DELETE') {
        requirePerm(user, '*');
        await db.run(`DELETE FROM deals WHERE id = ?`, [id]);
        await logAudit(db, user, 'DELETE', 'deal', id, `Deleted deal #${id}`);
        return json(res, 200, { ok: true });
      }
    }

    const dealConvertMatch = pathname.match(/^\/api\/deals\/(\d+)\/convert$/);
    if (dealConvertMatch && method === 'POST') {
      requirePerm(user, 'orders:write');
      const id = Number(dealConvertMatch[1]);
      const b = await readJsonBody(req);
      const docType = b.doc_type === 'Invoice' ? 'Invoice' : 'Quote';
      const deal = await db.get(`SELECT * FROM deals WHERE id = ?`, [id]);
      if (!deal) throw new HttpError(404, 'Deal not found');

      const settings = await getSettingsMap(db);
      const prefix = docType === 'Invoice' ? (settings.invoice_prefix || 'ZTL-INV-') : (settings.quote_prefix || 'ZTL-QT-');
      const orderNumber = await nextCode(db, 'orders', 'order_number', prefix);
      const taxRate = Number(settings.default_tax_rate || 0);
      const issueDate = new Date().toISOString().slice(0, 10);
      const dueDate = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

      const created = await db.transaction(async (tx) => {
        const subtotal = Number(deal.value || 0);
        const taxAmount = Number(((subtotal * taxRate) / 100).toFixed(2));
        const total = Number((subtotal + taxAmount).toFixed(2));
        const ord = await tx.get(
          `INSERT INTO orders (order_number, doc_type, status, contact_id, company_id, deal_id, owner_id, issue_date, due_date, subtotal, discount_amount, tax_rate, tax_amount, total, notes)
           VALUES (?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?) RETURNING *`,
          [orderNumber, docType, deal.contact_id, deal.company_id, deal.id, user.id, issueDate, dueDate, subtotal, taxRate, taxAmount, total, `Converted from Deal: ${deal.title}`]
        );

        if (subtotal > 0) {
          await tx.run(
            `INSERT INTO order_items (order_id, inventory_item_id, description, item_type, quantity, unit_price, line_total)
             VALUES (?, NULL, ?, 'Service', 1, ?, ?)`,
            [ord.id, deal.title, subtotal, subtotal]
          );
        }
        return ord;
      });

      await logAudit(db, user, 'CONVERT_DEAL', 'order', created.id, `Converted deal "${deal.title}" to ${docType} ${created.order_number}`);
      return json(res, 201, { item: created });
    }

    // ---------------------------------------------------------
    // Orders, Quotes & Invoices
    // ---------------------------------------------------------
    if (pathname === '/api/orders' && method === 'GET') {
      requirePerm(user, 'orders:read');
      const docType = (url.searchParams.get('doc_type') || '').trim();
      const rows = await db.all(
        `SELECT o.*, c.full_name AS contact_name, c.email AS contact_email, co.name AS company_name, u.name AS owner_name
         FROM orders o
         LEFT JOIN contacts c ON c.id = o.contact_id
         LEFT JOIN companies co ON co.id = o.company_id
         LEFT JOIN users u ON u.id = o.owner_id
         WHERE (? = '' OR o.doc_type = ?)
         ORDER BY o.id DESC`,
        [docType, docType]
      );
      return json(res, 200, { items: rows });
    }

    if (pathname === '/api/orders' && method === 'POST') {
      requirePerm(user, 'orders:write');
      const b = await readJsonBody(req);
      const docType = b.doc_type === 'Invoice' ? 'Invoice' : 'Quote';
      const status = b.status || 'Draft';
      const lineItems = Array.isArray(b.items) ? b.items : [];
      if (lineItems.length === 0) {
        throw new HttpError(400, 'At least one line item is required');
      }

      const settings = await getSettingsMap(db);
      const prefix = docType === 'Invoice' ? (settings.invoice_prefix || 'ZTL-INV-') : (settings.quote_prefix || 'ZTL-QT-');
      const orderNumber = await nextCode(db, 'orders', 'order_number', prefix);

      const created = await db.transaction(async (tx) => {
        let subtotal = 0;
        const normalizedLines = lineItems.map((li) => {
          const qty = Math.max(1, Number(li.quantity || 1));
          const price = Math.max(0, Number(li.unit_price || 0));
          const lineTotal = Number((qty * price).toFixed(2));
          subtotal += lineTotal;
          return {
            inventory_item_id: li.inventory_item_id || null,
            description: String(li.description || 'Item').trim(),
            item_type: li.item_type || 'Hardware',
            quantity: qty,
            unit_price: price,
            line_total: lineTotal,
          };
        });

        const discount = Math.max(0, Number(b.discount_amount || 0));
        const taxRate = Number(b.tax_rate ?? settings.default_tax_rate ?? 0);
        const taxable = Math.max(0, subtotal - discount);
        const taxAmount = Number(((taxable * taxRate) / 100).toFixed(2));
        const total = Number((taxable + taxAmount).toFixed(2));
        const issueDate = b.issue_date || new Date().toISOString().slice(0, 10);
        const dueDate = b.due_date || new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

        const ord = await tx.get(
          `INSERT INTO orders (order_number, doc_type, status, contact_id, company_id, deal_id, owner_id, issue_date, due_date, subtotal, discount_amount, tax_rate, tax_amount, total, notes)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
          [
            orderNumber,
            docType,
            status,
            b.contact_id || null,
            b.company_id || null,
            b.deal_id || null,
            b.owner_id || user.id,
            issueDate,
            dueDate,
            Number(subtotal.toFixed(2)),
            discount,
            taxRate,
            taxAmount,
            total,
            b.notes || '',
          ]
        );

        for (const li of normalizedLines) {
          await tx.run(
            `INSERT INTO order_items (order_id, inventory_item_id, description, item_type, quantity, unit_price, line_total)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [
              ord.id,
              li.inventory_item_id,
              li.description,
              li.item_type,
              li.quantity,
              li.unit_price,
              li.line_total,
            ]
          );
        }

        if (docType === 'Invoice' && ['Sent', 'Approved', 'Paid'].includes(status)) {
          await deductStockForOrder(tx, ord.id, user);
        }

        return await tx.get(`SELECT * FROM orders WHERE id = ?`, [ord.id]);
      });

      await logAudit(db, user, 'CREATE', 'order', created.id, `Created ${created.doc_type} ${created.order_number} ($${created.total})`);
      return json(res, 201, { item: created });
    }

    const orderMatch = pathname.match(/^\/api\/orders\/(\d+)$/);
    if (orderMatch) {
      const id = Number(orderMatch[1]);
      if (method === 'GET') {
        requirePerm(user, 'orders:read');
        const order = await db.get(
          `SELECT o.*, c.full_name AS contact_name, c.email AS contact_email, c.phone AS contact_phone,
                  co.name AS company_name, co.address AS company_address, co.email AS company_email,
                  u.name AS owner_name
           FROM orders o
           LEFT JOIN contacts c ON c.id = o.contact_id
           LEFT JOIN companies co ON co.id = o.company_id
           LEFT JOIN users u ON u.id = o.owner_id
           WHERE o.id = ?`,
          [id]
        );
        if (!order) throw new HttpError(404, 'Order not found');
        const items = await db.all(
          `SELECT oi.*, ii.sku FROM order_items oi
           LEFT JOIN inventory_items ii ON ii.id = oi.inventory_item_id
           WHERE oi.order_id = ?`,
          [id]
        );
        return json(res, 200, { order, items, settings: await getSettingsMap(db) });
      }

      if (method === 'PATCH') {
        requirePerm(user, 'orders:write');
        const b = await readJsonBody(req);
        const updated = await db.transaction(async (tx) => {
          const ex = await tx.get(`SELECT * FROM orders WHERE id = ?`, [id]);
          if (!ex) throw new HttpError(404, 'Order not found');
          const nextStatus = b.status ?? ex.status;
          const nextDocType = b.doc_type ?? ex.doc_type;

          if (Array.isArray(b.items)) {
            if (b.items.length === 0) throw new HttpError(400, 'Order must contain at least one item');
            await tx.run(`DELETE FROM order_items WHERE order_id = ?`, [id]);
            let subtotal = 0;
            for (const li of b.items) {
              const qty = Math.max(1, Number(li.quantity || 1));
              const price = Math.max(0, Number(li.unit_price || 0));
              const lineTotal = Number((qty * price).toFixed(2));
              subtotal += lineTotal;
              await tx.run(
                `INSERT INTO order_items (order_id, inventory_item_id, description, item_type, quantity, unit_price, line_total)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [id, li.inventory_item_id || null, String(li.description || 'Item').trim(), li.item_type || 'Hardware', qty, price, lineTotal]
              );
            }
            const discount = Math.max(0, Number(b.discount_amount ?? ex.discount_amount));
            const taxRate = Number(b.tax_rate ?? ex.tax_rate);
            const taxable = Math.max(0, subtotal - discount);
            const taxAmount = Number(((taxable * taxRate) / 100).toFixed(2));
            const total = Number((taxable + taxAmount).toFixed(2));
            await tx.run(
              `UPDATE orders SET subtotal = ?, discount_amount = ?, tax_rate = ?, tax_amount = ?, total = ? WHERE id = ?`,
              [Number(subtotal.toFixed(2)), discount, taxRate, taxAmount, total, id]
            );
          }

          await tx.run(
            `UPDATE orders SET
              doc_type = ?, status = ?, contact_id = ?, company_id = ?, issue_date = ?, due_date = ?, notes = ?, updated_at = CURRENT_TIMESTAMP
             WHERE id = ?`,
            [
              nextDocType,
              nextStatus,
              b.contact_id === undefined ? ex.contact_id : (b.contact_id || null),
              b.company_id === undefined ? ex.company_id : (b.company_id || null),
              b.issue_date ?? ex.issue_date,
              b.due_date ?? ex.due_date,
              b.notes ?? ex.notes,
              id,
            ]
          );

          if (nextDocType === 'Invoice' && ['Sent', 'Approved', 'Paid'].includes(nextStatus) && !ex.stock_deducted) {
            await deductStockForOrder(tx, id, user);
          }

          return await tx.get(`SELECT * FROM orders WHERE id = ?`, [id]);
        });
        await logAudit(db, user, 'UPDATE', 'order', id, `${updated.doc_type} ${updated.order_number} -> ${updated.status}`);
        return json(res, 200, { item: updated });
      }

      if (method === 'DELETE') {
        requirePerm(user, '*');
        const ex = await db.get(`SELECT * FROM orders WHERE id = ?`, [id]);
        if (!ex) throw new HttpError(404, 'Order not found');
        await db.run(`DELETE FROM orders WHERE id = ?`, [id]);
        await logAudit(db, user, 'DELETE', 'order', id, `Deleted ${ex.doc_type} ${ex.order_number}`);
        return json(res, 200, { ok: true });
      }
    }

    const orderConvertMatch = pathname.match(/^\/api\/orders\/(\d+)\/convert-invoice$/);
    if (orderConvertMatch && method === 'POST') {
      requirePerm(user, 'orders:write');
      const id = Number(orderConvertMatch[1]);
      const created = await db.transaction(async (tx) => {
        const quote = await tx.get(`SELECT * FROM orders WHERE id = ?`, [id]);
        if (!quote) throw new HttpError(404, 'Quote not found');
        const settings = await getSettingsMap(tx);
        const orderNumber = await nextCode(tx, 'orders', 'order_number', settings.invoice_prefix || 'ZTL-INV-');
        const issueDate = new Date().toISOString().slice(0, 10);
        const dueDate = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

        const inv = await tx.get(
          `INSERT INTO orders (order_number, doc_type, status, contact_id, company_id, deal_id, owner_id, issue_date, due_date, subtotal, discount_amount, tax_rate, tax_amount, total, notes)
           VALUES (?, 'Invoice', 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
          [
            orderNumber,
            quote.contact_id,
            quote.company_id,
            quote.deal_id,
            user.id,
            issueDate,
            dueDate,
            quote.subtotal,
            quote.discount_amount,
            quote.tax_rate,
            quote.tax_amount,
            quote.total,
            `Converted from Quote ${quote.order_number}. ${quote.notes}`.trim(),
          ]
        );
        const lines = await tx.all(`SELECT * FROM order_items WHERE order_id = ?`, [id]);
        for (const li of lines) {
          await tx.run(
            `INSERT INTO order_items (order_id, inventory_item_id, description, item_type, quantity, unit_price, line_total)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [inv.id, li.inventory_item_id, li.description, li.item_type, li.quantity, li.unit_price, li.line_total]
          );
        }
        await tx.run(`UPDATE orders SET status = 'Approved', updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [id]);
        return inv;
      });
      await logAudit(db, user, 'CONVERT_QUOTE', 'order', created.id, `Converted Quote #${id} to Invoice ${created.order_number}`);
      return json(res, 201, { item: created });
    }

    // ---------------------------------------------------------
    // Service, Installation & Repair Tickets
    // ---------------------------------------------------------
    if (pathname === '/api/tickets' && method === 'GET') {
      requirePerm(user, 'tickets:read');
      const status = (url.searchParams.get('status') || '').trim();
      const rows = await db.all(
        `SELECT t.*, c.full_name AS contact_name, co.name AS company_name, u.name AS assignee_name
         FROM tickets t
         LEFT JOIN contacts c ON c.id = t.contact_id
         LEFT JOIN companies co ON co.id = t.company_id
         LEFT JOIN users u ON u.id = t.assigned_to
         WHERE (? = '' OR t.status = ?)
         ORDER BY CASE t.priority WHEN 'Urgent' THEN 1 WHEN 'High' THEN 2 WHEN 'Medium' THEN 3 ELSE 4 END, t.id DESC`,
        [status, status]
      );
      return json(res, 200, { items: rows });
    }

    if (pathname === '/api/tickets' && method === 'POST') {
      requirePerm(user, 'tickets:write');
      const b = await readJsonBody(req);
      if (!b.title?.trim()) throw new HttpError(400, 'Ticket title is required');
      const settings = await getSettingsMap(db);
      const ticketNumber = await nextCode(db, 'tickets', 'ticket_number', settings.ticket_prefix || 'ZTL-TKT-');
      const item = await db.get(
        `INSERT INTO tickets (ticket_number, title, category, priority, status, contact_id, company_id, assigned_to, due_date, labor_hours, labor_rate, description, resolution_notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [
          ticketNumber,
          b.title.trim(),
          b.category || 'Support',
          b.priority || 'Medium',
          b.status || 'Open',
          b.contact_id || null,
          b.company_id || null,
          b.assigned_to || user.id,
          b.due_date || '',
          Number(b.labor_hours || 0),
          Number(b.labor_rate ?? 110),
          b.description || '',
          b.resolution_notes || '',
        ]
      );
      await logAudit(db, user, 'CREATE', 'ticket', item.id, `Opened ticket ${ticketNumber}: ${b.title.trim()}`);
      return json(res, 201, { item });
    }

    const ticketMatch = pathname.match(/^\/api\/tickets\/(\d+)$/);
    if (ticketMatch) {
      const id = Number(ticketMatch[1]);
      if (method === 'GET') {
        requirePerm(user, 'tickets:read');
        const ticket = await db.get(
          `SELECT t.*, c.full_name AS contact_name, co.name AS company_name, u.name AS assignee_name
           FROM tickets t
           LEFT JOIN contacts c ON c.id = t.contact_id
           LEFT JOIN companies co ON co.id = t.company_id
           LEFT JOIN users u ON u.id = t.assigned_to
           WHERE t.id = ?`,
          [id]
        );
        if (!ticket) throw new HttpError(404, 'Ticket not found');
        const parts = await db.all(
          `SELECT tp.*, ii.sku, ii.name AS item_name, u.name AS added_by_name
           FROM ticket_parts tp
           JOIN inventory_items ii ON ii.id = tp.inventory_item_id
           LEFT JOIN users u ON u.id = tp.added_by
           WHERE tp.ticket_id = ?
           ORDER BY tp.id DESC`,
          [id]
        );
        return json(res, 200, { ticket, parts });
      }
      if (method === 'PATCH') {
        requirePerm(user, 'tickets:write');
        const ex = await db.get(`SELECT * FROM tickets WHERE id = ?`, [id]);
        if (!ex) throw new HttpError(404, 'Ticket not found');
        const b = await readJsonBody(req);
        const item = await db.get(
          `UPDATE tickets SET
            title = ?, category = ?, priority = ?, status = ?, contact_id = ?, company_id = ?,
            assigned_to = ?, due_date = ?, labor_hours = ?, labor_rate = ?, description = ?, resolution_notes = ?,
            updated_at = CURRENT_TIMESTAMP
           WHERE id = ? RETURNING *`,
          [
            b.title ?? ex.title,
            b.category ?? ex.category,
            b.priority ?? ex.priority,
            b.status ?? ex.status,
            b.contact_id === undefined ? ex.contact_id : (b.contact_id || null),
            b.company_id === undefined ? ex.company_id : (b.company_id || null),
            b.assigned_to === undefined ? ex.assigned_to : (b.assigned_to || null),
            b.due_date ?? ex.due_date,
            b.labor_hours === undefined ? ex.labor_hours : Number(b.labor_hours),
            b.labor_rate === undefined ? ex.labor_rate : Number(b.labor_rate),
            b.description ?? ex.description,
            b.resolution_notes ?? ex.resolution_notes,
            id,
          ]
        );
        await logAudit(db, user, 'UPDATE', 'ticket', id, `Ticket ${ex.ticket_number} -> ${b.status ?? ex.status}`);
        return json(res, 200, { item });
      }
      if (method === 'DELETE') {
        requirePerm(user, '*');
        await db.run(`DELETE FROM tickets WHERE id = ?`, [id]);
        await logAudit(db, user, 'DELETE', 'ticket', id, `Deleted ticket #${id}`);
        return json(res, 200, { ok: true });
      }
    }

    const ticketPartsMatch = pathname.match(/^\/api\/tickets\/(\d+)\/parts$/);
    if (ticketPartsMatch && method === 'POST') {
      requirePerm(user, 'inventory:consume');
      const ticketId = Number(ticketPartsMatch[1]);
      const b = await readJsonBody(req);
      const itemId = Number(b.inventory_item_id);
      const qty = Math.max(1, parseInt(b.quantity || 1, 10));

      const added = await db.transaction(async (tx) => {
        const ticket = await tx.get(`SELECT * FROM tickets WHERE id = ?`, [ticketId]);
        if (!ticket) throw new HttpError(404, 'Ticket not found');
        const item = await tx.get(`SELECT * FROM inventory_items WHERE id = ?`, [itemId]);
        if (!item) throw new HttpError(404, 'Inventory item not found');
        if (item.item_type === 'Hardware' && item.stock_qty < qty) {
          throw new HttpError(409, `Insufficient stock for ${item.name} (available: ${item.stock_qty})`);
        }
        if (item.item_type === 'Hardware') {
          const nextQty = Number(item.stock_qty) - qty;
          await tx.run(
            `UPDATE inventory_items SET stock_qty = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [nextQty, itemId]
          );
          await tx.run(
            `INSERT INTO stock_movements (item_id, user_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, notes)
             VALUES (?, ?, 'TICKET_USE', ?, ?, 'ticket', ?, ?)`,
            [itemId, user.id, -qty, nextQty, ticketId, `Used in Ticket ${ticket.ticket_number}`]
          );
        }
        const inserted = await tx.get(
          `INSERT INTO ticket_parts (ticket_id, inventory_item_id, quantity, unit_price, added_by)
           VALUES (?, ?, ?, ?, ?) RETURNING id`,
          [ticketId, itemId, qty, Number(b.unit_price ?? item.sell_price), user.id]
        );
        return { id: inserted.id, ticketNumber: ticket.ticket_number, sku: item.sku };
      });
      await logAudit(db, user, 'TICKET_PART_ADD', 'ticket', ticketId, `Added ${qty}x ${added.sku} to ${added.ticketNumber}`);
      return json(res, 201, { id: added.id });
    }

    const ticketPartDelMatch = pathname.match(/^\/api\/tickets\/(\d+)\/parts\/(\d+)$/);
    if (ticketPartDelMatch && method === 'DELETE') {
      requirePerm(user, 'inventory:consume');
      const ticketId = Number(ticketPartDelMatch[1]);
      const partId = Number(ticketPartDelMatch[2]);
      await db.transaction(async (tx) => {
        const tp = await tx.get(`SELECT * FROM ticket_parts WHERE id = ? AND ticket_id = ?`, [partId, ticketId]);
        if (!tp) throw new HttpError(404, 'Ticket part not found');
        const item = await tx.get(`SELECT * FROM inventory_items WHERE id = ?`, [tp.inventory_item_id]);
        const ticket = await tx.get(`SELECT ticket_number FROM tickets WHERE id = ?`, [ticketId]);
        if (item && item.item_type === 'Hardware') {
          const nextQty = Number(item.stock_qty) + Number(tp.quantity);
          await tx.run(
            `UPDATE inventory_items SET stock_qty = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [nextQty, item.id]
          );
          await tx.run(
            `INSERT INTO stock_movements (item_id, user_id, movement_type, quantity_delta, balance_after, reference_type, reference_id, notes)
             VALUES (?, ?, 'ADJUST', ?, ?, 'ticket', ?, ?)`,
            [item.id, user.id, Number(tp.quantity), nextQty, ticketId, `Returned unused part from ${ticket?.ticket_number || 'ticket'}`]
          );
        }
        await tx.run(`DELETE FROM ticket_parts WHERE id = ?`, [partId]);
      });
      await logAudit(db, user, 'TICKET_PART_REMOVE', 'ticket', ticketId, `Removed part #${partId} and restored stock`);
      return json(res, 200, { ok: true });
    }

    const ticketInvMatch = pathname.match(/^\/api\/tickets\/(\d+)\/generate-invoice$/);
    if (ticketInvMatch && method === 'POST') {
      requirePerm(user, 'orders:write');
      const ticketId = Number(ticketInvMatch[1]);
      const created = await db.transaction(async (tx) => {
        const ticket = await tx.get(`SELECT * FROM tickets WHERE id = ?`, [ticketId]);
        if (!ticket) throw new HttpError(404, 'Ticket not found');
        const parts = await tx.all(
          `SELECT tp.*, ii.name AS item_name, ii.item_type
           FROM ticket_parts tp
           JOIN inventory_items ii ON ii.id = tp.inventory_item_id
           WHERE tp.ticket_id = ?`,
          [ticketId]
        );

        const settings = await getSettingsMap(tx);
        const orderNumber = await nextCode(tx, 'orders', 'order_number', settings.invoice_prefix || 'ZTL-INV-');
        const taxRate = Number(settings.default_tax_rate || 0);
        const issueDate = new Date().toISOString().slice(0, 10);
        const dueDate = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);

        const lines = [];
        for (const p of parts) {
          lines.push({
            inventory_item_id: p.inventory_item_id,
            description: p.item_name,
            item_type: p.item_type,
            quantity: p.quantity,
            unit_price: p.unit_price,
            line_total: Number((p.quantity * p.unit_price).toFixed(2)),
          });
        }
        if (ticket.labor_hours > 0) {
          lines.push({
            inventory_item_id: null,
            description: `${ticket.category} Labor — ${ticket.title} (${ticket.labor_hours} hrs)`,
            item_type: 'Service',
            quantity: 1,
            unit_price: Number((ticket.labor_hours * ticket.labor_rate).toFixed(2)),
            line_total: Number((ticket.labor_hours * ticket.labor_rate).toFixed(2)),
          });
        }
        if (lines.length === 0) {
          lines.push({
            inventory_item_id: null,
            description: `Service Fee — ${ticket.title}`,
            item_type: 'Service',
            quantity: 1,
            unit_price: ticket.labor_rate,
            line_total: ticket.labor_rate,
          });
        }

        const subtotal = Number(lines.reduce((s, l) => s + l.line_total, 0).toFixed(2));
        const taxAmount = Number(((subtotal * taxRate) / 100).toFixed(2));
        const total = Number((subtotal + taxAmount).toFixed(2));

        const inv = await tx.get(
          `INSERT INTO orders (order_number, doc_type, status, contact_id, company_id, owner_id, issue_date, due_date, subtotal, discount_amount, tax_rate, tax_amount, total, stock_deducted, notes)
           VALUES (?, 'Invoice', 'Draft', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, 1, ?) RETURNING *`,
          [
            orderNumber,
            ticket.contact_id,
            ticket.company_id,
            user.id,
            issueDate,
            dueDate,
            subtotal,
            taxRate,
            taxAmount,
            total,
            `Generated from Service Ticket ${ticket.ticket_number}`,
          ]
        );

        for (const li of lines) {
          await tx.run(
            `INSERT INTO order_items (order_id, inventory_item_id, description, item_type, quantity, unit_price, line_total)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [inv.id, li.inventory_item_id, li.description, li.item_type, li.quantity, li.unit_price, li.line_total]
          );
        }
        return inv;
      });
      await logAudit(db, user, 'TICKET_INVOICE', 'order', created.id, `Generated Invoice ${created.order_number} from Ticket #${ticketId}`);
      return json(res, 201, { item: created });
    }

    // ---------------------------------------------------------
    // Tasks
    // ---------------------------------------------------------
    if (pathname === '/api/tasks' && method === 'GET') {
      requirePerm(user, 'tasks:read');
      const rows = await db.all(
        `SELECT t.*, u.name AS assignee_name, c.name AS creator_name
         FROM tasks t
         LEFT JOIN users u ON u.id = t.assigned_to
         LEFT JOIN users c ON c.id = t.created_by
         ORDER BY CASE t.status WHEN 'Todo' THEN 1 WHEN 'In Progress' THEN 2 ELSE 3 END,
                  CASE t.priority WHEN 'High' THEN 1 WHEN 'Medium' THEN 2 ELSE 3 END,
                  t.due_date ASC`
      );
      return json(res, 200, { items: rows });
    }

    if (pathname === '/api/tasks' && method === 'POST') {
      requirePerm(user, 'tasks:write');
      const b = await readJsonBody(req);
      if (!b.title?.trim()) throw new HttpError(400, 'Task title is required');
      const item = await db.get(
        `INSERT INTO tasks (title, status, priority, due_date, assigned_to, created_by, linked_type, linked_id, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        [
          b.title.trim(),
          b.status || 'Todo',
          b.priority || 'Medium',
          b.due_date || '',
          b.assigned_to || user.id,
          user.id,
          b.linked_type || '',
          b.linked_id || null,
          b.notes || '',
        ]
      );
      await logAudit(db, user, 'CREATE', 'task', item.id, `Created task "${b.title.trim()}"`);
      return json(res, 201, { item });
    }

    const taskMatch = pathname.match(/^\/api\/tasks\/(\d+)$/);
    if (taskMatch) {
      const id = Number(taskMatch[1]);
      if (method === 'PATCH') {
        requirePerm(user, 'tasks:write');
        const ex = await db.get(`SELECT * FROM tasks WHERE id = ?`, [id]);
        if (!ex) throw new HttpError(404, 'Task not found');
        const b = await readJsonBody(req);
        const item = await db.get(
          `UPDATE tasks SET title = ?, status = ?, priority = ?, due_date = ?, assigned_to = ?, notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? RETURNING *`,
          [
            b.title ?? ex.title,
            b.status ?? ex.status,
            b.priority ?? ex.priority,
            b.due_date ?? ex.due_date,
            b.assigned_to === undefined ? ex.assigned_to : b.assigned_to,
            b.notes ?? ex.notes,
            id,
          ]
        );
        return json(res, 200, { item });
      }
      if (method === 'DELETE') {
        requirePerm(user, 'tasks:write');
        await db.run(`DELETE FROM tasks WHERE id = ?`, [id]);
        return json(res, 200, { ok: true });
      }
    }

    // ---------------------------------------------------------
    // Admin: Employees, Settings & Audit Logs
    // ---------------------------------------------------------
    if (pathname === '/api/users' && method === 'GET') {
      requirePerm(user, '*');
      const items = await db.all(
        `SELECT id, name, email, role, title, phone, active, created_at FROM users ORDER BY id ASC`
      );
      return json(res, 200, { items });
    }

    if (pathname === '/api/users' && method === 'POST') {
      requirePerm(user, '*');
      const b = await readJsonBody(req);
      if (!b.name?.trim() || !b.email?.trim() || !b.password) {
        throw new HttpError(400, 'Name, email, and initial password are required');
      }
      if (String(b.password).length < 6) {
        throw new HttpError(400, 'Password must be at least 6 characters');
      }
      const item = await db.get(
        `INSERT INTO users (name, email, password_hash, role, title, phone, active)
         VALUES (?, ?, ?, ?, ?, ?, 1)
         RETURNING id, name, email, role, title, phone, active, created_at`,
        [
          b.name.trim(),
          b.email.trim().toLowerCase(),
          hashPassword(b.password),
          b.role || 'sales',
          b.title || '',
          b.phone || '',
        ]
      );
      await logAudit(db, user, 'CREATE_USER', 'user', item.id, `Added employee ${b.name.trim()} (${b.role || 'sales'})`);
      return json(res, 201, { item });
    }

    const userMatch = pathname.match(/^\/api\/users\/(\d+)$/);
    if (userMatch && method === 'PATCH') {
      requirePerm(user, '*');
      const id = Number(userMatch[1]);
      const ex = await db.get(`SELECT * FROM users WHERE id = ?`, [id]);
      if (!ex) throw new HttpError(404, 'Employee not found');
      const b = await readJsonBody(req);
      if (id === user.id && b.active === false) {
        throw new HttpError(400, 'You cannot deactivate your own admin account');
      }
      await db.run(
        `UPDATE users SET name = ?, role = ?, title = ?, phone = ?, active = ? WHERE id = ?`,
        [
          b.name ?? ex.name,
          b.role ?? ex.role,
          b.title ?? ex.title,
          b.phone ?? ex.phone,
          b.active === undefined ? ex.active : (b.active ? 1 : 0),
          id,
        ]
      );
      if (b.new_password && String(b.new_password).length >= 6) {
        await db.run(`UPDATE users SET password_hash = ? WHERE id = ?`, [hashPassword(b.new_password), id]);
      }
      await logAudit(db, user, 'UPDATE_USER', 'user', id, `Updated employee ${b.name ?? ex.name}`);
      const item = await db.get(
        `SELECT id, name, email, role, title, phone, active, created_at FROM users WHERE id = ?`,
        [id]
      );
      return json(res, 200, { item });
    }

    if (pathname === '/api/settings' && method === 'GET') {
      return json(res, 200, { settings: await getSettingsMap(db) });
    }

    if (pathname === '/api/settings' && method === 'PATCH') {
      requirePerm(user, '*');
      const b = await readJsonBody(req);
      for (const [k, v] of Object.entries(b)) {
        if (typeof v === 'string' || typeof v === 'number') {
          await db.run(
            `INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
            [k, String(v)]
          );
        }
      }
      await logAudit(db, user, 'UPDATE_SETTINGS', 'settings', null, 'Updated Zollani Tech company settings');
      return json(res, 200, { settings: await getSettingsMap(db) });
    }

    if (pathname === '/api/audit-logs' && method === 'GET') {
      requirePerm(user, '*');
      const rows = await db.all(`SELECT * FROM audit_logs ORDER BY id DESC LIMIT 150`);
      return json(res, 200, { items: rows });
    }

    throw new HttpError(404, `Endpoint not found: ${method} ${pathname}`);
  } catch (err) {
    if (err instanceof HttpError) {
      return json(res, err.status, { error: err.message, details: err.details });
    }
    const msg = String(err.message || '');
    if (msg.includes('UNIQUE constraint failed') || err.code === '23505') {
      return json(res, 409, { error: 'A record with that unique identifier (email or SKU) already exists' });
    }
    console.error('API Error:', err);
    return json(res, 500, { error: 'Internal server error' });
  }
}
