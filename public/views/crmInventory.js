import {
  api,
  badgeFor,
  closeDrawer,
  closeModal,
  downloadCsv,
  esc,
  fmtDate,
  fmtMoney,
  openDrawer,
  openModal,
  parseCsv,
  toast,
} from '../lib.js';

// =========================================================================
// DASHBOARD
// =========================================================================
export async function renderDashboardView(ctx) {
  const { container, state, navigate } = ctx;
  const data = await api('/api/dashboard');
  const k = data.kpis;
  const sym = state.settings.currency_symbol || '$';
  const maxStageVal = Math.max(1, ...data.pipelineByStage.map((s) => Number(s.value || 0)));

  container.innerHTML = `
    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Active Sales Pipeline</div>
        <div class="kpi-value">${fmtMoney(k.pipelineValue, sym)}</div>
        <div class="kpi-sub">${k.openDeals} open deals • ${fmtMoney(k.wonDealsValue, sym)} won</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Paid Revenue</div>
        <div class="kpi-value" style="color:var(--success);">${fmtMoney(k.paidRevenue, sym)}</div>
        <div class="kpi-sub">${k.paidInvoicesCount} paid invoices • ${fmtMoney(k.outstandingInvoices, sym)} outstanding</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Warehouse Inventory</div>
        <div class="kpi-value">${fmtMoney(k.inventoryRetailValue, sym)}</div>
        <div class="kpi-sub">${k.hardwareSkus} hardware SKUs • <strong style="color:${k.lowStockCount ? 'var(--danger)' : 'var(--success)'};">${k.lowStockCount} low stock</strong></div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Active Service Tickets</div>
        <div class="kpi-value">${k.openTicketsCount}</div>
        <div class="kpi-sub">${k.contactsCount} contacts • ${k.companiesCount} companies</div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Sales Pipeline by Stage</h3>
          <button class="btn btn-sm" id="dash-deals-btn">Open Pipeline</button>
        </div>
        <div class="card-body">
          ${data.pipelineByStage.map((s) => {
            const pct = Math.round((Number(s.value || 0) / maxStageVal) * 100);
            return `
              <div class="bar-row">
                <div class="bar-label">${esc(s.stage)} (${s.count})</div>
                <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
                <div class="bar-val">${fmtMoney(s.value, sym)}</div>
              </div>
            `;
          }).join('') || `<div class="muted">No deals in pipeline yet.</div>`}
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Low Stock Alerts & Expiring Licenses</h3>
          <button class="btn btn-sm" id="dash-inv-btn">Manage Stock</button>
        </div>
        <div class="card-body">
          ${data.lowStockItems.length ? `
            <div style="margin-bottom:12px;">
              <div class="muted" style="font-size:11px;font-weight:700;text-transform:uppercase;margin-bottom:6px;">Hardware Below Reorder Point</div>
              ${data.lowStockItems.map((i) => `
                <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border);">
                  <span><strong>${esc(i.sku)}</strong> — ${esc(i.name)}</span>
                  <span class="badge badge-red">${i.stock_qty} left (min ${i.reorder_level})</span>
                </div>
              `).join('')}
            </div>
          ` : '<div class="badge badge-green" style="margin-bottom:10px;">All hardware SKUs healthy</div>'}

          ${data.expiringLicenses.length ? `
            <div>
              <div class="muted" style="font-size:11px;font-weight:700;text-transform:uppercase;margin-bottom:6px;">Software Renewals Due</div>
              ${data.expiringLicenses.map((l) => `
                <div style="display:flex;justify-content:space-between;padding:6px 0;border-bottom:1px solid var(--border);">
                  <span><strong>${esc(l.product_name)}</strong> (${esc(l.company_name || l.contact_name || 'Client')})</span>
                  <span class="badge badge-amber">Due ${fmtDate(l.renewal_date)}</span>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </div>
      </div>
    </div>

    <div class="grid-2">
      <div class="card">
        <div class="card-header">
          <h3 class="card-title">Priority Team Tasks</h3>
          <button class="btn btn-sm" id="dash-tasks-btn">All Tasks</button>
        </div>
        <div class="card-body">
          ${data.myTasks.map((t) => `
            <div style="display:flex;justify-content:space-between;align-items:center;padding:8px 0;border-bottom:1px solid var(--border);">
              <div>
                <strong>${esc(t.title)}</strong>
                <div class="muted" style="font-size:12px;">${esc(t.assignee_name || 'Unassigned')} • Due ${fmtDate(t.due_date)}</div>
              </div>
              ${badgeFor(t.priority)}
            </div>
          `).join('') || `<div class="muted">No open tasks</div>`}
        </div>
      </div>

      <div class="card">
        <div class="card-header"><h3 class="card-title">Recent Team Activity</h3></div>
        <div class="card-body">
          ${data.recentActivity.map((a) => `
            <div style="padding:7px 0;border-bottom:1px solid var(--border);font-size:12px;">
              <strong>${esc(a.user_name)}</strong> <span class="badge badge-gray">${esc(a.action)}</span>
              <div>${esc(a.details)} <span class="muted">• ${esc(a.created_at)}</span></div>
            </div>
          `).join('')}
        </div>
      </div>
    </div>
  `;

  container.querySelector('#dash-deals-btn').onclick = () => navigate('deals');
  container.querySelector('#dash-inv-btn').onclick = () => navigate('inventory');
  container.querySelector('#dash-tasks-btn').onclick = () => navigate('tasks');
}

// =========================================================================
// CONTACTS & COMPANIES
// =========================================================================
export async function renderContactsView(ctx) {
  const { container, state, refresh } = ctx;
  const tab = state.crmTab || 'contacts';
  const q = state.crmSearch || '';
  const stage = state.crmStage || '';

  const [contactsRes, companiesRes] = await Promise.all([
    api(`/api/contacts?q=${encodeURIComponent(q)}&stage=${encodeURIComponent(stage)}`),
    api(`/api/companies?q=${encodeURIComponent(q)}`),
  ]);

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group">
        <div class="tabs">
          <button class="tab-btn ${tab === 'contacts' ? 'active' : ''}" data-tab="contacts">Contacts (${contactsRes.items.length})</button>
          <button class="tab-btn ${tab === 'companies' ? 'active' : ''}" data-tab="companies">Companies (${companiesRes.items.length})</button>
        </div>
        <input class="input" id="crm-search-inp" style="width:220px;" placeholder="Search name, email, phone..." value="${esc(q)}" />
        ${tab === 'contacts' ? `
          <select class="select" id="crm-stage-sel" style="width:140px;">
            <option value="">All Stages</option>
            ${['Lead', 'Prospect', 'Customer', 'VIP', 'Inactive'].map((s) => `<option value="${s}" ${stage === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        ` : ''}
      </div>
      <div class="toolbar-group">
        ${tab === 'contacts' ? `
          <button class="btn" id="csv-import-btn">Import CSV</button>
          <button class="btn" id="csv-export-btn">Export CSV</button>
          <button class="btn btn-primary" id="new-contact-btn">+ Add Contact</button>
        ` : `
          <button class="btn btn-primary" id="new-company-btn">+ Add Company</button>
        `}
      </div>
    </div>

    ${tab === 'contacts' ? `
      <div class="card">
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Name</th><th>Company</th><th>Email / Phone</th><th>Stage</th><th>Source</th><th>Owner</th><th>Actions</th></tr>
            </thead>
            <tbody>
              ${contactsRes.items.map((c) => `
                <tr class="clickable contact-row" data-id="${c.id}">
                  <td><strong>${esc(c.full_name)}</strong><div class="muted" style="font-size:12px;">${esc(c.job_title || '')}</div></td>
                  <td>${esc(c.company_name || '—')}</td>
                  <td><div>${esc(c.email || '—')}</div><div class="muted" style="font-size:12px;">${esc(c.phone || '')}</div></td>
                  <td>${badgeFor(c.stage)}</td>
                  <td>${esc(c.source || '—')}</td>
                  <td>${esc(c.owner_name || '—')}</td>
                  <td>
                    <button class="btn btn-sm contact-view-btn" data-id="${c.id}">360° View</button>
                    <button class="btn btn-sm contact-edit-btn" data-id="${c.id}">Edit</button>
                  </td>
                </tr>
              `).join('') || `<tr><td colspan="7" class="empty-state">No contacts found</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    ` : `
      <div class="card">
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Company</th><th>Industry</th><th>Email / Phone</th><th>Contacts</th><th>Pipeline Value</th><th>Owner</th><th>Actions</th></tr>
            </thead>
            <tbody>
              ${companiesRes.items.map((co) => `
                <tr>
                  <td><strong>${esc(co.name)}</strong><div class="muted" style="font-size:12px;">${esc(co.address || '')}</div></td>
                  <td>${esc(co.industry || '—')}</td>
                  <td><div>${esc(co.email || '—')}</div><div class="muted" style="font-size:12px;">${esc(co.phone || '')}</div></td>
                  <td>${co.contact_count}</td>
                  <td><strong>${fmtMoney(co.deal_value, state.settings.currency_symbol || '$')}</strong></td>
                  <td>${esc(co.owner_name || '—')}</td>
                  <td><button class="btn btn-sm co-edit-btn" data-id="${co.id}">Edit</button></td>
                </tr>
              `).join('') || `<tr><td colspan="7" class="empty-state">No companies found</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `}
  `;

  container.querySelectorAll('[data-tab]').forEach((b) => {
    b.onclick = () => { state.crmTab = b.dataset.tab; refresh(); };
  });
  const searchInp = container.querySelector('#crm-search-inp');
  searchInp.onkeydown = (e) => {
    if (e.key === 'Enter') {
      state.crmSearch = searchInp.value;
      refresh();
    }
  };

  if (tab === 'contacts') {
    container.querySelector('#crm-stage-sel').onchange = (e) => {
      state.crmStage = e.target.value;
      refresh();
    };
    container.querySelector('#new-contact-btn').onclick = () => openContactModal(null, companiesRes.items, ctx);
    container.querySelector('#csv-export-btn').onclick = () => {
      downloadCsv(
        'zollani-contacts.csv',
        ['full_name', 'company', 'email', 'phone', 'job_title', 'stage', 'source', 'tags'],
        contactsRes.items.map((c) => [c.full_name, c.company_name || '', c.email, c.phone, c.job_title, c.stage, c.source, c.tags])
      );
      toast('Contacts exported to CSV', 'success');
    };
    container.querySelector('#csv-import-btn').onclick = () => openCsvImportModal(ctx);
    container.querySelectorAll('.contact-view-btn, .contact-row').forEach((el) => {
      el.onclick = (e) => {
        if (e.target.closest('.contact-edit-btn')) return;
        openContact360Drawer(Number(el.dataset.id), ctx);
      };
    });
    container.querySelectorAll('.contact-edit-btn').forEach((b) => {
      b.onclick = (e) => {
        e.stopPropagation();
        const contact = contactsRes.items.find((c) => c.id === Number(b.dataset.id));
        openContactModal(contact, companiesRes.items, ctx);
      };
    });
  } else {
    container.querySelector('#new-company-btn').onclick = () => openCompanyModal(null, ctx);
    container.querySelectorAll('.co-edit-btn').forEach((b) => {
      b.onclick = () => {
        const co = companiesRes.items.find((c) => c.id === Number(b.dataset.id));
        openCompanyModal(co, ctx);
      };
    });
  }
}

export async function openContactModal(contact, companies, ctx) {
  const cos = companies || (await api('/api/companies')).items;
  const team = (await api('/api/team')).items;

  openModal({
    title: contact ? `Edit Contact: ${contact.full_name}` : 'Add New Contact',
    bodyHtml: `
      <form id="contact-form" class="form-grid">
        <div class="field"><label>Full Name *</label><input class="input" name="full_name" required value="${esc(contact?.full_name || '')}" /></div>
        <div class="field">
          <label>Company</label>
          <select class="select" name="company_id">
            <option value="">— Independent / None —</option>
            ${cos.map((c) => `<option value="${c.id}" ${contact?.company_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Email</label><input class="input" type="email" name="email" value="${esc(contact?.email || '')}" /></div>
        <div class="field"><label>Phone</label><input class="input" name="phone" value="${esc(contact?.phone || '')}" /></div>
        <div class="field"><label>Job Title</label><input class="input" name="job_title" value="${esc(contact?.job_title || '')}" /></div>
        <div class="field">
          <label>Lifecycle Stage</label>
          <select class="select" name="stage">
            ${['Lead', 'Prospect', 'Customer', 'VIP', 'Inactive'].map((s) => `<option value="${s}" ${(contact?.stage || 'Lead') === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Lead Source</label><input class="input" name="source" value="${esc(contact?.source || 'Direct')}" /></div>
        <div class="field">
          <label>Account Owner</label>
          <select class="select" name="owner_id">
            ${team.map((u) => `<option value="${u.id}" ${(contact?.owner_id || ctx.state.user.id) === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field form-full"><label>Tags (comma separated)</label><input class="input" name="tags" value="${esc(contact?.tags || '')}" placeholder="networking,vip,contract" /></div>
        <div class="field form-full"><label>Notes</label><textarea class="textarea" name="notes">${esc(contact?.notes || '')}</textarea></div>
      </form>
    `,
    footHtml: `<button class="btn" id="ct-c" type="button">Cancel</button><button class="btn btn-primary" id="ct-s" type="button">Save Contact</button>`,
    onMount: (modal) => {
      modal.querySelector('#ct-c').onclick = closeModal;
      modal.querySelector('#ct-s').onclick = async () => {
        const fd = new FormData(modal.querySelector('#contact-form'));
        const payload = Object.fromEntries(fd.entries());
        payload.company_id = payload.company_id ? Number(payload.company_id) : null;
        payload.owner_id = Number(payload.owner_id);
        try {
          if (contact) {
            await api(`/api/contacts/${contact.id}`, { method: 'PATCH', body: payload });
            toast('Contact updated', 'success');
          } else {
            await api('/api/contacts', { method: 'POST', body: payload });
            toast('Contact saved', 'success');
          }
          closeModal();
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

function openCompanyModal(company, ctx) {
  openModal({
    title: company ? `Edit Company: ${company.name}` : 'Add New Company',
    bodyHtml: `
      <form id="co-form" class="form-grid">
        <div class="field"><label>Company Name *</label><input class="input" name="name" required value="${esc(company?.name || '')}" /></div>
        <div class="field"><label>Industry</label><input class="input" name="industry" value="${esc(company?.industry || '')}" /></div>
        <div class="field"><label>Email</label><input class="input" type="email" name="email" value="${esc(company?.email || '')}" /></div>
        <div class="field"><label>Phone</label><input class="input" name="phone" value="${esc(company?.phone || '')}" /></div>
        <div class="field"><label>Website</label><input class="input" name="website" value="${esc(company?.website || '')}" /></div>
        <div class="field"><label>Address</label><input class="input" name="address" value="${esc(company?.address || '')}" /></div>
        <div class="field form-full"><label>Notes</label><textarea class="textarea" name="notes">${esc(company?.notes || '')}</textarea></div>
      </form>
    `,
    footHtml: `<button class="btn" id="co-c" type="button">Cancel</button><button class="btn btn-primary" id="co-s" type="button">Save Company</button>`,
    onMount: (modal) => {
      modal.querySelector('#co-c').onclick = closeModal;
      modal.querySelector('#co-s').onclick = async () => {
        const fd = new FormData(modal.querySelector('#co-form'));
        const payload = Object.fromEntries(fd.entries());
        try {
          if (company) {
            await api(`/api/companies/${company.id}`, { method: 'PATCH', body: payload });
            toast('Company updated', 'success');
          } else {
            await api('/api/companies', { method: 'POST', body: payload });
            toast('Company added', 'success');
          }
          closeModal();
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

function openCsvImportModal(ctx) {
  openModal({
    title: 'Import Contacts from CSV',
    bodyHtml: `
      <p class="muted">Upload a CSV file with headers like <code>full_name,company,email,phone,job_title,stage,source</code>.</p>
      <input type="file" id="csv-file-inp" accept=".csv,text/csv" class="input" />
      <div id="csv-preview" style="margin-top:12px;"></div>
    `,
    footHtml: `<button class="btn" id="csv-c" type="button">Cancel</button><button class="btn btn-primary" id="csv-go" type="button" disabled>Import Contacts</button>`,
    onMount: (modal) => {
      let parsed = [];
      modal.querySelector('#csv-c').onclick = closeModal;
      modal.querySelector('#csv-file-inp').onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const txt = await file.text();
        parsed = parseCsv(txt);
        modal.querySelector('#csv-preview').innerHTML = `<strong>${parsed.length}</strong> rows ready to import.`;
        modal.querySelector('#csv-go').disabled = parsed.length === 0;
      };
      modal.querySelector('#csv-go').onclick = async () => {
        try {
          const out = await api('/api/contacts/import', { method: 'POST', body: { contacts: parsed } });
          toast(`Imported ${out.imported} contacts`, 'success');
          closeModal();
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

async function openContact360Drawer(contactId, ctx) {
  const data = await api(`/api/contacts/${contactId}`);
  const { contact, interactions, deals, orders, tickets, licenses } = data;
  const sym = ctx.state.settings.currency_symbol || '$';

  openDrawer({
    title: `${contact.full_name} — 360° Profile`,
    bodyHtml: `
      <div style="margin-bottom:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <div>
            <div style="font-size:16px;font-weight:700;">${esc(contact.full_name)}</div>
            <div class="muted">${esc(contact.job_title || '')} ${contact.company_name ? `at <strong>${esc(contact.company_name)}</strong>` : ''}</div>
          </div>
          ${badgeFor(contact.stage)}
        </div>
        <div style="margin-top:8px;font-size:13px;">
          <div>Email: ${esc(contact.email || '—')} | Phone: ${esc(contact.phone || '—')}</div>
          <div class="muted">Owner: ${esc(contact.owner_name || '—')} | Source: ${esc(contact.source || '—')}</div>
        </div>
      </div>

      <div class="card" style="margin-bottom:16px;">
        <div class="card-header"><h4 class="card-title">Log Call / Email / Meeting / Note</h4></div>
        <div class="card-body">
          <div style="display:flex;gap:8px;margin-bottom:8px;">
            <select class="select" id="int-type" style="width:130px;">
              <option>Call</option><option>Email</option><option>Meeting</option><option>WhatsApp</option><option>Note</option>
            </select>
            <input class="input" id="int-summary" placeholder="Summary of interaction..." />
            <button class="btn btn-primary" id="int-add-btn" type="button">Log</button>
          </div>
          <div>
            ${interactions.map((i) => `
              <div style="padding:7px 0;border-bottom:1px solid var(--border);font-size:12px;">
                <span class="badge badge-blue">${esc(i.type)}</span> <strong>${esc(i.user_name || '')}</strong>
                <span class="muted">• ${esc(i.occurred_at)}</span>
                <div style="margin-top:2px;">${esc(i.summary)}</div>
              </div>
            `).join('') || `<div class="muted" style="font-size:12px;">No interactions logged yet.</div>`}
          </div>
        </div>
      </div>

      <div style="margin-bottom:12px;">
        <strong>Deals (${deals.length})</strong>
        ${deals.map((d) => `<div style="padding:5px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;"><span>${esc(d.title)}</span><span>${badgeFor(d.stage)} ${fmtMoney(d.value, sym)}</span></div>`).join('') || '<div class="muted" style="font-size:12px;">None</div>'}
      </div>

      <div style="margin-bottom:12px;">
        <strong>Quotes & Invoices (${orders.length})</strong>
        ${orders.map((o) => `<div style="padding:5px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;"><span>${esc(o.order_number)} (${o.doc_type})</span><span>${badgeFor(o.status)} ${fmtMoney(o.total, sym)}</span></div>`).join('') || '<div class="muted" style="font-size:12px;">None</div>'}
      </div>

      <div style="margin-bottom:12px;">
        <strong>Service Tickets (${tickets.length})</strong>
        ${tickets.map((t) => `<div style="padding:5px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;"><span>${esc(t.ticket_number)} — ${esc(t.title)}</span>${badgeFor(t.status)}</div>`).join('') || '<div class="muted" style="font-size:12px;">None</div>'}
      </div>

      <div>
        <strong>Software Licenses (${licenses.length})</strong>
        ${licenses.map((l) => `<div style="padding:5px 0;border-bottom:1px solid var(--border);display:flex;justify-content:space-between;"><span>${esc(l.product_name)} (${l.seats} seats)</span><span class="badge badge-sky">Renews ${fmtDate(l.renewal_date)}</span></div>`).join('') || '<div class="muted" style="font-size:12px;">None</div>'}
      </div>
    `,
    onMount: (drawer) => {
      drawer.querySelector('#int-add-btn').onclick = async () => {
        const type = drawer.querySelector('#int-type').value;
        const summary = drawer.querySelector('#int-summary').value.trim();
        if (!summary) return toast('Enter an interaction summary', 'error');
        try {
          await api('/api/interactions', {
            method: 'POST',
            body: { contact_id: contact.id, company_id: contact.company_id, type, summary },
          });
          toast('Interaction logged', 'success');
          openContact360Drawer(contactId, ctx);
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

// =========================================================================
// INVENTORY, STOCK MOVEMENTS, LICENSES & SUPPLIERS
// =========================================================================
export async function renderInventoryView(ctx) {
  const { container, state, refresh } = ctx;
  const tab = state.invTab || 'catalog';
  const q = state.invSearch || '';
  const typeFilter = state.invType || '';
  const lowOnly = Boolean(state.invLowOnly);
  const sym = state.settings.currency_symbol || '$';
  const canWrite = state.user.role === 'admin' || state.user.role === 'inventory';

  if (tab === 'catalog') {
    const [invRes, supRes] = await Promise.all([
      api(`/api/inventory?q=${encodeURIComponent(q)}&type=${encodeURIComponent(typeFilter)}&low=${lowOnly ? '1' : '0'}`),
      api('/api/suppliers'),
    ]);

    container.innerHTML = `
      <div class="toolbar">
        <div class="toolbar-group">
          <div class="tabs">
            <button class="tab-btn active" data-tab="catalog">Catalog & Stock</button>
            <button class="tab-btn" data-tab="movements">Stock Ledger</button>
            <button class="tab-btn" data-tab="licenses">Software Licenses</button>
            <button class="tab-btn" data-tab="suppliers">Suppliers</button>
          </div>
          <input class="input" id="inv-search-inp" style="width:200px;" placeholder="Search SKU or name..." value="${esc(q)}" />
          <select class="select" id="inv-type-sel" style="width:140px;">
            <option value="">All Types</option>
            <option value="Hardware" ${typeFilter === 'Hardware' ? 'selected' : ''}>Hardware</option>
            <option value="Software" ${typeFilter === 'Software' ? 'selected' : ''}>Software</option>
            <option value="Service" ${typeFilter === 'Service' ? 'selected' : ''}>Service</option>
          </select>
          <label style="display:flex;align-items:center;gap:4px;font-size:12px;font-weight:600;">
            <input type="checkbox" id="inv-low-chk" ${lowOnly ? 'checked' : ''} /> Low Stock Only
          </label>
        </div>
        <div class="toolbar-group">
          ${canWrite ? `<button class="btn btn-primary" id="new-sku-btn">+ Add Item / SKU</button>` : ''}
        </div>
      </div>

      <div class="card">
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>SKU</th><th>Product / Service</th><th>Type</th><th>Category</th><th>Sell Price</th><th>Stock Qty</th><th>Location</th><th>Actions</th></tr>
            </thead>
            <tbody>
              ${invRes.items.map((it) => {
                const isLow = it.item_type === 'Hardware' && it.stock_qty <= it.reorder_level;
                return `
                  <tr>
                    <td><strong>${esc(it.sku)}</strong></td>
                    <td><strong>${esc(it.name)}</strong><div class="muted" style="font-size:12px;">${esc(it.supplier_name || '')}</div></td>
                    <td>${badgeFor(it.item_type)}</td>
                    <td>${esc(it.category)}</td>
                    <td><strong>${fmtMoney(it.sell_price, sym)}</strong>${it.cost_price !== undefined ? `<div class="muted" style="font-size:11px;">Cost: ${fmtMoney(it.cost_price, sym)}</div>` : ''}</td>
                    <td>
                      ${it.item_type === 'Hardware'
                        ? `<span class="badge ${isLow ? 'badge-red' : 'badge-green'}">${it.stock_qty} units</span><div class="muted" style="font-size:11px;">Min: ${it.reorder_level}</div>`
                        : `<span class="muted">${it.item_type === 'Software' ? 'License / Seat' : 'Service Rate'}</span>`}
                    </td>
                    <td>${esc(it.location || '—')}</td>
                    <td>
                      ${canWrite && it.item_type === 'Hardware' ? `<button class="btn btn-sm inv-adj-btn" data-id="${it.id}">Restock / Adjust</button>` : ''}
                      ${canWrite ? `<button class="btn btn-sm inv-edit-btn" data-id="${it.id}">Edit</button>` : ''}
                    </td>
                  </tr>
                `;
              }).join('') || `<tr><td colspan="8" class="empty-state">No inventory items match filters</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    container.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { state.invTab = b.dataset.tab; refresh(); }; });
    const inp = container.querySelector('#inv-search-inp');
    inp.onkeydown = (e) => { if (e.key === 'Enter') { state.invSearch = inp.value; refresh(); } };
    container.querySelector('#inv-type-sel').onchange = (e) => { state.invType = e.target.value; refresh(); };
    container.querySelector('#inv-low-chk').onchange = (e) => { state.invLowOnly = e.target.checked; refresh(); };
    if (canWrite) {
      container.querySelector('#new-sku-btn').onclick = () => openSkuModal(null, supRes.items, ctx);
      container.querySelectorAll('.inv-edit-btn').forEach((b) => {
        b.onclick = () => openSkuModal(invRes.items.find((x) => x.id === Number(b.dataset.id)), supRes.items, ctx);
      });
      container.querySelectorAll('.inv-adj-btn').forEach((b) => {
        b.onclick = () => openStockAdjustModal(invRes.items.find((x) => x.id === Number(b.dataset.id)), ctx);
      });
    }
  } else if (tab === 'movements') {
    const movRes = await api('/api/stock-movements');
    container.innerHTML = `
      <div class="toolbar">
        <div class="tabs">
          <button class="tab-btn" data-tab="catalog">Catalog & Stock</button>
          <button class="tab-btn active" data-tab="movements">Stock Ledger</button>
          <button class="tab-btn" data-tab="licenses">Software Licenses</button>
          <button class="tab-btn" data-tab="suppliers">Suppliers</button>
        </div>
      </div>
      <div class="card">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Date</th><th>SKU & Item</th><th>Type</th><th>Delta</th><th>Balance</th><th>By</th><th>Notes</th></tr></thead>
            <tbody>
              ${movRes.items.map((m) => `
                <tr>
                  <td class="muted">${esc(m.created_at)}</td>
                  <td><strong>${esc(m.sku)}</strong> — ${esc(m.item_name)}</td>
                  <td>${badgeFor(m.movement_type)}</td>
                  <td style="font-weight:700;color:${m.quantity_delta >= 0 ? 'var(--success)' : 'var(--danger)'};">${m.quantity_delta >= 0 ? '+' : ''}${m.quantity_delta}</td>
                  <td><strong>${m.balance_after}</strong></td>
                  <td>${esc(m.user_name || 'System')}</td>
                  <td>${esc(m.notes || m.reference_type || '—')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
    container.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { state.invTab = b.dataset.tab; refresh(); }; });
  } else if (tab === 'licenses') {
    const licRes = await api('/api/licenses');
    container.innerHTML = `
      <div class="toolbar">
        <div class="tabs">
          <button class="tab-btn" data-tab="catalog">Catalog & Stock</button>
          <button class="tab-btn" data-tab="movements">Stock Ledger</button>
          <button class="tab-btn active" data-tab="licenses">Software Licenses</button>
          <button class="tab-btn" data-tab="suppliers">Suppliers</button>
        </div>
        <button class="btn btn-primary" id="new-lic-btn">+ Track Client License</button>
      </div>
      <div class="card">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Product</th><th>Client</th><th>Seats</th><th>Cycle</th><th>Renewal Date</th><th>Annual Value</th><th>Status</th></tr></thead>
            <tbody>
              ${licRes.items.map((l) => `
                <tr>
                  <td><strong>${esc(l.product_name)}</strong><div class="muted" style="font-size:11px;">Key: ${esc(l.license_key || '—')}</div></td>
                  <td>${esc(l.company_name || l.contact_name || '—')}</td>
                  <td>${l.seats}</td>
                  <td>${esc(l.billing_cycle)}</td>
                  <td>${fmtDate(l.renewal_date)}</td>
                  <td><strong>${fmtMoney(l.annual_value, sym)}</strong></td>
                  <td>${badgeFor(l.status)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
    container.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { state.invTab = b.dataset.tab; refresh(); }; });
    container.querySelector('#new-lic-btn').onclick = () => openLicenseModal(ctx);
  } else {
    const supRes = await api('/api/suppliers');
    container.innerHTML = `
      <div class="toolbar">
        <div class="tabs">
          <button class="tab-btn" data-tab="catalog">Catalog & Stock</button>
          <button class="tab-btn" data-tab="movements">Stock Ledger</button>
          <button class="tab-btn" data-tab="licenses">Software Licenses</button>
          <button class="tab-btn active" data-tab="suppliers">Suppliers</button>
        </div>
        ${canWrite ? `<button class="btn btn-primary" id="new-sup-btn">+ Add Supplier</button>` : ''}
      </div>
      <div class="card">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Supplier</th><th>Contact</th><th>Email / Phone</th><th>Lead Time</th><th>Notes</th></tr></thead>
            <tbody>
              ${supRes.items.map((s) => `
                <tr>
                  <td><strong>${esc(s.name)}</strong></td>
                  <td>${esc(s.contact_name || '—')}</td>
                  <td>${esc(s.email || '—')} • ${esc(s.phone || '')}</td>
                  <td>${s.lead_time_days} days</td>
                  <td>${esc(s.notes || '—')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
    container.querySelectorAll('[data-tab]').forEach((b) => { b.onclick = () => { state.invTab = b.dataset.tab; refresh(); }; });
    if (canWrite) {
      container.querySelector('#new-sup-btn').onclick = () => openSupplierModal(ctx);
    }
  }
}

function openSkuModal(item, suppliers, ctx) {
  openModal({
    title: item ? `Edit SKU: ${item.sku}` : 'Add Catalog / Inventory Item',
    bodyHtml: `
      <form id="sku-form" class="form-grid">
        <div class="field"><label>SKU *</label><input class="input" name="sku" required value="${esc(item?.sku || '')}" placeholder="ZTL-HW-400" /></div>
        <div class="field">
          <label>Type</label>
          <select class="select" name="item_type">
            ${['Hardware', 'Software', 'Service'].map((t) => `<option value="${t}" ${(item?.item_type || 'Hardware') === t ? 'selected' : ''}>${t}</option>`).join('')}
          </select>
        </div>
        <div class="field form-full"><label>Item Name *</label><input class="input" name="name" required value="${esc(item?.name || '')}" /></div>
        <div class="field"><label>Category</label><input class="input" name="category" value="${esc(item?.category || 'General')}" /></div>
        <div class="field">
          <label>Supplier</label>
          <select class="select" name="supplier_id">
            <option value="">— None —</option>
            ${suppliers.map((s) => `<option value="${s.id}" ${item?.supplier_id === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>Cost Price</label><input class="input" type="number" step="0.01" name="cost_price" value="${item?.cost_price ?? 0}" /></div>
        <div class="field"><label>Selling Price</label><input class="input" type="number" step="0.01" name="sell_price" value="${item?.sell_price ?? 0}" /></div>
        ${item ? '' : `<div class="field"><label>Opening Stock Qty</label><input class="input" type="number" min="0" name="stock_qty" value="0" /></div>`}
        <div class="field"><label>Reorder Level</label><input class="input" type="number" min="0" name="reorder_level" value="${item?.reorder_level ?? 5}" /></div>
        <div class="field"><label>Warehouse Location / Bin</label><input class="input" name="location" value="${esc(item?.location || '')}" /></div>
        <div class="field"><label>Warranty / Term (Months)</label><input class="input" type="number" min="0" name="warranty_months" value="${item?.warranty_months ?? 12}" /></div>
        <div class="field form-full"><label>Description</label><textarea class="textarea" name="description">${esc(item?.description || '')}</textarea></div>
      </form>
    `,
    footHtml: `<button class="btn" id="sku-c" type="button">Cancel</button><button class="btn btn-primary" id="sku-s" type="button">Save Item</button>`,
    onMount: (modal) => {
      modal.querySelector('#sku-c').onclick = closeModal;
      modal.querySelector('#sku-s').onclick = async () => {
        const fd = new FormData(modal.querySelector('#sku-form'));
        const payload = Object.fromEntries(fd.entries());
        payload.supplier_id = payload.supplier_id ? Number(payload.supplier_id) : null;
        try {
          if (item) {
            await api(`/api/inventory/${item.id}`, { method: 'PATCH', body: payload });
            toast('Item updated', 'success');
          } else {
            await api('/api/inventory', { method: 'POST', body: payload });
            toast('Inventory item added', 'success');
          }
          closeModal();
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

function openStockAdjustModal(item, ctx) {
  openModal({
    title: `Adjust Stock: ${item.sku} (${item.stock_qty} currently in stock)`,
    bodyHtml: `
      <form id="adj-form" class="form-grid">
        <div class="field">
          <label>Movement Type</label>
          <select class="select" name="movement_type">
            <option value="IN">Restock / Receive (+)</option>
            <option value="OUT">Remove / Damaged (-)</option>
            <option value="ADJUST">Audit Correction (+/-)</option>
          </select>
        </div>
        <div class="field"><label>Quantity</label><input class="input" type="number" name="quantity" required value="5" /></div>
        <div class="field form-full"><label>Reason / PO Reference</label><input class="input" name="notes" placeholder="e.g., PO-2026-88 received from supplier" /></div>
      </form>
    `,
    footHtml: `<button class="btn" id="adj-c" type="button">Cancel</button><button class="btn btn-primary" id="adj-s" type="button">Apply Stock Change</button>`,
    onMount: (modal) => {
      modal.querySelector('#adj-c').onclick = closeModal;
      modal.querySelector('#adj-s').onclick = async () => {
        const fd = new FormData(modal.querySelector('#adj-form'));
        const payload = Object.fromEntries(fd.entries());
        payload.quantity = Number(payload.quantity);
        try {
          await api(`/api/inventory/${item.id}/adjust`, { method: 'POST', body: payload });
          toast('Stock updated', 'success');
          closeModal();
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

async function openLicenseModal(ctx) {
  const [contactsRes, companiesRes] = await Promise.all([api('/api/contacts'), api('/api/companies')]);
  openModal({
    title: 'Track Client Software License / Subscription',
    bodyHtml: `
      <form id="lic-form" class="form-grid">
        <div class="field form-full"><label>Software Product *</label><input class="input" name="product_name" required placeholder="e.g., Microsoft 365 Business Premium" /></div>
        <div class="field">
          <label>Company</label>
          <select class="select" name="company_id">
            <option value="">— Select —</option>
            ${companiesRes.items.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Contact</label>
          <select class="select" name="contact_id">
            <option value="">— Select —</option>
            ${contactsRes.items.map((c) => `<option value="${c.id}">${esc(c.full_name)}</option>`).join('')}
          </select>
        </div>
        <div class="field"><label>License Key / Tenant ID</label><input class="input" name="license_key" /></div>
        <div class="field"><label>Seats</label><input class="input" type="number" min="1" name="seats" value="10" /></div>
        <div class="field"><label>Billing Cycle</label><select class="select" name="billing_cycle"><option>Annual</option><option>Monthly</option><option>One-Time</option></select></div>
        <div class="field"><label>Annual Value ($)</label><input class="input" type="number" step="0.01" name="annual_value" value="0" /></div>
        <div class="field"><label>Start Date</label><input class="input" type="date" name="start_date" value="${new Date().toISOString().slice(0, 10)}" /></div>
        <div class="field"><label>Renewal Date</label><input class="input" type="date" name="renewal_date" /></div>
      </form>
    `,
    footHtml: `<button class="btn" id="lic-c" type="button">Cancel</button><button class="btn btn-primary" id="lic-s" type="button">Save License</button>`,
    onMount: (modal) => {
      modal.querySelector('#lic-c').onclick = closeModal;
      modal.querySelector('#lic-s').onclick = async () => {
        const fd = new FormData(modal.querySelector('#lic-form'));
        const payload = Object.fromEntries(fd.entries());
        payload.company_id = payload.company_id ? Number(payload.company_id) : null;
        payload.contact_id = payload.contact_id ? Number(payload.contact_id) : null;
        try {
          await api('/api/licenses', { method: 'POST', body: payload });
          toast('Software license tracked', 'success');
          closeModal();
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

function openSupplierModal(ctx) {
  openModal({
    title: 'Add Supplier',
    bodyHtml: `
      <form id="sup-form" class="form-grid">
        <div class="field"><label>Supplier Name *</label><input class="input" name="name" required /></div>
        <div class="field"><label>Contact Person</label><input class="input" name="contact_name" /></div>
        <div class="field"><label>Email</label><input class="input" name="email" /></div>
        <div class="field"><label>Phone</label><input class="input" name="phone" /></div>
        <div class="field"><label>Lead Time (Days)</label><input class="input" type="number" name="lead_time_days" value="5" /></div>
        <div class="field form-full"><label>Notes</label><textarea class="textarea" name="notes"></textarea></div>
      </form>
    `,
    footHtml: `<button class="btn" id="sup-c" type="button">Cancel</button><button class="btn btn-primary" id="sup-s" type="button">Save Supplier</button>`,
    onMount: (modal) => {
      modal.querySelector('#sup-c').onclick = closeModal;
      modal.querySelector('#sup-s').onclick = async () => {
        const fd = new FormData(modal.querySelector('#sup-form'));
        try {
          await api('/api/suppliers', { method: 'POST', body: Object.fromEntries(fd.entries()) });
          toast('Supplier added', 'success');
          closeModal();
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}
