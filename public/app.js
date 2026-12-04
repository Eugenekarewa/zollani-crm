import { api, esc, ICONS, toast } from './lib.js';
import { openChangePasswordModal, renderAdminView } from './views/admin.js';
import { openContactModal, renderContactsView, renderDashboardView, renderInventoryView } from './views/crmInventory.js';
import { openDealModal, openOrderModal, renderDealsView, renderOrdersView, renderTasksView, renderTicketsView } from './views/operations.js';

const state = {
  user: null,
  settings: {},
  page: 'dashboard',
  crmTab: 'contacts',
  crmSearch: '',
  crmStage: '',
  invTab: 'catalog',
  invSearch: '',
  invType: '',
  invLowOnly: false,
  dealViewMode: 'kanban',
  orderFilter: '',
  ticketFilter: '',
  adminTab: 'team',
};

const NAV_ITEMS = [
  { id: 'dashboard', label: 'Dashboard', icon: ICONS.dashboard },
  { id: 'contacts', label: 'Contacts & Companies', icon: ICONS.contacts },
  { id: 'inventory', label: 'Inventory & Licenses', icon: ICONS.inventory },
  { id: 'deals', label: 'Sales Pipeline', icon: ICONS.deals, roles: ['admin', 'sales'] },
  { id: 'orders', label: 'Quotes & Invoices', icon: ICONS.orders },
  { id: 'tickets', label: 'Service Tickets', icon: ICONS.tickets },
  { id: 'tasks', label: 'Team Tasks', icon: ICONS.tasks },
  { id: 'admin', label: 'Team & Settings', icon: ICONS.admin, roles: ['admin'] },
];

async function bootstrap() {
  try {
    const me = await api('/api/auth/me');
    state.user = me.user;
    state.settings = me.settings || {};
    renderShell();
    await renderCurrentPage();
  } catch {
    renderLogin();
  }
}

