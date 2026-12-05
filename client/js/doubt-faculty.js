const ENDPOINT = '/api/doubts';
const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
const ALLOWED_VIDEO_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/x-m4v',
  'video/x-matroska',
  'video/ogg',
  'video/mpeg',
  'video/3gpp'
]);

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

const formatFileSize = bytes => {
  const mb = (Number(bytes) || 0) / (1024 * 1024);
  return `${mb.toFixed(2)} MB`;
};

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

function uploadWithProgress(url, method, headers, file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    if (method === 'POST') xhr.withCredentials = true;
    for (const [k, v] of Object.entries(headers || {})) {
      xhr.setRequestHeader(k, v);
    }
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && typeof onProgress === 'function') {
        onProgress(Math.round((event.loaded / event.total) * 100));
      }
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        let parsed = null;
        try {
          parsed = JSON.parse(xhr.responseText || '{}');
        } catch {}
        resolve(parsed);
      } else {
        let msg = 'Video upload failed.';
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          if (parsed?.message || parsed?.error?.message) msg = parsed.message || parsed.error.message;
        } catch {}
        reject(new Error(msg));
      }
    };
    xhr.onerror = () => reject(new Error('Network error while uploading video.'));
    xhr.send(file);
  });
}

function initFacultyDoubtPortal() {
  const root = document.getElementById('doubt-app');
  if (!root) return;

  let state = {
    subjects: ['Physics', 'Chemistry', 'Mathematics', 'Biology', 'Science', 'Other'],
    loggedIn: false,
    dashboard: null,
    pendingFile: null,
    isSubmitting: false
  };

  function render() {
    const fac = state.dashboard?.faculty;
    const recent = state.dashboard?.recentDoubts || [];
    const todayCount = state.dashboard?.todayCount ?? 0;
    const todayEarnings = state.dashboard?.todayEarnings ?? 0;

    root.innerHTML = `
      <div class="dt-shell">
        <header class="dt-topbar">
          <div class="dt-topbar-inner">
            <div class="dt-brand">
              <img src="/mainlogo.png" alt="My JEE Mentor">
              <div class="dt-brand-meta">
                <span class="dt-portal-pill">Private · Faculty Doubt Desk</span>
                <strong class="dt-brand-title">Doubt Tracker</strong>
              </div>
            </div>
            <div class="dt-topbar-actions">
              ${fac ? `<span class="dt-user-chip">👤 ${escapeHtml(fac.name)}</span>` : ''}
              <button type="button" class="dt-btn-sm is-danger" data-dt-logout>Logout</button>
            </div>
          </div>
        </header>

        <main class="dt-main">
          ${state.loggedIn ? `
            <!-- Today's Summary KPIs -->
            <section class="dt-kpi-grid" aria-label="Today's summary">
              <article class="dt-kpi-card">
                <span class="dt-kpi-label">Today's Doubts Solved</span>
                <strong class="dt-kpi-value" data-dt-today-count>${escapeHtml(todayCount)}</strong>
                <span class="dt-kpi-meta">Asia/Kolkata (${escapeHtml(state.dashboard?.todayYmd || '')})</span>
              </article>
              <article class="dt-kpi-card is-green">
                <span class="dt-kpi-label">Today's Earnings</span>
                <strong class="dt-kpi-value" data-dt-today-earnings>${escapeHtml(formatInr(todayEarnings))}</strong>
                <span class="dt-kpi-meta">Calculated at submitted rate snapshot</span>
              </article>
</section>

            <!-- Submit Doubt Card -->
            <section class="dt-card">
              <div class="dt-card-head">
                <div>
                  <span class="eyebrow">NEW SUBMISSION</span>
                  <h2>Log a Solved Doubt</h2>
                  <p class="dt-card-sub">Submit the question along with an <code>https://</code> solution video link and/or a video file (max 20 MB).</p>
                </div>
              </div>

              <form class="dt-form" data-dt-submit-form>
                <div class="dt-form-grid-2">
                  <label class="dt-field">
                    Subject *
                    <select name="subject" required>
                      <option value="">Select subject</option>
                      ${state.subjects.map(sub => `<option value="${escapeHtml(sub)}">${escapeHtml(sub)}</option>`).join('')}
                    </select>
                  </label>
                  <label class="dt-field">
                    Video Link (https:// only)
                    <input name="videoUrl" type="url" maxlength="2048" placeholder="https://drive.google.com/... or https://youtu.be/...">
                    <span class="dt-field-hint">Optional if uploading a video file below.</span>
                  </label>
                </div>

                <label class="dt-field">
                  Question *
                  <textarea name="question" required maxlength="2000" placeholder="Write or paste the doubt question clearly..."></textarea>
                </label>

                <div class="dt-field">
                  <span>Upload Solution Video (optional, max 20 MB)</span>
                  <div class="dt-upload-box" data-dt-dropzone>
                    <div class="dt-upload-row">
                      <input type="file" accept="video/mp4,video/webm,video/quicktime,video/x-m4v,video/x-matroska,video/ogg,video/mpeg,video/3gpp" data-dt-file hidden>
                      <button type="button" class="dt-btn-sm" data-dt-pick-file>Choose Video File</button>
                      <span class="dt-field-hint">MP4, WebM, MOV, M4V, MKV · Max 20 MB</span>
                    </div>
                    <div class="dt-upload-file-meta" data-dt-file-meta hidden></div>
                    <div class="dt-progress-track" data-dt-progress-wrap hidden>
                      <div class="dt-progress-fill" data-dt-progress-bar></div>
                    </div>
                  </div>
                </div>

                <div class="dt-upload-row">
                  <p class="dt-status" data-dt-submit-status role="status" aria-live="polite"></p>
                  <button type="submit" class="btn btn-primary" data-dt-submit-btn>Submit Solved Doubt</button>
                </div>
              </form>
            </section>

            <!-- Recent Submissions -->
            <section class="dt-card">
              <div class="dt-card-head">
                <div>
                  <span class="eyebrow">MY LOGS</span>
                  <h2>Recent Submissions</h2>
                  <p class="dt-card-sub">Showing your latest ${recent.length} submitted doubts.</p>
                </div>
              </div>
              ${recent.length === 0 ? `
                <p class="dt-empty">No doubts submitted yet. Log your first solved doubt above.</p>
              ` : `
                <div class="dt-table-wrap">
                  <table class="dt-table">
                    <thead>
                      <tr>
                        <th>Submitted (IST)</th>
                        <th>Subject</th>
                        <th>Question</th>
                        <th>Video</th>
                        <th>Rate</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${recent.map(d => `
                        <tr>
                          <td style="white-space:nowrap;">${escapeHtml(formatIstTime(d.created_at))}</td>
                          <td><span class="dt-subject-chip">${escapeHtml(d.subject)}</span></td>
                          <td><div class="dt-question-cell">${escapeHtml(d.question)}</div></td>
                          <td>
                            <div class="dt-actions-row">
                              ${d.video_url ? `<a class="dt-btn-sm" href="${escapeHtml(d.video_url)}" target="_blank" rel="noopener noreferrer">Open Link ↗</a>` : ''}
                              ${d.video_file_url ? `<button type="button" class="dt-btn-sm" data-dt-watch="${escapeHtml(d.id)}">▶ Watch Video</button>` : ''}
                            </div>
                          </td>
                          <td><strong>${escapeHtml(formatInr(d.rate_at_submit))}</strong></td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              `}
            </section>
          ` : ''}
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
    root.querySelector('[data-dt-logout]')?.addEventListener('click', async () => {
      try {
        await fetch('/api/faculty?action=logout', { method: 'POST', credentials: 'same-origin' });
      } catch {}
      location.assign('/login.html');
    });

    const submitForm = root.querySelector('[data-dt-submit-form]');
    if (submitForm) {
      const fileInput = root.querySelector('[data-dt-file]');
      const pickBtn = root.querySelector('[data-dt-pick-file]');
      const dropzone = root.querySelector('[data-dt-dropzone]');
      const fileMeta = root.querySelector('[data-dt-file-meta]');
      const progressWrap = root.querySelector('[data-dt-progress-wrap]');
      const progressBar = root.querySelector('[data-dt-progress-bar]');
      const statusEl = root.querySelector('[data-dt-submit-status]');
      const submitBtn = root.querySelector('[data-dt-submit-btn]');

      const updateFilePreview = () => {
        if (!state.pendingFile) {
          fileMeta.hidden = true;
          fileMeta.innerHTML = '';
          return;
        }
        fileMeta.hidden = false;
        fileMeta.innerHTML = `
          <span>🎬 <strong>${escapeHtml(state.pendingFile.name)}</strong> (${escapeHtml(formatFileSize(state.pendingFile.size))})</span>
          <button type="button" class="dt-btn-sm is-danger" data-dt-clear-file>Remove</button>
        `;
        fileMeta.querySelector('[data-dt-clear-file]')?.addEventListener('click', () => {
          state.pendingFile = null;
          if (fileInput) fileInput.value = '';
          updateFilePreview();
        });
      };

      const acceptFile = file => {
        if (!file) return;
        const mime = String(file.type || '').split(';')[0].trim().toLowerCase();
        if (!ALLOWED_VIDEO_TYPES.has(mime)) {
          statusEl.className = 'dt-status is-error';
          statusEl.textContent = 'Invalid file type. Only video files (MP4, WebM, MOV, M4V, MKV) are allowed.';
          return;
        }
        if (file.size <= 0 || file.size > MAX_VIDEO_BYTES) {
          statusEl.className = 'dt-status is-error';
          statusEl.textContent = `Video must be 20 MB or smaller (selected: ${formatFileSize(file.size)}).`;
          return;
        }
        statusEl.className = 'dt-status';
        statusEl.textContent = '';
        state.pendingFile = file;
        updateFilePreview();
      };

      pickBtn?.addEventListener('click', () => fileInput?.click());
      fileInput?.addEventListener('change', () => acceptFile(fileInput.files?.[0]));
      dropzone?.addEventListener('dragover', e => {
        e.preventDefault();
        dropzone.classList.add('is-dragover');
      });
      dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
      dropzone?.addEventListener('drop', e => {
        e.preventDefault();
        dropzone.classList.remove('is-dragover');
        acceptFile(e.dataTransfer?.files?.[0]);
      });

      submitForm.addEventListener('submit', async event => {
        event.preventDefault();
        if (state.isSubmitting) return;

        const subject = submitForm.elements.subject.value.trim();
        const question = submitForm.elements.question.value.trim();
        const videoUrl = submitForm.elements.videoUrl.value.trim();

        if (!subject) {
          statusEl.className = 'dt-status is-error';
          statusEl.textContent = 'Please select a subject.';
          return;
        }
        if (!question) {
          statusEl.className = 'dt-status is-error';
          statusEl.textContent = 'Please enter the doubt question.';
          return;
        }
        if (videoUrl) {
          try {
            const parsed = new URL(videoUrl);
            if (parsed.protocol !== 'https:') throw new Error();
          } catch {
            statusEl.className = 'dt-status is-error';
            statusEl.textContent = 'Video link must start with https://';
            return;
          }
        }
        if (!videoUrl && !state.pendingFile) {
          statusEl.className = 'dt-status is-error';
          statusEl.textContent = 'Please provide an https:// video link and/or upload a video file.';
          return;
        }

        state.isSubmitting = true;
        submitBtn.disabled = true;
        statusEl.className = 'dt-status';

        try {
          let videoFileUrl = '';
          if (state.pendingFile) {
            statusEl.textContent = 'Preparing video upload…';
            progressWrap.hidden = false;
            progressBar.style.width = '5%';

            const prep = await api('prepare-upload', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                filename: state.pendingFile.name,
                contentType: state.pendingFile.type,
                size: state.pendingFile.size
              })
            });

            statusEl.textContent = 'Uploading video…';
            if (prep.mode === 'presigned') {
              await uploadWithProgress(prep.presignedUrl, 'PUT', prep.headers, state.pendingFile, pct => {
                progressBar.style.width = `${Math.max(10, pct)}%`;
              });
              videoFileUrl = prep.videoFileUrl;
            } else {
              const uploaded = await uploadWithProgress(
                prep.uploadUrl,
                'POST',
                {
                  'content-type': state.pendingFile.type,
                  'x-file-name': state.pendingFile.name
                },
                state.pendingFile,
                pct => {
                  progressBar.style.width = `${Math.max(10, pct)}%`;
                }
              );
              videoFileUrl = uploaded?.videoFileUrl || '';
            }
            progressBar.style.width = '100%';
          }

          statusEl.textContent = 'Saving doubt entry…';
          const res = await api('submit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              subject,
              question,
              videoUrl,
              videoFileUrl
            })
          });

          state.dashboard = res.dashboard;
          state.pendingFile = null;
          render();
          const newStatus = root.querySelector('[data-dt-submit-status]');
          if (newStatus) {
            newStatus.className = 'dt-status is-success';
            newStatus.textContent = '✓ Doubt submitted and added to your earnings!';
          }
        } catch (err) {
          if (err.status === 401) {
            location.replace('/login.html');
            return;
          }
          statusEl.className = 'dt-status is-error';
          statusEl.textContent = err.message || 'Could not submit doubt.';
        } finally {
          state.isSubmitting = false;
          if (submitBtn) submitBtn.disabled = false;
          if (progressWrap) progressWrap.hidden = true;
        }
      });
    }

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

  async function bootstrap() {
    try {
      const res = await api('faculty-dashboard');
      state.subjects = res.subjects || state.subjects;
      state.loggedIn = true;
      state.dashboard = res.dashboard;
      render();
    } catch (err) {
      if (err.status === 401 || err.status === 403) { location.replace('/login.html'); return; }
      root.innerHTML = `<div class="dt-shell"><main class="dt-main"><section class="dt-card dt-auth-card"><h2>Access Unavailable</h2><p class="dt-status is-error">${escapeHtml(err.message || 'Could not load faculty doubt tracker.')}</p></section></main></div>`;
    }
  }

  bootstrap();
}

initFacultyDoubtPortal();
