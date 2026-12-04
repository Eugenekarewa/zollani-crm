import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createCrmServer } from '../server.js';

let server;
let db;
let baseUrl;
let tmpDir;
const adminEmail = 'admin@example.test';
const adminPassword = 'TestAdminPassword1!';
let originalAdminEmail;
let originalAdminPassword;

async function req(method, urlPath, body = null, cookie = '') {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

before(async () => {
  originalAdminEmail = process.env.ADMIN_EMAIL;
  originalAdminPassword = process.env.ADMIN_PASSWORD;
  process.env.ADMIN_EMAIL = adminEmail;
  process.env.ADMIN_PASSWORD = adminPassword;
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'zollani-crm-test-'));
  const dbPath = path.join(tmpDir, 'test.db');
  const created = await createCrmServer(dbPath);
  server = created.server;
  db = created.db;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  if (db) await db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
  if (originalAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
  else process.env.ADMIN_EMAIL = originalAdminEmail;
  if (originalAdminPassword === undefined) delete process.env.ADMIN_PASSWORD;
  else process.env.ADMIN_PASSWORD = originalAdminPassword;
});

async function loginAs(email, password) {
  const res = await req('POST', '/api/auth/login', { email, password });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie, 'Expected session cookie');
  return setCookie.split(';')[0];
}

test('Owner onboarding, Employee creation, RBAC, and Dashboard', async () => {
  const unauth = await req('GET', '/api/dashboard');
  assert.equal(unauth.status, 401);

  const adminCookie = await loginAs(adminEmail, adminPassword);

  // A clean workspace starts with one admin and no placeholder records.
  const dash = await req('GET', '/api/dashboard', null, adminCookie);
  assert.equal(dash.status, 200);
  assert.equal(dash.data.kpis.contactsCount, 0);

  // Onboard a Sales Rep and a Technician
  const addSales = await req(
    'POST',
    '/api/users',
    { name: 'Test Sales', email: 'sales@example.test', password: 'TestPassword1!', role: 'sales', title: 'Sales Rep' },
    adminCookie
  );
  assert.equal(addSales.status, 201);

  const addTech = await req(
    'POST',
    '/api/users',
    { name: 'Test Tech', email: 'tech@example.test', password: 'TestPassword1!', role: 'technician', title: 'Technician' },
    adminCookie
  );
  assert.equal(addTech.status, 201);

  const salesCookie = await loginAs('sales@example.test', 'TestPassword1!');
  const forbidden = await req('GET', '/api/users', null, salesCookie);
  assert.equal(forbidden.status, 403);
});

test('Contacts, CSV import, Interactions, and 360 profile', async () => {
  const salesCookie = await loginAs('sales@example.test', 'TestPassword1!');
  const created = await req(
    'POST',
    '/api/contacts',
    { full_name: 'Kofi Mensah', email: 'kofi@client.test', phone: '+254-700-000001', stage: 'Prospect' },
    salesCookie
  );
  assert.equal(created.status, 201);
  const contactId = created.data.item.id;

  const logInt = await req(
    'POST',
    '/api/interactions',
    { contact_id: contactId, type: 'Call', summary: 'Discussed server rack quote' },
    salesCookie
  );
  assert.equal(logInt.status, 201);

  const profile = await req('GET', `/api/contacts/${contactId}`, null, salesCookie);
  assert.equal(profile.status, 200);
  assert.equal(profile.data.interactions.length, 1);

  const imported = await req(
    'POST',
    '/api/contacts/import',
    {
      contacts: [
        { full_name: 'Amina Yusuf', company: 'Skyline Corp', email: 'amina@client.test', stage: 'Lead' },
      ],
    },
    salesCookie
  );
  assert.equal(imported.status, 201);
  assert.equal(imported.data.imported, 1);
});

