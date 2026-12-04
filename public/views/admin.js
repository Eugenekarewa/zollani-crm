import { api, badgeFor, closeModal, esc, openModal, toast } from '../lib.js';

export async function renderAdminView(ctx) {
  const { container, state, refresh } = ctx;
  const tab = state.adminTab || 'team';

  if (state.user.role !== 'admin') {
    container.innerHTML = `<div class="card"><div class="card-body">Administrator access is required to manage employees and company settings.</div></div>`;
    return;
  }

  const [usersRes, settingsRes, logsRes] = await Promise.all([
    api('/api/users'),
    api('/api/settings'),
    api('/api/audit-logs'),
  ]);
  const s = settingsRes.settings;

  container.innerHTML = `
    <div class="toolbar">
      <div class="tabs">
        <button class="tab-btn ${tab === 'team' ? 'active' : ''}" data-tab="team">Employees & Roles</button>
        <button class="tab-btn ${tab === 'settings' ? 'active' : ''}" data-tab="settings">Company Settings</button>
        <button class="tab-btn ${tab === 'audit' ? 'active' : ''}" data-tab="audit">Audit Log</button>
      </div>
      ${tab === 'team' ? '<button class="btn btn-primary" id="add-emp-btn">+ Add Employee</button>' : ''}
    </div>

    ${tab === 'team' ? `
      <div class="card">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Job Title</th><th>Phone</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              ${usersRes.items.map((u) => `
                <tr>
                  <td><strong>${esc(u.name)}</strong></td>
                  <td>${esc(u.email)}</td>
                  <td>${badgeFor(u.role)}</td>
                  <td>${esc(u.title || '—')}</td>
                  <td>${esc(u.phone || '—')}</td>
                  <td>${u.active ? '<span class="badge badge-green">Active</span>' : '<span class="badge badge-gray">Inactive</span>'}</td>
                  <td>
                    <button class="btn btn-sm emp-edit-btn" data-id="${u.id}">Edit / Reset Password</button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : tab === 'settings' ? `
      <div class="card">
        <div class="card-header"><h3 class="card-title">Zollani Tech Limited — Business Profile & Billing Defaults</h3></div>
        <div class="card-body">
          <form id="settings-form" class="form-grid">
            <div class="field"><label>Company Name</label><input class="input" name="company_name" value="${esc(s.company_name || '')}" /></div>
            <div class="field"><label>Tagline</label><input class="input" name="company_tagline" value="${esc(s.company_tagline || '')}" /></div>
            <div class="field"><label>Contact Email</label><input class="input" name="company_email" value="${esc(s.company_email || '')}" /></div>
            <div class="field"><label>Contact Phone</label><input class="input" name="company_phone" value="${esc(s.company_phone || '')}" /></div>
            <div class="field form-full"><label>Business Address</label><input class="input" name="company_address" value="${esc(s.company_address || '')}" /></div>
            <div class="field"><label>Currency Code</label><input class="input" name="currency" value="${esc(s.currency || 'USD')}" /></div>
            <div class="field"><label>Currency Symbol</label><input class="input" name="currency_symbol" value="${esc(s.currency_symbol || '$')}" /></div>
            <div class="field"><label>Default Tax Rate (%)</label><input class="input" type="number" step="0.1" name="default_tax_rate" value="${esc(s.default_tax_rate || '0')}" /></div>
            <div class="field"><label>Invoice Prefix</label><input class="input" name="invoice_prefix" value="${esc(s.invoice_prefix || 'ZTL-INV-')}" /></div>
            <div class="field"><label>Quote Prefix</label><input class="input" name="quote_prefix" value="${esc(s.quote_prefix || 'ZTL-QT-')}" /></div>
            <div class="field"><label>Ticket Prefix</label><input class="input" name="ticket_prefix" value="${esc(s.ticket_prefix || 'ZTL-TKT-')}" /></div>
          </form>
          <div style="margin-top:14px;">
            <button class="btn btn-primary" id="save-settings-btn" type="button">Save Company Settings</button>
          </div>
        </div>
      </div>
    ` : `
      <div class="card">
        <div class="table-wrap">
          <table>
            <thead><tr><th>Timestamp</th><th>Employee</th><th>Action</th><th>Entity</th><th>Details</th></tr></thead>
            <tbody>
              ${logsRes.items.map((l) => `
                <tr>
                  <td class="muted">${esc(l.created_at)}</td>
                  <td><strong>${esc(l.user_name)}</strong></td>
                  <td><span class="badge badge-blue">${esc(l.action)}</span></td>
                  <td>${esc(l.entity_type)} ${l.entity_id ? `#${l.entity_id}` : ''}</td>
                  <td>${esc(l.details)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `}
  `;

  container.querySelectorAll('[data-tab]').forEach((b) => {
    b.onclick = () => {
      state.adminTab = b.dataset.tab;
      refresh();
    };
  });

  if (tab === 'team') {
    container.querySelector('#add-emp-btn').onclick = () => openEmployeeModal(null, ctx);
    container.querySelectorAll('.emp-edit-btn').forEach((b) => {
      b.onclick = () => {
        const emp = usersRes.items.find((u) => u.id === Number(b.dataset.id));
        openEmployeeModal(emp, ctx);
      };
    });
  }

  if (tab === 'settings') {
    container.querySelector('#save-settings-btn').onclick = async () => {
      const fd = new FormData(container.querySelector('#settings-form'));
      const payload = Object.fromEntries(fd.entries());
      try {
        const out = await api('/api/settings', { method: 'PATCH', body: payload });
        state.settings = out.settings;
        toast('Company settings updated', 'success');
        refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    };
  }
}

function openEmployeeModal(emp, ctx) {
  openModal({
    title: emp ? `Edit Employee: ${emp.name}` : 'Add New Employee',
    bodyHtml: `
      <form id="emp-form" class="form-grid">
        <div class="field"><label>Full Name *</label><input class="input" name="name" required value="${esc(emp?.name || '')}" /></div>
        <div class="field"><label>Email *</label><input class="input" name="email" type="email" required ${emp ? 'disabled' : ''} value="${esc(emp?.email || '')}" /></div>
        <div class="field">
          <label>Role</label>
          <select class="select" name="role">
            <option value="sales" ${emp?.role === 'sales' ? 'selected' : ''}>Sales</option>
            <option value="technician" ${emp?.role === 'technician' ? 'selected' : ''}>Technician / Support</option>
            <option value="inventory" ${emp?.role === 'inventory' ? 'selected' : ''}>Inventory Manager</option>
            <option value="admin" ${emp?.role === 'admin' ? 'selected' : ''}>Admin / Owner</option>
          </select>
        </div>
        <div class="field"><label>Job Title</label><input class="input" name="title" value="${esc(emp?.title || '')}" /></div>
        <div class="field"><label>Phone</label><input class="input" name="phone" value="${esc(emp?.phone || '')}" /></div>
        ${emp ? `
          <div class="field">
            <label>Account Status</label>
            <select class="select" name="active">
              <option value="true" ${emp.active ? 'selected' : ''}>Active</option>
              <option value="false" ${!emp.active ? 'selected' : ''}>Deactivated</option>
            </select>
          </div>
          <div class="field form-full"><label>Reset Password (leave blank to keep current)</label><input class="input" type="password" name="new_password" placeholder="Min 6 characters" /></div>
        ` : `
          <div class="field"><label>Initial Password *</label><input class="input" type="password" name="password" required placeholder="Min 6 characters" /></div>
        `}
      </form>
    `,
    footHtml: `<button class="btn" id="emp-c" type="button">Cancel</button><button class="btn btn-primary" id="emp-s" type="button">Save</button>`,
    onMount: (modal) => {
      modal.querySelector('#emp-c').onclick = closeModal;
      modal.querySelector('#emp-s').onclick = async () => {
        const fd = new FormData(modal.querySelector('#emp-form'));
        const payload = Object.fromEntries(fd.entries());
        try {
          if (emp) {
            payload.active = payload.active === 'true';
            await api(`/api/users/${emp.id}`, { method: 'PATCH', body: payload });
            toast('Employee updated', 'success');
          } else {
            await api('/api/users', { method: 'POST', body: payload });
            toast('Employee added', 'success');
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

export function openChangePasswordModal() {
  openModal({
    title: 'Change Your Password',
    bodyHtml: `
      <form id="pw-form" class="form-grid">
        <div class="field form-full"><label>Current Password</label><input class="input" type="password" name="current_password" required /></div>
        <div class="field form-full"><label>New Password (min 6 chars)</label><input class="input" type="password" name="new_password" required /></div>
      </form>
    `,
    footHtml: `<button class="btn" id="pw-c" type="button">Cancel</button><button class="btn btn-primary" id="pw-s" type="button">Update Password</button>`,
    onMount: (modal) => {
      modal.querySelector('#pw-c').onclick = closeModal;
      modal.querySelector('#pw-s').onclick = async () => {
        const fd = new FormData(modal.querySelector('#pw-form'));
        try {
          await api('/api/auth/change-password', { method: 'POST', body: Object.fromEntries(fd.entries()) });
          toast('Password changed successfully', 'success');
          closeModal();
        } catch (err) {
          toast(err.message, 'error');
        }
      };
    },
  });
}