function renderLogin() {
  const root = document.getElementById('app');
  root.innerHTML = `
    <div class="login-shell">
      <div class="login-card">
        <div class="brand-lockup">
          <div class="brand-mark">ZT</div>
          <div>
            <div style="font-size:18px;font-weight:800;">Zollani Tech Limited</div>
            <div class="muted" style="font-size:12px;">CRM, Inventory & Operations Platform</div>
          </div>
        </div>
        <form id="login-form">
          <div class="field" style="margin-bottom:12px;">
            <label>Employee Email</label>
            <input class="input" type="email" name="email" id="login-email" required placeholder="name@zollani.co.ke" />
          </div>
          <div class="field" style="margin-bottom:16px;">
            <label>Password</label>
            <input class="input" type="password" name="password" id="login-pass" required placeholder="Enter your password" />
          </div>
          <button class="btn btn-primary" type="submit" style="width:100%;padding:10px;">Sign In to Workspace</button>
        </form>
      </div>
    </div>
  `;

  root.querySelector('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const email = root.querySelector('#login-email').value;
    const password = root.querySelector('#login-pass').value;
    try {
      const res = await api('/api/auth/login', { method: 'POST', body: { email, password } });
      state.user = res.user;
      state.settings = res.settings || {};
      state.page = 'dashboard';
      renderShell();
      await renderCurrentPage();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

function renderShell() {
  const root = document.getElementById('app');
  const visibleNav = NAV_ITEMS.filter((n) => !n.roles || n.roles.includes(state.user.role));
  const initials = state.user.name
    .split(' ')
    .map((p) => p[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  root.innerHTML = `
    <div class="app-shell">
      <aside class="sidebar">
        <div class="sidebar-header">
          <div class="brand-mark" style="width:36px;height:36px;font-size:15px;">ZT</div>
          <div>
            <div class="brand-name">${esc(state.settings.company_name || 'Zollani Tech')}</div>
            <div class="brand-sub">CRM & Operations</div>
          </div>
        </div>
        <nav class="sidebar-nav">
          ${visibleNav.map((item) => `
            <button class="nav-item ${state.page === item.id ? 'active' : ''}" data-nav="${item.id}">
              ${item.icon}
              <span>${esc(item.label)}</span>
            </button>
          `).join('')}
        </nav>
        <div class="sidebar-footer">
          <div class="avatar">${esc(initials)}</div>
          <div style="min-width:0;flex:1;">
            <div style="font-weight:700;font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(state.user.name)}</div>
            <div style="font-size:11px;color:#F6917C;text-transform:capitalize;">${esc(state.user.role)}</div>
          </div>
        </div>
      </aside>

      <div class="main-area">
        <header class="topbar">
          <h1 class="topbar-title" id="page-title">Dashboard</h1>
          <div class="topbar-actions">
            <div class="search-box">
              ${ICONS.search}
              <input id="global-search" placeholder="Search contacts or SKUs..." />
            </div>
            <button class="btn btn-sm" id="quick-contact-btn">+ Contact</button>
            <button class="btn btn-sm" id="quick-deal-btn">+ Deal</button>
            <button class="btn btn-sm btn-primary" id="quick-inv-btn">+ Invoice</button>
            <button class="btn btn-sm" id="pw-btn" title="Change Password">Password</button>
            <button class="btn btn-sm" id="logout-btn">Sign Out</button>
          </div>
        </header>
        <main class="content" id="page-content"></main>
      </div>
    </div>
  `;

  root.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.onclick = () => navigate(btn.dataset.nav);
  });

  root.querySelector('#global-search').onkeydown = (e) => {
    if (e.key === 'Enter') {
      const val = e.target.value.trim();
      if (!val) return;
      if (val.toUpperCase().startsWith('ZTL-')) {
        state.invTab = 'catalog';
        state.invSearch = val;
        navigate('inventory');
      } else {
        state.crmTab = 'contacts';
        state.crmSearch = val;
        navigate('contacts');
      }
    }
  };

  const ctx = makeCtx();
  root.querySelector('#quick-contact-btn').onclick = () => openContactModal(null, null, ctx);
  root.querySelector('#quick-deal-btn').onclick = () => openDealModal(null, ctx);
  root.querySelector('#quick-inv-btn').onclick = () => openOrderModal('Invoice', ctx);
  root.querySelector('#pw-btn').onclick = () => openChangePasswordModal();
  root.querySelector('#logout-btn').onclick = async () => {
    await api('/api/auth/logout', { method: 'POST' });
    state.user = null;
    renderLogin();
  };
}

function makeCtx() {
  return {
    container: document.getElementById('page-content'),
    state,
    navigate,
    refresh: renderCurrentPage,
  };
}

async function navigate(pageId) {
  state.page = pageId;
  document.querySelectorAll('[data-nav]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.nav === pageId);
  });
  await renderCurrentPage();
}

async function renderCurrentPage() {
  const nav = NAV_ITEMS.find((n) => n.id === state.page);
  const titleEl = document.getElementById('page-title');
  if (titleEl && nav) titleEl.textContent = nav.label;

  const ctx = makeCtx();
  if (!ctx.container) return;

  try {
    if (state.page === 'dashboard') await renderDashboardView(ctx);
    else if (state.page === 'contacts') await renderContactsView(ctx);
    else if (state.page === 'inventory') await renderInventoryView(ctx);
    else if (state.page === 'deals') await renderDealsView(ctx);
    else if (state.page === 'orders') await renderOrdersView(ctx);
    else if (state.page === 'tickets') await renderTicketsView(ctx);
    else if (state.page === 'tasks') await renderTasksView(ctx);
    else if (state.page === 'admin') await renderAdminView(ctx);
  } catch (err) {
    ctx.container.innerHTML = `<div class="card"><div class="card-body"><strong>Error loading view:</strong> ${esc(err.message)}</div></div>`;
  }
}

bootstrap();
