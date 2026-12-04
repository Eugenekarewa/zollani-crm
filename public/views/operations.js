import { api, badgeFor, closeModal, esc, fmtDate, fmtMoney, openModal, toast } from '../lib.js';

const DEAL_STAGES = ['New Lead', 'Qualified', 'Proposal Sent', 'Negotiation', 'Won', 'Lost'];
const TICKET_STATUSES = ['Open', 'Diagnosing', 'In Progress', 'Waiting Parts', 'Resolved', 'Closed'];

export async function renderDealsView(ctx) {
  const { container, state, refresh } = ctx;
  const sym = state.settings.currency_symbol || '$';
  const res = await api('/api/deals');
  const deals = res.items;
  const mode = state.dealViewMode || 'kanban';

  const stageTotals = {};
  for (const s of DEAL_STAGES) stageTotals[s] = { count: 0, value: 0, items: [] };
  for (const d of deals) {
    if (!stageTotals[d.stage]) stageTotals[d.stage] = { count: 0, value: 0, items: [] };
    stageTotals[d.stage].count++;
    stageTotals[d.stage].value += Number(d.value || 0);
    stageTotals[d.stage].items.push(d);
  }

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group">
        <div class="tabs">
          <button class="tab-btn ${mode === 'kanban' ? 'active' : ''}" data-mode="kanban">Kanban Board</button>
          <button class="tab-btn ${mode === 'list' ? 'active' : ''}" data-mode="list">List View</button>
        </div>
      </div>
      <div class="toolbar-group">
        <button class="btn btn-primary" id="new-deal-btn">+ New Deal</button>
      </div>
    </div>

    ${mode === 'kanban' ? `
      <div class="kanban">
        ${DEAL_STAGES.map((stage) => `
          <div class="kanban-col">
            <div class="kanban-head">
              <span>${esc(stage)} (${stageTotals[stage].count})</span>
              <span class="muted">${fmtMoney(stageTotals[stage].value, sym)}</span>
            </div>
            ${stageTotals[stage].items.map((d) => `
              <div class="deal-card">
                <h4>${esc(d.title)}</h4>
                <div class="deal-meta">${esc(d.company_name || d.contact_name || 'Unlinked')} • ${esc(d.owner_name || '')}</div>
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
                  <span class="deal-val">${fmtMoney(d.value, sym)}</span>
                  <span class="badge badge-gray">${d.probability}%</span>
                </div>
                <div style="display:flex;gap:6px;flex-wrap:wrap;">
                  <select class="select deal-stage-sel" data-id="${d.id}" style="padding:4px 6px;font-size:12px;">
                    ${DEAL_STAGES.map((s) => `<option value="${s}" ${s === d.stage ? 'selected' : ''}>${s}</option>`).join('')}
                  </select>
                  <button class="btn btn-sm deal-convert-btn" data-id="${d.id}" title="Create Quote">Quote</button>
                  <button class="btn btn-sm deal-edit-btn" data-id="${d.id}">Edit</button>
                </div>
              </div>
            `).join('') || `<div class="muted" style="font-size:12px;padding:12px 4px;">No deals</div>`}
          </div>
        `).join('')}
      </div>
    ` : `
      <div class="card">
        <div class="table-wrap">
          <table>
            <thead>
              <tr><th>Deal</th><th>Client</th><th>Stage</th><th>Value</th><th>Prob.</th><th>Close Date</th><th>Owner</th><th>Actions</th></tr>
            </thead>
            <tbody>
              ${deals.map((d) => `
                <tr>
                  <td><strong>${esc(d.title)}</strong></td>
                  <td>${esc(d.company_name || d.contact_name || '—')}</td>
                  <td>${badgeFor(d.stage)}</td>
                  <td><strong>${fmtMoney(d.value, sym)}</strong></td>
                  <td>${d.probability}%</td>
                  <td>${fmtDate(d.expected_close_date)}</td>
                  <td>${esc(d.owner_name || '—')}</td>
                  <td>
                    <button class="btn btn-sm deal-convert-btn" data-id="${d.id}">Convert to Quote</button>
                    <button class="btn btn-sm deal-edit-btn" data-id="${d.id}">Edit</button>
                  </td>
                </tr>
              `).join('') || `<tr><td colspan="8" class="empty-state">No deals yet</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `}
  `;

  container.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.onclick = () => {
      state.dealViewMode = btn.dataset.mode;
      refresh();
    };
  });

  container.querySelector('#new-deal-btn').onclick = () => openDealModal(null, ctx);
  container.querySelectorAll('.deal-edit-btn').forEach((btn) => {
    btn.onclick = () => {
      const deal = deals.find((d) => d.id === Number(btn.dataset.id));
      openDealModal(deal, ctx);
    };
  });
  container.querySelectorAll('.deal-stage-sel').forEach((sel) => {
    sel.onchange = async () => {
      try {
        await api(`/api/deals/${sel.dataset.id}`, { method: 'PATCH', body: { stage: sel.value } });
        toast(`Deal moved to ${sel.value}`, 'success');
        refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });
  container.querySelectorAll('.deal-convert-btn').forEach((btn) => {
    btn.onclick = async () => {
      try {
        const resConv = await api(`/api/deals/${btn.dataset.id}/convert`, { method: 'POST', body: { doc_type: 'Quote' } });
        toast(`Created Quote ${resConv.item.order_number}`, 'success');
        ctx.navigate('orders');
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });
}

export async function openDealModal(deal, ctx) {
  const [contactsRes, companiesRes, teamRes] = await Promise.all([
    api('/api/contacts'),
    api('/api/companies'),
    api('/api/team'),
  ]);

  openModal({
    title: deal ? `Edit Deal: ${deal.title}` : 'New Sales Deal',
    bodyHtml: `
      <form id="deal-form" class="form-grid">
        <div class="field form-full">
          <label>Deal Title *</label>
          <input class="input" name="title" required value="${esc(deal?.title || '')}" placeholder="e.g., Office Wi-Fi & Firewall Refresh" />
        </div>
        <div class="field">
          <label>Company</label>
          <select class="select" name="company_id">
            <option value="">— None —</option>
            ${companiesRes.items.map((c) => `<option value="${c.id}" ${deal?.company_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Contact</label>
          <select class="select" name="contact_id">
            <option value="">— None —</option>
            ${contactsRes.items.map((c) => `<option value="${c.id}" ${deal?.contact_id === c.id ? 'selected' : ''}>${esc(c.full_name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Stage</label>
          <select class="select" name="stage">
            ${DEAL_STAGES.map((s) => `<option value="${s}" ${(deal?.stage || 'New Lead') === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Deal Value ($)</label>
          <input class="input" type="number" step="0.01" name="value" value="${deal?.value ?? 0}" />
        </div>
        <div class="field">
          <label>Probability (%)</label>
          <input class="input" type="number" min="0" max="100" name="probability" value="${deal?.probability ?? 30}" />
        </div>
        <div class="field">
          <label>Expected Close Date</label>
          <input class="input" type="date" name="expected_close_date" value="${esc(deal?.expected_close_date || '')}" />
        </div>
        <div class="field form-full">
          <label>Owner</label>
          <select class="select" name="owner_id">
            ${teamRes.items.map((u) => `<option value="${u.id}" ${(deal?.owner_id || ctx.state.user.id) === u.id ? 'selected' : ''}>${esc(u.name)} (${u.role})</option>`).join('')}
          </select>
        </div>
        <div class="field form-full">
          <label>Notes</label>
          <textarea class="textarea" name="notes">${esc(deal?.notes || '')}</textarea>
        </div>
      </form>
    `,
    footHtml: `
      <button class="btn" id="deal-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="deal-save" type="button">${deal ? 'Save Changes' : 'Create Deal'}</button>
    `,
    onMount: (modal) => {
      modal.querySelector('#deal-cancel').onclick = closeModal;
      modal.querySelector('#deal-save').onclick = async () => {
        const fd = new FormData(modal.querySelector('#deal-form'));
        const payload = Object.fromEntries(fd.entries());
        payload.company_id = payload.company_id ? Number(payload.company_id) : null;
        payload.contact_id = payload.contact_id ? Number(payload.contact_id) : null;
        payload.owner_id = Number(payload.owner_id);
        payload.value = Number(payload.value || 0);
        payload.probability = Number(payload.probability || 0);
        try {
          if (deal) {
            await api(`/api/deals/${deal.id}`, { method: 'PATCH', body: payload });
            toast('Deal updated', 'success');
          } else {
            await api('/api/deals', { method: 'POST', body: payload });
            toast('Deal created', 'success');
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

// =========================================================================
// ORDERS, QUOTES & INVOICES
// =========================================================================
export async function renderOrdersView(ctx) {
  const { container, state, refresh } = ctx;
  const sym = state.settings.currency_symbol || '$';
  const filter = state.orderFilter || '';
  const res = await api(`/api/orders${filter ? `?doc_type=${encodeURIComponent(filter)}` : ''}`);
  const orders = res.items;

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group">
        <div class="tabs">
          <button class="tab-btn ${filter === '' ? 'active' : ''}" data-doc="">All Docs</button>
          <button class="tab-btn ${filter === 'Quote' ? 'active' : ''}" data-doc="Quote">Quotes</button>
          <button class="tab-btn ${filter === 'Invoice' ? 'active' : ''}" data-doc="Invoice">Invoices</button>
        </div>
      </div>
      <div class="toolbar-group">
        <button class="btn" id="new-quote-btn">+ New Quote</button>
        <button class="btn btn-primary" id="new-invoice-btn">+ New Invoice</button>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Number</th><th>Type</th><th>Client</th><th>Issue Date</th><th>Due Date</th><th>Total</th><th>Status</th><th>Stock</th><th>Actions</th></tr>
          </thead>
          <tbody>
            ${orders.map((o) => `
              <tr>
                <td><strong>${esc(o.order_number)}</strong></td>
                <td>${esc(o.doc_type)}</td>
                <td>${esc(o.company_name || o.contact_name || '—')}</td>
                <td>${fmtDate(o.issue_date)}</td>
                <td>${fmtDate(o.due_date)}</td>
                <td><strong>${fmtMoney(o.total, sym)}</strong></td>
                <td>${badgeFor(o.status)}</td>
                <td>${o.stock_deducted ? '<span class="badge badge-green">Deducted</span>' : '<span class="badge badge-gray">Pending</span>'}</td>
                <td>
                  <button class="btn btn-sm ord-view-btn" data-id="${o.id}">View / Print</button>
                  ${o.doc_type === 'Quote' && o.status !== 'Cancelled' ? `<button class="btn btn-sm ord-conv-btn" data-id="${o.id}">→ Invoice</button>` : ''}
                  ${o.doc_type === 'Invoice' && o.status === 'Draft' ? `<button class="btn btn-sm btn-primary ord-status-btn" data-id="${o.id}" data-status="Sent">Issue & Deduct</button>` : ''}
                  ${o.doc_type === 'Invoice' && ['Sent', 'Approved', 'Overdue'].includes(o.status) ? `<button class="btn btn-sm btn-success ord-status-btn" data-id="${o.id}" data-status="Paid">Mark Paid</button>` : ''}
                </td>
              </tr>
            `).join('') || `<tr><td colspan="9" class="empty-state">No quotes or invoices found</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll('[data-doc]').forEach((b) => {
    b.onclick = () => {
      state.orderFilter = b.dataset.doc;
      refresh();
    };
  });
  container.querySelector('#new-quote-btn').onclick = () => openOrderModal('Quote', ctx);
  container.querySelector('#new-invoice-btn').onclick = () => openOrderModal('Invoice', ctx);

  container.querySelectorAll('.ord-view-btn').forEach((b) => {
    b.onclick = () => openOrderDetailModal(Number(b.dataset.id), ctx);
  });
  container.querySelectorAll('.ord-conv-btn').forEach((b) => {
    b.onclick = async () => {
      try {
        const out = await api(`/api/orders/${b.dataset.id}/convert-invoice`, { method: 'POST' });
        toast(`Converted to Invoice ${out.item.order_number}`, 'success');
        refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });
  container.querySelectorAll('.ord-status-btn').forEach((b) => {
    b.onclick = async () => {
      try {
        await api(`/api/orders/${b.dataset.id}`, { method: 'PATCH', body: { status: b.dataset.status } });
        toast(`Order updated to ${b.dataset.status}`, 'success');
        refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });
}

export async function openOrderModal(docType, ctx) {
  const [contactsRes, companiesRes, invRes] = await Promise.all([
    api('/api/contacts'),
    api('/api/companies'),
    api('/api/inventory'),
  ]);
  const catalog = invRes.items;
  const defaultTax = Number(ctx.state.settings.default_tax_rate || 0);
  const sym = ctx.state.settings.currency_symbol || '$';

  const lines = [
    { inventory_item_id: '', description: '', item_type: 'Hardware', quantity: 1, unit_price: 0 },
  ];

  openModal({
    title: `Create New ${docType}`,
    large: true,
    bodyHtml: `
      <form id="order-form" class="form-grid">
        <div class="field">
          <label>Company</label>
          <select class="select" name="company_id">
            <option value="">— Select Company —</option>
            ${companiesRes.items.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Contact</label>
          <select class="select" name="contact_id">
            <option value="">— Select Contact —</option>
            ${contactsRes.items.map((c) => `<option value="${c.id}">${esc(c.full_name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Status</label>
          <select class="select" name="status">
            <option value="Draft">Draft</option>
            <option value="Sent">Sent ${docType === 'Invoice' ? '(Auto-deducts hardware stock)' : ''}</option>
            ${docType === 'Invoice' ? '<option value="Paid">Paid (Auto-deducts hardware stock)</option>' : '<option value="Approved">Approved</option>'}
          </select>
        </div>
        <div class="field">
          <label>Tax Rate (%)</label>
          <input class="input" type="number" step="0.1" name="tax_rate" id="ord-tax" value="${defaultTax}" />
        </div>
        <div class="field">
          <label>Discount (${esc(sym)})</label>
          <input class="input" type="number" step="0.01" name="discount_amount" id="ord-discount" value="0" />
        </div>
        <div class="field">
          <label>Due Date</label>
          <input class="input" type="date" name="due_date" value="${new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10)}" />
        </div>
      </form>

      <div style="margin-top:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <strong>Line Items (Pick from Inventory or Custom)</strong>
          <button class="btn btn-sm" id="add-line-btn" type="button">+ Add Line Item</button>
        </div>
        <div id="order-lines-wrap"></div>
        <div id="order-totals" style="text-align:right;margin-top:12px;font-size:14px;"></div>
      </div>

      <div class="field" style="margin-top:12px;">
        <label>Notes / Payment Terms</label>
        <textarea class="textarea" id="ord-notes" placeholder="Net 14 days. Thank you for choosing Zollani Tech Limited."></textarea>
      </div>
    `,
    footHtml: `
      <button class="btn" id="ord-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="ord-save" type="button">Create ${docType}</button>
    `,
    onMount: (modal) => {
      const linesWrap = modal.querySelector('#order-lines-wrap');
      const totalsEl = modal.querySelector('#order-totals');
      const taxInput = modal.querySelector('#ord-tax');
      const discInput = modal.querySelector('#ord-discount');

      const updateTotals = () => {
        const sub = lines.reduce((s, l) => s + Number(l.quantity || 0) * Number(l.unit_price || 0), 0);
        const disc = Math.max(0, Number(discInput.value || 0));
        const taxRate = Number(taxInput.value || 0);
        const taxable = Math.max(0, sub - disc);
        const tax = (taxable * taxRate) / 100;
        const tot = taxable + tax;
        totalsEl.innerHTML = `
          <div>Subtotal: <strong>${fmtMoney(sub, sym)}</strong> | Discount: <strong>-${fmtMoney(disc, sym)}</strong> | Tax (${taxRate}%): <strong>${fmtMoney(tax, sym)}</strong></div>
          <div style="font-size:17px;margin-top:4px;">Total: <strong>${fmtMoney(tot, sym)}</strong></div>
        `;
      };

      const renderLines = () => {
        linesWrap.innerHTML = lines.map((l, idx) => `
          <div style="display:grid;grid-template-columns:2fr 2fr 80px 110px 36px;gap:6px;margin-bottom:6px;align-items:center;">
            <select class="select line-inv" data-idx="${idx}">
              <option value="">— Custom Item —</option>
              ${catalog.map((it) => `<option value="${it.id}" ${Number(l.inventory_item_id) === it.id ? 'selected' : ''}>${esc(it.sku)} — ${esc(it.name)} (${it.item_type === 'Hardware' ? `${it.stock_qty} in stock` : it.item_type})</option>`).join('')}
            </select>
            <input class="input line-desc" data-idx="${idx}" placeholder="Description" value="${esc(l.description)}" />
            <input class="input line-qty" data-idx="${idx}" type="number" min="1" value="${l.quantity}" />
            <input class="input line-price" data-idx="${idx}" type="number" step="0.01" value="${l.unit_price}" />
            <button class="btn btn-sm line-del" data-idx="${idx}" type="button">✕</button>
          </div>
        `).join('');

        linesWrap.querySelectorAll('.line-inv').forEach((sel) => {
          sel.onchange = () => {
            const idx = Number(sel.dataset.idx);
            const item = catalog.find((c) => c.id === Number(sel.value));
            if (item) {
              lines[idx].inventory_item_id = item.id;
              lines[idx].description = item.name;
              lines[idx].item_type = item.item_type;
              lines[idx].unit_price = item.sell_price;
              renderLines();
            } else {
              lines[idx].inventory_item_id = '';
            }
          };
        });
        linesWrap.querySelectorAll('.line-desc').forEach((inp) => {
          inp.oninput = () => { lines[Number(inp.dataset.idx)].description = inp.value; };
        });
        linesWrap.querySelectorAll('.line-qty').forEach((inp) => {
          inp.oninput = () => { lines[Number(inp.dataset.idx)].quantity = Math.max(1, Number(inp.value || 1)); updateTotals(); };
        });
        linesWrap.querySelectorAll('.line-price').forEach((inp) => {
          inp.oninput = () => { lines[Number(inp.dataset.idx)].unit_price = Number(inp.value || 0); updateTotals(); };
        });
        linesWrap.querySelectorAll('.line-del').forEach((btn) => {
          btn.onclick = () => {
            if (lines.length > 1) {
              lines.splice(Number(btn.dataset.idx), 1);
              renderLines();
            }
          };
        });
        updateTotals();
      };

      renderLines();
      taxInput.oninput = updateTotals;
      discInput.oninput = updateTotals;
      modal.querySelector('#add-line-btn').onclick = () => {
        lines.push({ inventory_item_id: '', description: '', item_type: 'Hardware', quantity: 1, unit_price: 0 });
        renderLines();
      };
      modal.querySelector('#ord-cancel').onclick = closeModal;
      modal.querySelector('#ord-save').onclick = async () => {
        const fd = new FormData(modal.querySelector('#order-form'));
        const payload = Object.fromEntries(fd.entries());
        payload.doc_type = docType;
        payload.company_id = payload.company_id ? Number(payload.company_id) : null;
        payload.contact_id = payload.contact_id ? Number(payload.contact_id) : null;
        payload.tax_rate = Number(payload.tax_rate || 0);
        payload.discount_amount = Number(payload.discount_amount || 0);
        payload.notes = modal.querySelector('#ord-notes').value;
        payload.items = lines.filter((l) => l.description.trim());
        if (payload.items.length === 0) {
          return toast('Add at least one line item with a description', 'error');
        }
        try {
          const out = await api('/api/orders', { method: 'POST', body: payload });
          toast(`${docType} ${out.item.order_number} created`, 'success');
          closeModal();
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

export async function openOrderDetailModal(orderId, ctx) {
  const res = await api(`/api/orders/${orderId}`);
  const { order, items, settings } = res;
  const sym = settings.currency_symbol || '$';

  openModal({
    title: `${order.doc_type} ${order.order_number}`,
    large: true,
    bodyHtml: `
      <div id="print-area" class="print-doc">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px;border-bottom:3px solid #1F3F3D;padding-bottom:14px;">
          <div>
            <h2 style="margin:0;color:#1F3F3D;">${esc(settings.company_name || 'Zollani Tech Limited')}</h2>
            <div class="muted" style="font-size:12px;">${esc(settings.company_address || '')}</div>
            <div class="muted" style="font-size:12px;">${esc(settings.company_email || '')} • ${esc(settings.company_phone || '')}</div>
          </div>
          <div style="text-align:right;">
            <div style="font-size:20px;font-weight:800;text-transform:uppercase;color:#D96852;">${esc(order.doc_type)}</div>
            <div><strong>${esc(order.order_number)}</strong></div>
            <div class="muted" style="font-size:12px;">Issued: ${fmtDate(order.issue_date)} | Due: ${fmtDate(order.due_date)}</div>
            <div style="margin-top:4px;">${badgeFor(order.status)}</div>
          </div>
        </div>

        <div style="margin-bottom:18px;">
          <div class="muted" style="font-size:11px;font-weight:700;text-transform:uppercase;">Bill To</div>
          <div><strong>${esc(order.company_name || order.contact_name || 'Walk-in Customer')}</strong></div>
          ${order.contact_name && order.company_name ? `<div>Attn: ${esc(order.contact_name)}</div>` : ''}
          <div class="muted" style="font-size:12px;">${esc(order.contact_email || order.company_email || '')} ${esc(order.company_address || '')}</div>
        </div>

        <table>
          <thead>
            <tr><th>Item / Description</th><th>Type</th><th>Qty</th><th>Unit Price</th><th style="text-align:right;">Line Total</th></tr>
          </thead>
          <tbody>
            ${items.map((it) => `
              <tr>
                <td><strong>${esc(it.description)}</strong>${it.sku ? ` <span class="muted">(${esc(it.sku)})</span>` : ''}</td>
                <td>${esc(it.item_type)}</td>
                <td>${it.quantity}</td>
                <td>${fmtMoney(it.unit_price, sym)}</td>
                <td style="text-align:right;"><strong>${fmtMoney(it.line_total, sym)}</strong></td>
              </tr>
            `).join('')}
          </tbody>
        </table>

        <div style="margin-top:16px;display:flex;justify-content:space-between;gap:20px;">
          <div style="max-width:420px;">
            <div class="muted" style="font-size:11px;font-weight:700;text-transform:uppercase;">Notes</div>
            <div style="font-size:12px;">${esc(order.notes || 'Thank you for your business.')}</div>
          </div>
          <div style="min-width:220px;text-align:right;">
            <div>Subtotal: <strong>${fmtMoney(order.subtotal, sym)}</strong></div>
            ${order.discount_amount > 0 ? `<div>Discount: <strong>-${fmtMoney(order.discount_amount, sym)}</strong></div>` : ''}
            <div>Tax (${order.tax_rate}%): <strong>${fmtMoney(order.tax_amount, sym)}</strong></div>
            <div style="font-size:18px;margin-top:6px;padding-top:6px;border-top:1px solid #cbd5e1;">Total: <strong>${fmtMoney(order.total, sym)}</strong></div>
          </div>
        </div>
      </div>
    `,
    footHtml: `
      <button class="btn" id="ord-print-btn" type="button">Print / Save PDF</button>
      <button class="btn btn-primary" id="ord-done-btn" type="button">Close</button>
    `,
    onMount: (modal) => {
      modal.querySelector('#ord-print-btn').onclick = () => window.print();
      modal.querySelector('#ord-done-btn').onclick = closeModal;
    },
  });
}

// =========================================================================
// SERVICE, INSTALLATION & REPAIR TICKETS
// =========================================================================
export async function renderTicketsView(ctx) {
  const { container, state, refresh } = ctx;
  const statusFilter = state.ticketFilter || '';
  const res = await api(`/api/tickets${statusFilter ? `?status=${encodeURIComponent(statusFilter)}` : ''}`);
  const tickets = res.items;

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group">
        <select class="select" id="tkt-status-filter" style="width:180px;">
          <option value="">All Ticket Statuses</option>
          ${TICKET_STATUSES.map((s) => `<option value="${s}" ${statusFilter === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
      <div class="toolbar-group">
        <button class="btn btn-primary" id="new-tkt-btn">+ New Service Ticket</button>
      </div>
    </div>

    <div class="card">
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Ticket #</th><th>Title</th><th>Category</th><th>Client</th><th>Priority</th><th>Status</th><th>Technician</th><th>Due</th><th>Actions</th></tr>
          </thead>
          <tbody>
            ${tickets.map((t) => `
              <tr class="clickable tkt-row" data-id="${t.id}">
                <td><strong>${esc(t.ticket_number)}</strong></td>
                <td>${esc(t.title)}</td>
                <td>${esc(t.category)}</td>
                <td>${esc(t.company_name || t.contact_name || '—')}</td>
                <td>${badgeFor(t.priority)}</td>
                <td>${badgeFor(t.status)}</td>
                <td>${esc(t.assignee_name || 'Unassigned')}</td>
                <td>${fmtDate(t.due_date)}</td>
                <td><button class="btn btn-sm tkt-open-btn" data-id="${t.id}">Manage & Parts</button></td>
              </tr>
            `).join('') || `<tr><td colspan="9" class="empty-state">No service tickets found</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelector('#tkt-status-filter').onchange = (e) => {
    state.ticketFilter = e.target.value;
    refresh();
  };
  container.querySelector('#new-tkt-btn').onclick = () => openNewTicketModal(ctx);
  container.querySelectorAll('.tkt-open-btn').forEach((b) => {
    b.onclick = (e) => {
      e.stopPropagation();
      openTicketDetailModal(Number(b.dataset.id), ctx);
    };
  });
}

async function openNewTicketModal(ctx) {
  const [contactsRes, companiesRes, teamRes] = await Promise.all([
    api('/api/contacts'),
    api('/api/companies'),
    api('/api/team'),
  ]);
  openModal({
    title: 'New Service / Installation / Repair Ticket',
    bodyHtml: `
      <form id="tkt-form" class="form-grid">
        <div class="field form-full">
          <label>Ticket Title *</label>
          <input class="input" name="title" required placeholder="e.g., Replace failed SSD & configure VPN" />
        </div>
        <div class="field">
          <label>Category</label>
          <select class="select" name="category">
            <option value="Repair">Repair</option>
            <option value="Installation">Installation</option>
            <option value="Consulting">Consulting</option>
            <option value="Support">Support</option>
          </select>
        </div>
        <div class="field">
          <label>Priority</label>
          <select class="select" name="priority">
            <option value="Low">Low</option>
            <option value="Medium" selected>Medium</option>
            <option value="High">High</option>
            <option value="Urgent">Urgent</option>
          </select>
        </div>
        <div class="field">
          <label>Company</label>
          <select class="select" name="company_id">
            <option value="">— None —</option>
            ${companiesRes.items.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Contact</label>
          <select class="select" name="contact_id">
            <option value="">— None —</option>
            ${contactsRes.items.map((c) => `<option value="${c.id}">${esc(c.full_name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Assigned Technician</label>
          <select class="select" name="assigned_to">
            ${teamRes.items.map((u) => `<option value="${u.id}" ${u.role === 'technician' ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Target Due Date</label>
          <input class="input" type="date" name="due_date" />
        </div>
        <div class="field form-full">
          <label>Issue / Job Description</label>
          <textarea class="textarea" name="description"></textarea>
        </div>
      </form>
    `,
    footHtml: `
      <button class="btn" id="tkt-cancel" type="button">Cancel</button>
      <button class="btn btn-primary" id="tkt-save" type="button">Create Ticket</button>
    `,
    onMount: (modal) => {
      modal.querySelector('#tkt-cancel').onclick = closeModal;
      modal.querySelector('#tkt-save').onclick = async () => {
        const fd = new FormData(modal.querySelector('#tkt-form'));
        const payload = Object.fromEntries(fd.entries());
        payload.company_id = payload.company_id ? Number(payload.company_id) : null;
        payload.contact_id = payload.contact_id ? Number(payload.contact_id) : null;
        payload.assigned_to = Number(payload.assigned_to);
        try {
          const out = await api('/api/tickets', { method: 'POST', body: payload });
          toast(`Ticket ${out.item.ticket_number} created`, 'success');
          closeModal();
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

export async function openTicketDetailModal(ticketId, ctx) {
  const [detail, invRes, teamRes] = await Promise.all([
    api(`/api/tickets/${ticketId}`),
    api('/api/inventory'),
    api('/api/team'),
  ]);
  const { ticket, parts } = detail;
  const sym = ctx.state.settings.currency_symbol || '$';
  const hardwareParts = invRes.items.filter((i) => i.item_type === 'Hardware');

  openModal({
    title: `${ticket.ticket_number} — ${ticket.title}`,
    large: true,
    bodyHtml: `
      <form id="tkt-upd-form" class="form-grid" style="margin-bottom:18px;">
        <div class="field">
          <label>Status</label>
          <select class="select" name="status">
            ${TICKET_STATUSES.map((s) => `<option value="${s}" ${ticket.status === s ? 'selected' : ''}>${s}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Assigned Technician</label>
          <select class="select" name="assigned_to">
            ${teamRes.items.map((u) => `<option value="${u.id}" ${ticket.assigned_to === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}
          </select>
        </div>
        <div class="field">
          <label>Labor Hours</label>
          <input class="input" type="number" step="0.5" name="labor_hours" value="${ticket.labor_hours}" />
        </div>
        <div class="field">
          <label>Labor Rate (${esc(sym)}/hr)</label>
          <input class="input" type="number" step="1" name="labor_rate" value="${ticket.labor_rate}" />
        </div>
        <div class="field form-full">
          <label>Description</label>
          <div style="background:var(--surface-alt);padding:8px 10px;border-radius:6px;border:1px solid var(--border);">${esc(ticket.description || 'No description')}</div>
        </div>
        <div class="field form-full">
          <label>Resolution / Technician Notes</label>
          <textarea class="textarea" name="resolution_notes">${esc(ticket.resolution_notes || '')}</textarea>
        </div>
      </form>

      <div style="border-top:1px solid var(--border);padding-top:14px;">
        <h4 style="margin:0 0 10px;">Inventory Parts Consumed (Auto-Deducts Warehouse Stock)</h4>
        <div style="display:flex;gap:8px;margin-bottom:10px;">
          <select class="select" id="part-item-sel" style="flex:1;">
            ${hardwareParts.map((p) => `<option value="${p.id}">${esc(p.sku)} — ${esc(p.name)} (Stock: ${p.stock_qty}, ${fmtMoney(p.sell_price, sym)})</option>`).join('')}
          </select>
          <input class="input" id="part-qty" type="number" min="1" value="1" style="width:80px;" />
          <button class="btn btn-primary" id="add-part-btn" type="button">Use Part</button>
        </div>
        <table>
          <thead><tr><th>SKU</th><th>Part</th><th>Qty</th><th>Unit Price</th><th>Subtotal</th><th></th></tr></thead>
          <tbody>
            ${parts.map((p) => `
              <tr>
                <td>${esc(p.sku)}</td>
                <td>${esc(p.item_name)}</td>
                <td>${p.quantity}</td>
                <td>${fmtMoney(p.unit_price, sym)}</td>
                <td><strong>${fmtMoney(p.quantity * p.unit_price, sym)}</strong></td>
                <td><button class="btn btn-sm part-rem-btn" data-pid="${p.id}" type="button">Return to Stock</button></td>
              </tr>
            `).join('') || `<tr><td colspan="6" class="muted">No parts consumed yet</td></tr>`}
          </tbody>
        </table>
      </div>
    `,
    footHtml: `
      <button class="btn" id="tkt-gen-inv" type="button">Generate Client Invoice</button>
      <button class="btn" id="tkt-close" type="button">Close</button>
      <button class="btn btn-primary" id="tkt-save-upd" type="button">Save Ticket Updates</button>
    `,
    onMount: (modal) => {
      modal.querySelector('#tkt-close').onclick = closeModal;
      modal.querySelector('#tkt-save-upd').onclick = async () => {
        const fd = new FormData(modal.querySelector('#tkt-upd-form'));
        const payload = Object.fromEntries(fd.entries());
        payload.assigned_to = Number(payload.assigned_to);
        payload.labor_hours = Number(payload.labor_hours || 0);
        payload.labor_rate = Number(payload.labor_rate || 0);
        try {
          await api(`/api/tickets/${ticketId}`, { method: 'PATCH', body: payload });
          toast('Ticket updated', 'success');
          closeModal();
          ctx.refresh();
        } catch (err) {
          toast(err.message, 'error');
        }
      };

      modal.querySelector('#add-part-btn').onclick = async () => {
        const itemId = Number(modal.querySelector('#part-item-sel').value);
        const qty = Number(modal.querySelector('#part-qty').value || 1);
        try {
          await api(`/api/tickets/${ticketId}/parts`, {
            method: 'POST',
            body: { inventory_item_id: itemId, quantity: qty },
          });
          toast('Part attached & deducted from stock', 'success');
          openTicketDetailModal(ticketId, ctx);
        } catch (err) {
          toast(err.message, 'error');
        }
      };

      modal.querySelectorAll('.part-rem-btn').forEach((b) => {
        b.onclick = async () => {
          try {
            await api(`/api/tickets/${ticketId}/parts/${b.dataset.pid}`, { method: 'DELETE' });
            toast('Part returned to inventory', 'success');
            openTicketDetailModal(ticketId, ctx);
          } catch (err) {
            toast(err.message, 'error');
          }
        };
      });

      modal.querySelector('#tkt-gen-inv').onclick = async () => {
        try {
          const out = await api(`/api/tickets/${ticketId}/generate-invoice`, { method: 'POST' });
          toast(`Invoice ${out.item.order_number} generated`, 'success');
          closeModal();
          ctx.navigate('orders');
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}

// =========================================================================
// TASKS
// =========================================================================
export async function renderTasksView(ctx) {
  const { container, refresh } = ctx;
  const [tasksRes, teamRes] = await Promise.all([api('/api/tasks'), api('/api/team')]);
  const tasks = tasksRes.items;

  container.innerHTML = `
    <div class="toolbar">
      <div class="toolbar-group"><strong>Team Follow-Ups & Operational Tasks</strong></div>
      <button class="btn btn-primary" id="new-task-btn">+ Add Task</button>
    </div>
    <div class="card">
      <div class="table-wrap">
        <table>
          <thead><tr><th>Done</th><th>Task</th><th>Priority</th><th>Status</th><th>Assigned To</th><th>Due Date</th><th>Actions</th></tr></thead>
          <tbody>
            ${tasks.map((t) => `
              <tr>
                <td><input type="checkbox" class="task-chk" data-id="${t.id}" ${t.status === 'Done' ? 'checked' : ''} /></td>
                <td><strong style="${t.status === 'Done' ? 'text-decoration:line-through;color:var(--text-muted);' : ''}">${esc(t.title)}</strong>${t.notes ? `<div class="muted" style="font-size:12px;">${esc(t.notes)}</div>` : ''}</td>
                <td>${badgeFor(t.priority)}</td>
                <td>${badgeFor(t.status)}</td>
                <td>${esc(t.assignee_name || '—')}</td>
                <td>${fmtDate(t.due_date)}</td>
                <td><button class="btn btn-sm task-del-btn" data-id="${t.id}">Delete</button></td>
              </tr>
            `).join('') || `<tr><td colspan="7" class="empty-state">No tasks created yet</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  `;

  container.querySelectorAll('.task-chk').forEach((chk) => {
    chk.onchange = async () => {
      try {
        await api(`/api/tasks/${chk.dataset.id}`, {
          method: 'PATCH',
          body: { status: chk.checked ? 'Done' : 'Todo' },
        });
        refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  container.querySelectorAll('.task-del-btn').forEach((b) => {
    b.onclick = async () => {
      try {
        await api(`/api/tasks/${b.dataset.id}`, { method: 'DELETE' });
        refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  });

  container.querySelector('#new-task-btn').onclick = () => {
    openModal({
      title: 'Create Task',
      bodyHtml: `
        <form id="task-form" class="form-grid">
          <div class="field form-full"><label>Task Title *</label><input class="input" name="title" required /></div>
          <div class="field"><label>Priority</label><select class="select" name="priority"><option>Low</option><option selected>Medium</option><option>High</option></select></div>
          <div class="field"><label>Due Date</label><input class="input" type="date" name="due_date" /></div>
          <div class="field form-full"><label>Assign To</label><select class="select" name="assigned_to">${teamRes.items.map((u) => `<option value="${u.id}">${esc(u.name)} (${u.role})</option>`).join('')}</select></div>
          <div class="field form-full"><label>Notes</label><textarea class="textarea" name="notes"></textarea></div>
        </form>
      `,
      footHtml: `<button class="btn" id="tk-c" type="button">Cancel</button><button class="btn btn-primary" id="tk-s" type="button">Save Task</button>`,
      onMount: (modal) => {
        modal.querySelector('#tk-c').onclick = closeModal;
        modal.querySelector('#tk-s').onclick = async () => {
          const fd = new FormData(modal.querySelector('#task-form'));
          const payload = Object.fromEntries(fd.entries());
          payload.assigned_to = Number(payload.assigned_to);
          try {
            await api('/api/tasks', { method: 'POST', body: payload });
            toast('Task added', 'success');
            closeModal();
            refresh();
          } catch (err) {
            toast(err.message, 'error');
          }
        };
      },
    });
  };
}