test('Inventory adjustment, Quote-to-Invoice conversion, and automatic stock deduction', async () => {
  const adminCookie = await loginAs(adminEmail, adminPassword);

  const skuRes = await req(
    'POST',
    '/api/inventory',
    {
      sku: 'ZTL-HW-TEST1',
      name: 'Test Firewall Appliance',
      category: 'Security',
      item_type: 'Hardware',
      cost_price: 300,
      sell_price: 500,
      stock_qty: 5,
      reorder_level: 2,
    },
    adminCookie
  );
  assert.equal(skuRes.status, 201);
  const itemId = skuRes.data.item.id;

  // Cost price hidden from sales
  const salesCookie = await loginAs('sales@example.test', 'TestPassword1!');
  const salesInv = await req('GET', '/api/inventory', null, salesCookie);
  assert.equal(salesInv.data.items[0].cost_price, undefined);

  // Reject reducing stock below 0
  const badAdj = await req(
    'POST',
    `/api/inventory/${itemId}/adjust`,
    { movement_type: 'OUT', quantity: 10, notes: 'Too much' },
    adminCookie
  );
  assert.equal(badAdj.status, 409);

  // Create Quote -> Convert to Invoice -> Issue & Deduct 2 units
  const quoteRes = await req(
    'POST',
    '/api/orders',
    {
      doc_type: 'Quote',
      status: 'Draft',
      tax_rate: 10,
      items: [{ inventory_item_id: itemId, description: 'Test Firewall Appliance', item_type: 'Hardware', quantity: 2, unit_price: 500 }],
    },
    adminCookie
  );
  assert.equal(quoteRes.status, 201);
  assert.equal(quoteRes.data.item.total, 1100);

  const convRes = await req('POST', `/api/orders/${quoteRes.data.item.id}/convert-invoice`, null, adminCookie);
  assert.equal(convRes.status, 201);
  const invoiceId = convRes.data.item.id;
  assert.equal(convRes.data.item.stock_deducted, 0);

  const issueRes = await req('PATCH', `/api/orders/${invoiceId}`, { status: 'Sent' }, adminCookie);
  assert.equal(issueRes.status, 200);
  assert.equal(issueRes.data.item.stock_deducted, 1);

  const invAfter = await req('GET', '/api/inventory?q=ZTL-HW-TEST1', null, adminCookie);
  assert.equal(invAfter.data.items[0].stock_qty, 3);
});

test('Service Ticket parts consumption, return, and invoice generation', async () => {
  const techCookie = await loginAs('tech@example.test', 'TestPassword1!');
  const invList = await req('GET', '/api/inventory?q=ZTL-HW-TEST1', null, techCookie);
  const item = invList.data.items[0];
  const initialQty = item.stock_qty;

  const tktRes = await req(
    'POST',
    '/api/tickets',
    { title: 'Firewall Hardware Swap', category: 'Repair', priority: 'High', labor_hours: 2, labor_rate: 100 },
    techCookie
  );
  assert.equal(tktRes.status, 201);
  const ticketId = tktRes.data.item.id;

  const addPart = await req(
    'POST',
    `/api/tickets/${ticketId}/parts`,
    { inventory_item_id: item.id, quantity: 1 },
    techCookie
  );
  assert.equal(addPart.status, 201);

  let checkInv = await req('GET', '/api/inventory?q=ZTL-HW-TEST1', null, techCookie);
  assert.equal(checkInv.data.items[0].stock_qty, initialQty - 1);

  const remPart = await req('DELETE', `/api/tickets/${ticketId}/parts/${addPart.data.id}`, null, techCookie);
  assert.equal(remPart.status, 200);
  checkInv = await req('GET', '/api/inventory?q=ZTL-HW-TEST1', null, techCookie);
  assert.equal(checkInv.data.items[0].stock_qty, initialQty);

  await req('POST', `/api/tickets/${ticketId}/parts`, { inventory_item_id: item.id, quantity: 1 }, techCookie);
  const adminCookie = await loginAs(adminEmail, adminPassword);
  const genInv = await req('POST', `/api/tickets/${ticketId}/generate-invoice`, null, adminCookie);
  assert.equal(genInv.status, 201);
  assert.equal(genInv.data.item.stock_deducted, 1);
});
