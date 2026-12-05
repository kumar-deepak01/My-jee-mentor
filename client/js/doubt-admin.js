const ENDPOINT = '/api/doubts';
const THEME_KEY = 'myjeementor-theme';

const escapeHtml = value =>
  String(value ?? '').replace(/[&<>"']/g, char => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[char]));

const formatInr = amount =>
  new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  }).format(Number(amount) || 0);

const formatIstTime = iso => {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true
    }).format(new Date(iso));
  } catch {
    return String(iso);
  }
};

function getKolkataYmd(date = new Date()) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(date);
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const d = parts.find(p => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {}
  return new Date().toISOString().slice(0, 10);
}

function applySavedTheme() {
  let dark = false;
  try {
    dark = localStorage.getItem(THEME_KEY) === 'dark';
  } catch {}
  document.documentElement.classList.toggle('dark-theme', dark);
  return dark;
}

async function api(action, options = {}) {
  const { query, ...fetchOptions } = options;
  const url = new URL(ENDPOINT, location.origin);
  if (action) url.searchParams.set('action', action);
  for (const [k, v] of Object.entries(query || {})) {
    if (v != null && v !== '') url.searchParams.set(k, v);
  }
  const response = await fetch(url, {
    credentials: 'same-origin',
    cache: 'no-store',
    ...fetchOptions
  });
  const payload = await response.json().catch(() => ({ ok: false, message: 'Server returned an invalid response.' }));
  if (!response.ok || !payload.ok) {
    throw Object.assign(new Error(payload.message || 'Request failed.'), { status: response.status, code: payload.code });
  }
  return payload;
}

function initAdminDoubtsPortal() {
  const root = document.getElementById('doubt-app');
  if (!root) return;

  applySavedTheme();
  const today = getKolkataYmd();
  const monthStart = `${today.slice(0, 7)}-01`;

  const state = {
    authenticated: false,
    preset: 'today',
    filters: {
      from: today,
      to: today,
      facultyId: '',
      subject: '',
      search: ''
    },
    data: null,
    notice: { text: '', error: false }
  };

  function setPreset(preset) {
    const t = state.data?.todayYmd || getKolkataYmd();
    const mStart = state.data?.monthStartYmd || `${t.slice(0, 7)}-01`;
    state.preset = preset;
    if (preset === 'today') {
      state.filters.from = t;
      state.filters.to = t;
    } else if (preset === 'month') {
      state.filters.from = mStart;
      state.filters.to = t;
    } else if (preset === '7d') {
      const dt = new Date(`${t}T00:00:00Z`);
      dt.setUTCDate(dt.getUTCDate() - 6);
      state.filters.from = dt.toISOString().slice(0, 10);
      state.filters.to = t;
    } else if (preset === 'all') {
      state.filters.from = '2020-01-01';
      state.filters.to = t;
    }
  }

  function exportCsvUrl() {
    const url = new URL(ENDPOINT, location.origin);
    url.searchParams.set('action', 'admin-export');
    for (const [k, v] of Object.entries(state.filters)) {
      if (v) url.searchParams.set(k, v);
    }
    return url.toString();
  }

  function render() {
    const isDark = document.documentElement.classList.contains('dark-theme');
    const d = state.data;
    const summary = d?.summary || { totalPayout: 0, totalDoubts: 0, activeFacultyCount: 0, totalFacultyCount: 0 };
    const rate = d?.settings?.rate_per_question ?? 25;
    const faculty = d?.faculty || [];
    const breakdown = d?.facultyBreakdown || [];
    const doubts = d?.doubts || [];
    const subjects = d?.subjects || ['Physics', 'Chemistry', 'Mathematics', 'Biology', 'Science', 'Other'];

    root.innerHTML = `
      <div class="dt-shell">
        <header class="dt-topbar">
          <div class="dt-topbar-inner">
            <div class="dt-brand">
              <img src="/mainlogo.png" alt="My JEE Mentor">
              <div class="dt-brand-meta">
                <span class="dt-portal-pill is-admin">Admin · Finance</span>
                <strong class="dt-brand-title">Doubt Tracker &amp; Payouts</strong>
              </div>
            </div>
            <div class="dt-topbar-actions">
              <button type="button" class="dt-btn-sm" data-dt-theme>${isDark ? '☀️ Light' : '🌙 Dark'}</button>
              ${state.authenticated ? `
                <button type="button" class="dt-btn-sm" data-dt-refresh>↻ Refresh</button>
                <a class="dt-btn-sm" href="${escapeHtml(exportCsvUrl())}" download>⬇ Export CSV</a>
                <button type="button" class="dt-btn-sm is-danger" data-dt-logout>Logout</button>
              ` : ''}
            </div>
          </div>
        </header>

        <main class="dt-main">
          ${!state.authenticated ? `
            <section class="dt-card dt-auth-card">
              <div class="dt-card-head">
                <div>
                  <span class="eyebrow">ADMIN LOGIN</span>
                  <h1>Sign in to Doubt Tracker</h1>
                  <p class="dt-card-sub">Manage faculty PINs, per-doubt payout rates, solved doubt logs, and CSV exports.</p>
                </div>
              </div>
              <form class="dt-form" data-dt-admin-login>
                <label class="dt-field">
                  Admin Password *
                  <input name="password" type="password" required autocomplete="current-password" maxlength="300" placeholder="Enter admin password">
                </label>
                <button class="btn btn-primary" type="submit" data-dt-login-btn>Unlock Admin Dashboard</button>
                <p class="dt-status ${state.notice.error ? 'is-error' : ''}" data-dt-login-status role="status" aria-live="polite">${escapeHtml(state.notice.text)}</p>
              </form>
            </section>
          ` : `
            ${state.notice.text ? `
              <div class="dt-card" style="padding:14px 20px;">
                <p class="dt-status ${state.notice.error ? 'is-error' : 'is-success'}" style="margin:0;">${escapeHtml(state.notice.text)}</p>
              </div>
            ` : ''}

            <!-- KPI Summary -->
            <section class="dt-kpi-grid" aria-label="Payout summary">
              <article class="dt-kpi-card is-green">
                <span class="dt-kpi-label">Total Payout</span>
                <strong class="dt-kpi-value">${escapeHtml(formatInr(summary.totalPayout))}</strong>
                <span class="dt-kpi-meta">${escapeHtml(state.filters.from)} to ${escapeHtml(state.filters.to)}</span>
              </article>
              <article class="dt-kpi-card">
                <span class="dt-kpi-label">Doubts Solved</span>
                <strong class="dt-kpi-value">${escapeHtml(summary.totalDoubts)}</strong>
                <span class="dt-kpi-meta">Filtered entries in range</span>
              </article>
              <article class="dt-kpi-card is-navy">
                <span class="dt-kpi-label">Active Faculty</span>
                <strong class="dt-kpi-value">${escapeHtml(summary.activeFacultyCount)} / ${escapeHtml(summary.totalFacultyCount)}</strong>
                <span class="dt-kpi-meta">Can submit via unlisted link</span>
              </article>
              <article class="dt-kpi-card">
                <span class="dt-kpi-label">Current Rate / Doubt</span>
                <strong class="dt-kpi-value">${escapeHtml(formatInr(rate))}</strong>
                <span class="dt-kpi-meta">New doubts snapshot this rate</span>
              </article>
            </section>

            <!-- Filters & Rate Configuration -->
            <section class="dt-admin-top-grid">
              <article class="dt-card">
                <div class="dt-card-head">
                  <div>
                    <span class="eyebrow">FILTER &amp; EXPORT</span>
                    <h2>Date Range &amp; Filters</h2>
                  </div>
                  <a class="btn btn-outline" href="${escapeHtml(exportCsvUrl())}" download>Export CSV</a>
                </div>
                <div class="dt-preset-row">
                  <button type="button" class="dt-preset-btn ${state.preset === 'today' ? 'is-active' : ''}" data-dt-preset="today">Today (IST)</button>
                  <button type="button" class="dt-preset-btn ${state.preset === 'month' ? 'is-active' : ''}" data-dt-preset="month">This Month</button>
                  <button type="button" class="dt-preset-btn ${state.preset === '7d' ? 'is-active' : ''}" data-dt-preset="7d">Last 7 Days</button>
                  <button type="button" class="dt-preset-btn ${state.preset === 'all' ? 'is-active' : ''}" data-dt-preset="all">All Time</button>
                </div>
                <form class="dt-filters-grid" data-dt-filter-form>
                  <label class="dt-field">
                    From
                    <input type="date" name="from" value="${escapeHtml(state.filters.from)}">
                  </label>
                  <label class="dt-field">
                    To
                    <input type="date" name="to" value="${escapeHtml(state.filters.to)}">
                  </label>
                  <label class="dt-field">
                    Faculty
                    <select name="facultyId">
                      <option value="">All Faculty</option>
                      ${faculty.map(f => `<option value="${escapeHtml(f.id)}" ${state.filters.facultyId === f.id ? 'selected' : ''}>${escapeHtml(f.name)}</option>`).join('')}
                    </select>
                  </label>
                  <label class="dt-field">
                    Subject
                    <select name="subject">
                      <option value="">All Subjects</option>
                      ${subjects.map(s => `<option value="${escapeHtml(s)}" ${state.filters.subject === s ? 'selected' : ''}>${escapeHtml(s)}</option>`).join('')}
                    </select>
                  </label>
                  <label class="dt-field">
                    Search
                    <input type="search" name="search" value="${escapeHtml(state.filters.search)}" placeholder="Question or link…">
                  </label>
                </form>
              </article>

              <article class="dt-card">
                <div class="dt-card-head">
                  <div>
                    <span class="eyebrow">PAYOUT RATE</span>
                    <h2>Rate Per Doubt</h2>
                    <p class="dt-card-sub">Stored on each doubt at submission time. Updating this rate never alters older entries.</p>
                  </div>
                </div>
                <form class="dt-rate-form" data-dt-rate-form>
                  <label class="dt-field">
                    Rate (₹)
                    <input type="number" name="rate" min="1" max="100000" step="0.5" required value="${escapeHtml(rate)}">
                  </label>
                  <button type="submit" class="btn btn-primary" data-dt-rate-btn>Save Rate</button>
                </form>
              </article>
            </section>

            <!-- Faculty-wise Payout Breakdown -->
            <section class="dt-card">
              <div class="dt-card-head">
                <div>
                  <span class="eyebrow">PAYOUT SUMMARY</span>
                  <h2>Faculty-Wise Payout</h2>
                  <p class="dt-card-sub">Click a faculty row's filter button to inspect their entries.</p>
                </div>
              </div>
              ${breakdown.length === 0 ? `
                <p class="dt-empty">No faculty added yet.</p>
              ` : `
                <div class="dt-table-wrap">
                  <table class="dt-table">
                    <thead>
                      <tr>
                        <th>Faculty Name</th>
                        <th>Status</th>
                        <th>Doubts Solved</th>
                        <th>Total Amount</th>
                        <th>Filter</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${breakdown.map(row => `
                        <tr>
                          <td><strong>${escapeHtml(row.facultyName)}</strong></td>
                          <td><span class="dt-status-chip ${row.active ? 'is-active' : 'is-inactive'}">${row.active ? 'Active' : 'Inactive'}</span></td>
                          <td><strong>${escapeHtml(row.count)}</strong></td>
                          <td><strong>${escapeHtml(formatInr(row.amount))}</strong></td>
                          <td>
                            <button type="button" class="dt-btn-sm" data-dt-filter-fac="${escapeHtml(row.facultyId)}">
                              ${state.filters.facultyId === row.facultyId ? 'Clear Filter' : 'View Doubts'}
                            </button>
                          </td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              `}
            </section>

            <!-- Full Doubts List -->
            <section class="dt-card">
              <div class="dt-card-head">
                <div>
                  <span class="eyebrow">ENTRIES LOG</span>
                  <h2>Solved Doubts (${doubts.length})</h2>
                  <p class="dt-card-sub">Inspect questions, watch solution videos, or delete incorrect entries.</p>
                </div>
              </div>
              ${doubts.length === 0 ? `
                <p class="dt-empty">No doubts found for the selected date range and filters.</p>
              ` : `
                <div class="dt-table-wrap">
                  <table class="dt-table">
                    <thead>
                      <tr>
                        <th>Submitted (IST)</th>
                        <th>Faculty</th>
                        <th>Subject</th>
                        <th>Question</th>
                        <th>Video</th>
                        <th>Rate</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${doubts.map(item => `
                        <tr>
                          <td style="white-space:nowrap;">${escapeHtml(formatIstTime(item.created_at))}</td>
                          <td><strong>${escapeHtml(item.faculty_name)}</strong></td>
                          <td><span class="dt-subject-chip">${escapeHtml(item.subject)}</span></td>
                          <td><div class="dt-question-cell">${escapeHtml(item.question)}</div></td>
                          <td>
                            <div class="dt-actions-row">
                              ${item.video_url ? `<a class="dt-btn-sm" href="${escapeHtml(item.video_url)}" target="_blank" rel="noopener noreferrer">Open Link ↗</a>` : ''}
                              ${item.video_file_url ? `<button type="button" class="dt-btn-sm" data-dt-watch="${escapeHtml(item.id)}">▶ Watch Video</button>` : ''}
                            </div>
                          </td>
                          <td><strong>${escapeHtml(formatInr(item.rate_at_submit))}</strong></td>
                          <td>
                            <button type="button" class="dt-btn-sm is-danger" data-dt-delete="${escapeHtml(item.id)}">Delete</button>
                          </td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              `}
            </section>

            <!-- Faculty & PIN Management -->
            <section class="dt-faculty-grid">
              <article class="dt-card">
                <div class="dt-card-head">
                  <div>
                    <span class="eyebrow">ADD FACULTY</span>
                    <h2>Create Faculty &amp; PIN</h2>
                  </div>
                </div>
                <form class="dt-form" data-dt-add-faculty>
                  <label class="dt-field">
                    Faculty Name *
                    <input name="name" type="text" required minlength="2" maxlength="80" placeholder="e.g. Rajesh Verma">
                  </label>
                  <label class="dt-field">
                    Personal PIN * (4–32 chars)
                    <input name="pin" type="password" required minlength="4" maxlength="32" placeholder="Set PIN">
                  </label>
                  <button type="submit" class="btn btn-primary" data-dt-add-fac-btn>Add Faculty</button>
                </form>
              </article>

              <article class="dt-card">
                <div class="dt-card-head">
                  <div>
                    <span class="eyebrow">FACULTY DIRECTORY</span>
                    <h2>Manage Faculty &amp; PINs (${faculty.length})</h2>
                    <p class="dt-card-sub">PINs are securely hashed; reset a PIN or toggle Active/Inactive access anytime.</p>
                  </div>
                </div>
                ${faculty.length === 0 ? `
                  <p class="dt-empty">No faculty added yet. Add your first faculty member on the left.</p>
                ` : `
                  <div class="dt-table-wrap">
                    <table class="dt-table" style="min-width:520px;">
                      <thead>
                        <tr>
                          <th>Name</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${faculty.map(f => `
                          <tr>
                            <td><strong>${escapeHtml(f.name)}</strong></td>
                            <td><span class="dt-status-chip ${f.active ? 'is-active' : 'is-inactive'}">${f.active ? 'Active' : 'Inactive'}</span></td>
                            <td>
                              <div class="dt-actions-row">
                                <button type="button" class="dt-btn-sm" data-dt-toggle-fac="${escapeHtml(f.id)}" data-dt-next-active="${f.active ? '0' : '1'}">
                                  ${f.active ? 'Deactivate' : 'Activate'}
                                </button>
                                <button type="button" class="dt-btn-sm" data-dt-reset-pin="${escapeHtml(f.id)}" data-dt-fac-name="${escapeHtml(f.name)}">Reset PIN</button>
                                <button type="button" class="dt-btn-sm" data-dt-rename-fac="${escapeHtml(f.id)}" data-dt-fac-name="${escapeHtml(f.name)}">Rename</button>
                              </div>
                            </td>
                          </tr>
                        `).join('')}
                      </tbody>
                    </table>
                  </div>
                `}
              </article>
            </section>
          `}
        </main>
      </div>

      <div class="dt-modal" data-dt-modal hidden>
        <div class="dt-modal-card" role="dialog" aria-modal="true" aria-labelledby="dt-modal-title">
          <div class="dt-modal-head">
            <h3 id="dt-modal-title">Solution Video</h3>
            <button type="button" class="dt-btn-sm" data-dt-modal-close>✕ Close</button>
          </div>
          <video class="dt-video-player" controls playsinline data-dt-video-player></video>
        </div>
      </div>
    `;

    bindEvents();
  }

  function bindEvents() {
    root.querySelector('[data-dt-theme]')?.addEventListener('click', () => {
      const next = !document.documentElement.classList.contains('dark-theme');
      document.documentElement.classList.toggle('dark-theme', next);
      try {
        localStorage.setItem(THEME_KEY, next ? 'dark' : 'light');
      } catch {}
      render();
    });

    root.querySelector('[data-dt-refresh]')?.addEventListener('click', () => loadData());

    root.querySelector('[data-dt-logout]')?.addEventListener('click', async () => {
      try {
        await api('admin-logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      } catch {}
      state.authenticated = false;
      state.data = null;
      state.notice = { text: 'Logged out.', error: false };
      render();
    });

    const loginForm = root.querySelector('[data-dt-admin-login]');
    if (loginForm) {
      loginForm.addEventListener('submit', async e => {
        e.preventDefault();
        const btn = root.querySelector('[data-dt-login-btn]');
        const statusEl = root.querySelector('[data-dt-login-status]');
        btn.disabled = true;
        statusEl.className = 'dt-status';
        statusEl.textContent = 'Checking password…';
        try {
          await api('admin-login', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ password: loginForm.elements.password.value })
          });
          state.authenticated = true;
          state.notice = { text: '', error: false };
          await loadData();
        } catch (err) {
          statusEl.className = 'dt-status is-error';
          statusEl.textContent = err.message || 'Sign in failed.';
          btn.disabled = false;
        }
      });
    }

    root.querySelectorAll('[data-dt-preset]').forEach(btn => {
      btn.addEventListener('click', () => {
        setPreset(btn.dataset.dtPreset);
        loadData();
      });
    });

    const filterForm = root.querySelector('[data-dt-filter-form]');
    if (filterForm) {
      const syncAndReload = () => {
        state.preset = 'custom';
        state.filters.from = filterForm.elements.from.value || monthStart;
        state.filters.to = filterForm.elements.to.value || today;
        state.filters.facultyId = filterForm.elements.facultyId.value;
        state.filters.subject = filterForm.elements.subject.value;
        state.filters.search = filterForm.elements.search.value.trim();
        loadData();
      };
      filterForm.elements.from.addEventListener('change', syncAndReload);
      filterForm.elements.to.addEventListener('change', syncAndReload);
      filterForm.elements.facultyId.addEventListener('change', syncAndReload);
      filterForm.elements.subject.addEventListener('change', syncAndReload);
      filterForm.addEventListener('submit', e => {
        e.preventDefault();
        syncAndReload();
      });
    }

    const rateForm = root.querySelector('[data-dt-rate-form]');
    if (rateForm) {
      rateForm.addEventListener('submit', async e => {
        e.preventDefault();
        const btn = root.querySelector('[data-dt-rate-btn]');
        btn.disabled = true;
        try {
          const rate = Number(rateForm.elements.rate.value);
          await api('admin-rate', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ rate })
          });
          state.notice = { text: `Rate updated to ${formatInr(rate)} for new submissions.`, error: false };
          await loadData();
        } catch (err) {
          state.notice = { text: err.message || 'Could not update rate.', error: true };
          render();
        }
      });
    }

    root.querySelectorAll('[data-dt-filter-fac]').forEach(btn => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.dtFilterFac;
        state.filters.facultyId = state.filters.facultyId === id ? '' : id;
        loadData();
      });
    });

    root.querySelectorAll('[data-dt-delete]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.dtDelete;
        if (!window.confirm('Delete this doubt entry permanently? This will remove it from payout totals.')) return;
        btn.disabled = true;
        try {
          await api('admin-doubt-delete', {
            method: 'DELETE',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id })
          });
          state.notice = { text: 'Doubt entry deleted.', error: false };
          await loadData();
        } catch (err) {
          state.notice = { text: err.message || 'Could not delete entry.', error: true };
          render();
        }
      });
    });

    const addFacForm = root.querySelector('[data-dt-add-faculty]');
    if (addFacForm) {
      addFacForm.addEventListener('submit', async e => {
        e.preventDefault();
        const btn = root.querySelector('[data-dt-add-fac-btn]');
        btn.disabled = true;
        try {
          const name = addFacForm.elements.name.value.trim();
          const pin = addFacForm.elements.pin.value.trim();
          await api('admin-faculty-create', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name, pin })
          });
          state.notice = { text: `Added faculty member "${name}".`, error: false };
          await loadData();
        } catch (err) {
          state.notice = { text: err.message || 'Could not add faculty.', error: true };
          render();
        }
      });
    }

    root.querySelectorAll('[data-dt-toggle-fac]').forEach(btn => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          await api('admin-faculty-update', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              id: btn.dataset.dtToggleFac,
              active: btn.dataset.dtNextActive === '1'
            })
          });
          state.notice = { text: 'Faculty status updated.', error: false };
          await loadData();
        } catch (err) {
          state.notice = { text: err.message || 'Could not update faculty.', error: true };
          render();
        }
      });
    });

    root.querySelectorAll('[data-dt-reset-pin]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const nextPin = window.prompt(`Enter new PIN (4–32 chars) for ${btn.dataset.dtFacName}:`);
        if (nextPin == null) return;
        const cleanPin = nextPin.trim();
        if (cleanPin.length < 4 || cleanPin.length > 32) {
          state.notice = { text: 'PIN must be 4 to 32 characters.', error: true };
          render();
          return;
        }
        try {
          await api('admin-faculty-update', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: btn.dataset.dtResetPin, pin: cleanPin })
          });
          state.notice = { text: `PIN updated for ${btn.dataset.dtFacName}.`, error: false };
          await loadData();
        } catch (err) {
          state.notice = { text: err.message || 'Could not update PIN.', error: true };
          render();
        }
      });
    });

    root.querySelectorAll('[data-dt-rename-fac]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const nextName = window.prompt(`Rename ${btn.dataset.dtFacName}:`, btn.dataset.dtFacName);
        if (nextName == null) return;
        const cleanName = nextName.trim();
        if (cleanName.length < 2) {
          state.notice = { text: 'Name must be at least 2 characters.', error: true };
          render();
          return;
        }
        try {
          await api('admin-faculty-update', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ id: btn.dataset.dtRenameFac, name: cleanName })
          });
          state.notice = { text: `Faculty renamed to "${cleanName}".`, error: false };
          await loadData();
        } catch (err) {
          state.notice = { text: err.message || 'Could not rename faculty.', error: true };
          render();
        }
      });
    });

    // Video modal
    const modal = root.querySelector('[data-dt-modal]');
    const player = root.querySelector('[data-dt-video-player]');
    const closeModal = () => {
      if (!modal) return;
      modal.hidden = true;
      if (player) {
        player.pause();
        player.removeAttribute('src');
        player.load();
      }
    };
    root.querySelectorAll('[data-dt-watch]').forEach(btn => {
      btn.addEventListener('click', () => {
        if (!modal || !player) return;
        player.src = `${ENDPOINT}?action=video&id=${encodeURIComponent(btn.dataset.dtWatch)}`;
        modal.hidden = false;
      });
    });
    root.querySelector('[data-dt-modal-close]')?.addEventListener('click', closeModal);
    modal?.addEventListener('click', e => {
      if (e.target === modal) closeModal();
    });
  }

  async function loadData() {
    try {
      const res = await api('admin-data', { query: state.filters });
      state.authenticated = true;
      state.data = res;
      if (state.preset === 'today') {
        state.filters.from = res.todayYmd;
        state.filters.to = res.todayYmd;
      }
      render();
    } catch (err) {
      if (err.status === 401) {
        state.authenticated = false;
        state.data = null;
        render();
        return;
      }
      state.notice = { text: err.message || 'Could not load admin dashboard.', error: true };
      render();
    }
  }

  api('admin-session')
    .then(res => {
      state.authenticated = Boolean(res.ok);
      if (state.authenticated) return loadData();
      render();
    })
    .catch(() => render());
}

initAdminDoubtsPortal();
