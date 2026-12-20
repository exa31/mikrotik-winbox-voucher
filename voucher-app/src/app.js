// Tauri v2 IPC invoke helper (exposed via app.withGlobalTauri = true)
const invoke = (cmd, args = {}) => {
  if (!window.__TAURI__?.core?.invoke) {
    return Promise.reject(new Error('Tauri Rust bridge tidak tersedia'));
  }
  return window.__TAURI__.core.invoke(cmd, args);
};

// ==========================================================================
// APPLICATION STATE
// ==========================================================================
const state = {
  connected: false,
  neighbors: [],
  savedRouters: [],
  snapshot: null,
  lastBatch: [],
  selectedVoucherIds: new Set(),
  editingProfile: null,
  lastTrialQrSvg: '',
  pollTimer: null,
};

// ==========================================================================
// UTILITY HELPERS
// ==========================================================================
function escapeHtml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function formatBytes(bytes) {
  if (bytes === undefined || bytes === null || bytes === '' || bytes === '0') return '0 B';
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) return String(bytes);
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(Math.floor(Math.log(num) / Math.log(1024)), units.length - 1);
  return `${(num / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function formatUptimeSecs(secs) {
  if (secs === null || secs === undefined) return '-';
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function showToast(message, type = 'success') {
  const container = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = `${type === 'success' ? '✓' : '⚠'} ${message}`;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateX(20px)';
    setTimeout(() => el.remove(), 260);
  }, 3200);
}

function showWinboxAlert(message, type = 'error') {
  const el = document.getElementById('winbox-alert');
  el.className = `winbox-alert ${type}`;
  el.textContent = `${type === 'error' ? '⚠' : '✓'} ${message}`;
  el.hidden = false;
}

function hideWinboxAlert() {
  document.getElementById('winbox-alert').hidden = true;
}

// Native <dialog> confirmation helper (replaces blocking window.confirm)
function confirmAction(title, message, okLabel = 'Ya, Lanjutkan') {
  return new Promise((resolve) => {
    const dialog = document.getElementById('dialog-confirm');
    document.getElementById('dialog-confirm-title').textContent = title;
    document.getElementById('dialog-confirm-message').textContent = message;
    document.getElementById('dialog-confirm-ok').textContent = okLabel;

    const onClose = () => {
      const confirmed = dialog.returnValue === 'confirm';
      dialog.returnValue = '';
      resolve(confirmed);
    };
    dialog.addEventListener('close', onClose, { once: true });
    dialog.showModal();
  });
}

// Light-dismiss fallback for <dialog closedby="any"> on WKWebView / Safari
function setupDialogLightDismissFallback() {
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    const isOutside = (e, dialog) => {
      const r = dialog.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
      let pressedOutside = false;
      dialog.addEventListener('pointerdown', (e) => {
        pressedOutside = isOutside(e, dialog);
      });
      dialog.addEventListener('pointerup', (e) => {
        if (pressedOutside && isOutside(e, dialog)) dialog.close();
      });
    }
  }

  for (const btn of document.querySelectorAll('[data-close-dialog]')) {
    btn.addEventListener('click', () => {
      const id = btn.getAttribute('data-close-dialog');
      document.getElementById(id)?.close();
    });
  }
}

// Accessible tablist wiring with keyboard Left/Right navigation
function wireTablist(tablistSelector, attrName, onSwitch) {
  const tablist = document.querySelector(tablistSelector);
  if (!tablist) return;
  const tabs = Array.from(tablist.querySelectorAll('[role="tab"]'));

  const activate = (targetTab, focusTab = false) => {
    for (const tab of tabs) {
      const selected = tab === targetTab;
      tab.setAttribute('aria-selected', String(selected));
      const panelId = tab.getAttribute(attrName);
      const panel = document.getElementById(panelId);
      if (panel) panel.hidden = !selected;
    }
    if (focusTab) targetTab.focus();
    if (onSwitch) onSwitch(targetTab.getAttribute(attrName));
  };

  for (const tab of tabs) {
    tab.addEventListener('click', () => activate(tab));
    tab.addEventListener('keydown', (e) => {
      const idx = tabs.indexOf(tab);
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        activate(tabs[(idx + 1) % tabs.length], true);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        activate(tabs[(idx - 1 + tabs.length) % tabs.length], true);
      }
    });
  }
}

// ==========================================================================
// STAGE 1: WINBOX DISCOVERY & LOGIN
// ==========================================================================
async function initApp() {
  setupDialogLightDismissFallback();

  wireTablist('.winbox-tablist', 'data-wb-panel', (panelId) => {
    if (panelId === 'wb-panel-saved') loadSavedRouters();
  });

  wireTablist('.nav-tabs', 'data-panel', (panelId) => {
    if (panelId === 'panel-print') renderPrintCards();
  });

  // WinBox controls
  document.getElementById('winbox-form').addEventListener('submit', handleConnect);
  document.getElementById('btn-scan-neighbors').addEventListener('click', () => scanNeighbors(true));
  document.getElementById('btn-quick-fill').addEventListener('click', quickFillFirstNeighbor);
  document.getElementById('btn-toggle-pass').addEventListener('click', togglePasswordVisibility);

  // Workspace controls
  document.getElementById('btn-disconnect').addEventListener('click', handleDisconnect);
  document.getElementById('btn-refresh-all').addEventListener('click', () => refreshFullSnapshot(true));
  document.getElementById('btn-refresh-overview-active').addEventListener('click', () => pollTelemetry(true));
  document.getElementById('btn-refresh-active').addEventListener('click', () => pollTelemetry(true));

  document.getElementById('btn-open-generate-header').addEventListener('click', () => openGenerateDialog());
  document.getElementById('btn-gen-from-hotspot').addEventListener('click', () => openGenerateDialog());
  document.getElementById('btn-gen-from-vouchers').addEventListener('click', () => openGenerateDialog());
  document.getElementById('btn-open-profile-modal').addEventListener('click', openCreateProfileDialog);

  // Voucher filters & bulk actions
  document.getElementById('voucher-search').addEventListener('input', renderVouchersTable);
  document.getElementById('voucher-filter-profile').addEventListener('change', renderVouchersTable);
  document.getElementById('voucher-filter-status').addEventListener('change', renderVouchersTable);
  document.getElementById('voucher-select-all').addEventListener('change', toggleSelectAllVouchers);
  document.getElementById('btn-delete-selected').addEventListener('click', handleBulkDeleteVouchers);
  document.getElementById('btn-print-selected').addEventListener('click', () => {
    document.getElementById('print-source').value = 'selected';
    switchWorkspaceTab('tab-btn-print');
  });

  // Forms
  document.getElementById('generate-form').addEventListener('submit', handleGenerateVouchers);
  document.getElementById('create-profile-form').addEventListener('submit', handleSaveProfile);
  document.getElementById('dialog-profile').addEventListener('close', () => {
    state.editingProfile = null;
  });
  wireRatePresetSync('prof-rate-preset', 'prof-rate-val');
  wireRatePresetSync('trial-cfg-rate-preset', 'trial-cfg-rate-val');
  document.getElementById('trial-cfg-user-profile').addEventListener('change', (e) => {
    const selectedName = e.target.value;
    const prof = (state.snapshot?.userProfiles || []).find((p) => p.name === selectedName);
    const rate = prof?.['rate-limit'] || '';
    document.getElementById('trial-user-prof-label').textContent = selectedName || '-';
    document.getElementById('trial-cfg-rate-val').value = rate;
    syncRatePresetFromValue('trial-cfg-rate-preset', rate);
  });

  // Print controls
  document.getElementById('btn-print-now').addEventListener('click', () => window.print());
  document.getElementById('print-source').addEventListener('change', renderPrintCards);
  document.getElementById('print-layout').addEventListener('change', renderPrintCards);
  document.getElementById('print-brand-name').addEventListener('input', renderPrintCards);
  document.getElementById('print-login-url').addEventListener('input', renderPrintCards);

  // Free trial controls
  document.getElementById('trial-config-form').addEventListener('submit', handleSaveTrialConfig);
  document.getElementById('btn-reset-trial').addEventListener('click', handleResetTrial);

  // Free trial QR poster controls
  for (const id of ['qr-trial-mode', 'qr-trial-title', 'qr-trial-ssid', 'qr-trial-security', 'qr-trial-wifi-pass', 'qr-trial-portal-url']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.addEventListener(el.tagName === 'SELECT' ? 'change' : 'input', scheduleTrialQrPreview);
  }
  document.getElementById('btn-print-trial-qr').addEventListener('click', printTrialQrPoster);
  document.getElementById('btn-download-trial-qr').addEventListener('click', downloadTrialQrSvg);

  // Live MNDP stream listener (neighbors appear immediately as UDP packets arrive)
  if (window.__TAURI__?.event?.listen) {
    window.__TAURI__.event.listen('mndp-neighbor', (event) => {
      const n = event.payload;
      if (!n) return;
      mergeLiveNeighbor(n);
    });
  }

  // Startup: pre-fill saved config/routers & immediately detect MikroTik neighbors via MNDP
  await prefillCredentials();
  await loadSavedRouters();
  await scanNeighbors(false);
}

function mergeLiveNeighbor(neighbor) {
  const key = neighbor.mac || neighbor.ip;
  const idx = state.neighbors.findIndex((x) => (x.mac || x.ip) === key);
  if (idx >= 0) {
    state.neighbors[idx] = neighbor;
  } else {
    state.neighbors.push(neighbor);
    state.neighbors.sort((a, b) => (a.identity || '').localeCompare(b.identity || ''));
  }

  document.getElementById('wb-neighbors-count').textContent = state.neighbors.length;
  const pill = document.getElementById('wb-detect-pill');
  pill.className = 'detect-pill found';
  pill.innerHTML = `<span>●</span><span id="wb-detect-pill-text">Terdeteksi ${state.neighbors.length} MikroTik</span>`;

  const hostEl = document.getElementById('wb-host');
  if (!hostEl.value.trim() && neighbor.ip) {
    hostEl.value = neighbor.ip;
  }
  renderNeighborsTable();
  updateNeighborsDatalist();
}

function togglePasswordVisibility() {
  const input = document.getElementById('wb-pass');
  const btn = document.getElementById('btn-toggle-pass');
  const isPass = input.type === 'password';
  input.type = isPass ? 'text' : 'password';
  btn.textContent = isPass ? 'Tutup' : 'Lihat';
}

async function prefillCredentials() {
  try {
    const cfg = await invoke('get_last_config');
    if (cfg?.host) document.getElementById('wb-host').value = cfg.host;
    if (cfg?.user) document.getElementById('wb-user').value = cfg.user;
    if (cfg?.port) document.getElementById('wb-port').value = cfg.port;
    if (cfg?.pass) document.getElementById('wb-pass').value = cfg.pass;
  } catch (e) {
    console.warn('Prefill config skipped:', e);
  }
}

async function scanNeighbors(manual = false) {
  const pill = document.getElementById('wb-detect-pill');
  const pillText = document.getElementById('wb-detect-pill-text');
  const scanBtn = document.getElementById('btn-scan-neighbors');
  const tbody = document.getElementById('wb-neighbors-tbody');

  scanBtn.disabled = true;
  pill.className = 'detect-pill scanning';
  pill.innerHTML = '<span class="spinner-inline"></span><span id="wb-detect-pill-text">Memindai jaringan (MNDP)...</span>';

  tbody.innerHTML = `
    <tr>
      <td colspan="8" class="table-empty">
        <div class="scanning-indicator">
          <span class="spinner-inline"></span>
          <span>Mendeteksi perangkat MikroTik di LAN / WiFi (UDP 5678)...</span>
        </div>
      </td>
    </tr>
  `;

  try {
    const neighbors = await invoke('scan_neighbors', { timeoutMs: 3500 });
    state.neighbors = Array.isArray(neighbors) ? neighbors : [];
    document.getElementById('wb-neighbors-count').textContent = state.neighbors.length;

    if (state.neighbors.length > 0) {
      pill.className = 'detect-pill found';
      pill.innerHTML = `<span>●</span><span id="wb-detect-pill-text">Terdeteksi ${state.neighbors.length} MikroTik</span>`;
      const hostEl = document.getElementById('wb-host');
      if (!hostEl.value.trim()) {
        hostEl.value = state.neighbors[0].ip;
      }
      if (manual) showToast(`Ditemukan ${state.neighbors.length} perangkat MikroTik!`);
    } else {
      pill.className = 'detect-pill empty';
      pill.innerHTML = `<span>○</span><span id="wb-detect-pill-text">Tidak terdeteksi via MNDP (input IP manual)</span>`;
      if (manual) showToast('Tidak ada MikroTik terdeteksi. Cek izin Local Network di macOS atau isi IP manual.', 'error');
    }

    renderNeighborsTable();
    updateNeighborsDatalist();
  } catch (err) {
    pill.className = 'detect-pill empty';
    pill.innerHTML = `<span>⚠</span><span id="wb-detect-pill-text">Gagal pindai MNDP</span>`;
    tbody.innerHTML = `<tr><td colspan="8" class="table-empty">Gagal memindai MNDP: ${escapeHtml(err)}</td></tr>`;
  } finally {
    scanBtn.disabled = false;
  }
}

function renderNeighborsTable() {
  const tbody = document.getElementById('wb-neighbors-tbody');
  if (state.neighbors.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" class="table-empty">
          Tidak ada perangkat MikroTik terdeteksi melalui MNDP (UDP 5678).<br>
          <span style="font-size: 12px;">Pastikan laptop di jaringan yang sama dengan MikroTik. Di macOS, cek <strong>System Settings → Privacy &amp; Security → Local Network</strong> agar izin aplikasi ini aktif, atau masukkan IP router manual di atas.</span>
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = state.neighbors
    .map(
      (n, idx) => `
      <tr data-neighbor-idx="${idx}" title="Klik untuk isi IP, klik ganda untuk langsung Connect">
        <td class="font-mono" style="color: #38bdf8; font-weight: 700;">${escapeHtml(n.ip)}</td>
        <td class="font-mono">${escapeHtml(n.mac || '-')}</td>
        <td style="font-weight: 700; color: #fff;">${escapeHtml(n.identity || 'MikroTik')}</td>
        <td>${escapeHtml(n.version || '-')}</td>
        <td><span class="profile-tag">${escapeHtml(n.board || n.platform || 'Router')}</span></td>
        <td>${escapeHtml(n.interface || '-')}</td>
        <td class="font-mono">${escapeHtml(formatUptimeSecs(n.uptimeSecs))}</td>
        <td>
          <button type="button" class="btn btn-secondary btn-sm" data-pick-neighbor="${idx}">Pilih</button>
        </td>
      </tr>
    `
    )
    .join('');

  for (const row of tbody.querySelectorAll('tr[data-neighbor-idx]')) {
    const idx = Number(row.getAttribute('data-neighbor-idx'));
    row.addEventListener('click', () => selectNeighbor(idx, row));
    row.addEventListener('dblclick', () => {
      selectNeighbor(idx, row);
      document.getElementById('winbox-form').requestSubmit();
    });
  }

  for (const btn of tbody.querySelectorAll('[data-pick-neighbor]')) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = Number(btn.getAttribute('data-pick-neighbor'));
      selectNeighbor(idx, btn.closest('tr'));
    });
  }
}

function updateNeighborsDatalist() {
  const dl = document.getElementById('detected-neighbors-list');
  dl.innerHTML = state.neighbors
    .map(
      (n) =>
        `<option value="${escapeHtml(n.ip)}">${escapeHtml(n.identity)} (${escapeHtml(n.board || 'MikroTik')}) - ${escapeHtml(n.mac)}</option>`
    )
    .join('');
}

function selectNeighbor(idx, rowEl) {
  const n = state.neighbors[idx];
  if (!n) return;
  document.getElementById('wb-host').value = n.ip;
  document.getElementById('wb-port').value = '8728';

  // If this router is already in savedRouters, auto-fill its saved login/pass too
  const saved = state.savedRouters.find((r) => r.host === n.ip);
  if (saved) {
    document.getElementById('wb-user').value = saved.user || 'admin';
    document.getElementById('wb-port').value = saved.port || 8728;
    if (saved.pass) document.getElementById('wb-pass').value = saved.pass;
  }

  for (const tr of document.querySelectorAll('#wb-neighbors-tbody tr')) {
    tr.classList.remove('active-row');
  }
  if (rowEl) rowEl.classList.add('active-row');
  document.getElementById('wb-pass').focus();
}

function quickFillFirstNeighbor() {
  if (state.neighbors.length > 0) {
    selectNeighbor(0, document.querySelector('#wb-neighbors-tbody tr[data-neighbor-idx="0"]'));
    showToast(`Dipilih: ${state.neighbors[0].identity} (${state.neighbors[0].ip})`);
  } else {
    scanNeighbors(true);
  }
}

async function loadSavedRouters() {
  try {
    const list = await invoke('get_saved_routers');
    state.savedRouters = Array.isArray(list) ? list : [];
    document.getElementById('wb-saved-count').textContent = state.savedRouters.length;

    // Pre-fill top saved router credentials if form host is empty or matches
    if (state.savedRouters.length > 0) {
      const top = state.savedRouters[0];
      const hostEl = document.getElementById('wb-host');
      if (!hostEl.value.trim() || hostEl.value.trim() === top.host) {
        hostEl.value = top.host;
        document.getElementById('wb-port').value = top.port || 8728;
        document.getElementById('wb-user').value = top.user || 'admin';
        if (top.pass && !document.getElementById('wb-pass').value) {
          document.getElementById('wb-pass').value = top.pass;
        }
      }
    }

    renderSavedRoutersTable();
  } catch (e) {
    console.warn('Failed to load saved routers:', e);
  }
}

function renderSavedRoutersTable() {
  const tbody = document.getElementById('wb-saved-tbody');
  if (state.savedRouters.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="table-empty">Belum ada router tersimpan.</td></tr>`;
    return;
  }

  tbody.innerHTML = state.savedRouters
    .map((r, idx) => {
      const dateStr = r.lastConnected ? new Date(r.lastConnected).toLocaleString('id-ID') : '-';
      return `
        <tr data-saved-idx="${idx}">
          <td>
            <strong style="color: #fff;">${escapeHtml(r.identity || 'MikroTik')}</strong>
            ${r.board ? `<span style="font-size: 11px; color: var(--text-muted);"> (${escapeHtml(r.board)})</span>` : ''}
          </td>
          <td class="font-mono" style="color: #38bdf8;">${escapeHtml(r.host)}</td>
          <td class="font-mono">${escapeHtml(r.port || 8728)}</td>
          <td>${escapeHtml(r.user || 'admin')}</td>
          <td style="font-size: 11.5px; color: var(--text-muted);">${escapeHtml(dateStr)}</td>
          <td>
            <div class="row-actions">
              <button type="button" class="btn btn-primary btn-sm" data-saved-connect="${idx}">Connect</button>
              <button type="button" class="btn btn-danger btn-sm" data-saved-delete="${idx}">Hapus</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  for (const row of tbody.querySelectorAll('tr[data-saved-idx]')) {
    const idx = Number(row.getAttribute('data-saved-idx'));
    row.addEventListener('click', () => fillFromSaved(idx));
    row.addEventListener('dblclick', () => {
      fillFromSaved(idx);
      document.getElementById('winbox-form').requestSubmit();
    });
  }

  for (const btn of tbody.querySelectorAll('[data-saved-connect]')) {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      fillFromSaved(Number(btn.getAttribute('data-saved-connect')));
      document.getElementById('winbox-form').requestSubmit();
    });
  }

  for (const btn of tbody.querySelectorAll('[data-saved-delete]')) {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const r = state.savedRouters[Number(btn.getAttribute('data-saved-delete'))];
      if (!r) return;
      const ok = await confirmAction('Hapus Router Tersimpan', `Hapus "${r.identity || r.host}" (${r.host}) dari daftar?`, 'Hapus');
      if (!ok) return;
      try {
        await invoke('delete_saved_router', { id: r.id, host: r.host });
        showToast('Router dihapus dari daftar tersimpan');
        await loadSavedRouters();
      } catch (err) {
        showToast(`Gagal menghapus: ${err}`, 'error');
      }
    });
  }
}

function fillFromSaved(idx) {
  const r = state.savedRouters[idx];
  if (!r) return;
  document.getElementById('wb-host').value = r.host;
  document.getElementById('wb-port').value = r.port || 8728;
  document.getElementById('wb-user').value = r.user || 'admin';
  document.getElementById('wb-pass').value = r.pass || '';
}

async function handleConnect(e) {
  e.preventDefault();
  hideWinboxAlert();

  const host = document.getElementById('wb-host').value.trim();
  const port = Number(document.getElementById('wb-port').value || 8728);
  const user = document.getElementById('wb-user').value.trim();
  const pass = document.getElementById('wb-pass').value;
  const keepPassword = document.getElementById('wb-keep-pass').checked;
  const save = document.getElementById('wb-save-profile').checked;

  if (!host) {
    showWinboxAlert('Alamat IP / Host MikroTik wajib diisi.');
    document.getElementById('wb-host').focus();
    return;
  }
  if (!user) {
    showWinboxAlert('Username login wajib diisi.');
    document.getElementById('wb-user').focus();
    return;
  }

  const btn = document.getElementById('btn-winbox-connect');
  const txt = document.getElementById('wb-connect-text');
  const icon = document.getElementById('wb-connect-icon');

  btn.disabled = true;
  txt.textContent = 'Menghubungkan...';
  icon.innerHTML = '<span class="spinner-inline"></span>';

  try {
    const snapshot = await invoke('connect_router', {
      req: { host, port, user, pass, keepPassword, save },
    });

    state.connected = true;
    state.snapshot = snapshot;
    state.lastBatch = [];
    state.selectedVoucherIds.clear();

    enterWorkspace(snapshot);
    showToast(`Terhubung ke ${snapshot.session.identity} (${snapshot.session.host})`);
  } catch (err) {
    showWinboxAlert(String(err));
  } finally {
    btn.disabled = false;
    txt.textContent = 'Connect';
    icon.textContent = '⚡';
  }
}

// ==========================================================================
// STAGE 2: WORKSPACE TRANSITION & RENDERING
// ==========================================================================
function enterWorkspace(snapshot) {
  document.getElementById('view-winbox').hidden = true;
  document.getElementById('view-workspace').hidden = false;

  // Populate print brand/login defaults from router identity & hotspot profile
  const brandInput = document.getElementById('print-brand-name');
  if (brandInput && snapshot.session.identity) {
    brandInput.value = `${snapshot.session.identity.toUpperCase()} WIFI`;
  }
  const loginUrlInput = document.getElementById('print-login-url');
  const firstProf = (snapshot.hotspotProfiles || []).find((p) => p['dns-name'] || p['hotspot-address']);
  const defaultPortalUrl = firstProf
    ? ((firstProf['dns-name'] || firstProf['hotspot-address'] || '10.10.10.1').startsWith('http')
        ? (firstProf['dns-name'] || firstProf['hotspot-address'])
        : `http://${firstProf['dns-name'] || firstProf['hotspot-address']}`)
    : `http://${snapshot.session.host}`;
  if (loginUrlInput && (firstProf || !loginUrlInput.value)) {
    loginUrlInput.value = defaultPortalUrl;
  }

  // Pre-fill Free Trial QR poster fields
  const qrTitleInput = document.getElementById('qr-trial-title');
  if (qrTitleInput && !qrTitleInput.value.trim()) {
    qrTitleInput.value = `${(snapshot.session.identity || 'HOTSPOT').toUpperCase()} FREE WIFI`;
  }
  const qrSsidInput = document.getElementById('qr-trial-ssid');
  if (qrSsidInput && !qrSsidInput.value.trim()) {
    qrSsidInput.value = snapshot.wirelessSsids?.[0] || snapshot.session.identity || 'Hotspot-WiFi';
  }
  const qrPortalInput = document.getElementById('qr-trial-portal-url');
  if (qrPortalInput && !qrPortalInput.value.trim()) {
    qrPortalInput.value = defaultPortalUrl;
  }

  renderFullSnapshot(snapshot);
  startTelemetryPolling();
}

async function handleDisconnect() {
  const ok = await confirmAction(
    'Ganti Router / Putus Koneksi',
    'Putuskan koneksi dari router saat ini dan kembali ke layar deteksi WinBox?',
    'Putuskan'
  );
  if (!ok) return;

  stopTelemetryPolling();
  try {
    await invoke('disconnect_router');
  } catch (e) {
    console.warn('Disconnect warning:', e);
  }

  state.connected = false;
  state.snapshot = null;
  state.selectedVoucherIds.clear();

  document.getElementById('view-workspace').hidden = true;
  document.getElementById('view-winbox').hidden = false;
  hideWinboxAlert();
  showToast('Koneksi diputus. Silakan pilih router lain.');
  await loadSavedRouters();
  await scanNeighbors(false);
}

function switchWorkspaceTab(tabButtonId) {
  const btn = document.getElementById(tabButtonId);
  if (btn) btn.click();
}

function startTelemetryPolling() {
  stopTelemetryPolling();
  state.pollTimer = setInterval(() => {
    if (state.connected) pollTelemetry(false);
  }, 5000);
}

function stopTelemetryPolling() {
  if (state.pollTimer) {
    clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
}

async function refreshFullSnapshot(notify = false) {
  try {
    const snapshot = await invoke('get_dashboard_snapshot');
    state.snapshot = snapshot;
    renderFullSnapshot(snapshot);
    if (notify) showToast('Data router berhasil diperbarui');
  } catch (err) {
    showToast(`Gagal memuat data: ${err}`, 'error');
  }
}

async function pollTelemetry(notify = false) {
  try {
    const update = await invoke('poll_telemetry');
    if (state.snapshot) {
      state.snapshot.session.identity = update.identity;
      state.snapshot.session.resource = update.resource;
      state.snapshot.activeUsers = update.activeUsers;
      renderHeaderAndStats(state.snapshot);
      renderActiveTables(update.activeUsers);
      document.getElementById('router-status-badge').classList.remove('offline');
    }
    if (notify) showToast('Daftar sesi aktif diperbarui');
  } catch (err) {
    const badge = document.getElementById('router-status-badge');
    badge.classList.add('offline');
    document.getElementById('router-status-text').textContent = 'Koneksi terganggu';
    if (notify) showToast(`Gagal refresh: ${err}`, 'error');
  }
}

function renderFullSnapshot(snapshot) {
  renderHeaderAndStats(snapshot);
  renderHotspotServersTable(snapshot.hotspotServers || [], snapshot.hotspotProfiles || []);
  renderActiveTables(snapshot.activeUsers || []);
  populateProfileSelectors(snapshot.userProfiles || [], snapshot.hotspotServers || []);
  renderVouchersTable();
  renderProfilesSection(snapshot.userProfiles || []);
  renderTrialConfig(snapshot.trialConfig);
  populateDetectedSsids(snapshot.wirelessSsids || []);
  updateTrialQrPreview();
  renderPrintCards();
}

function renderHeaderAndStats(snapshot) {
  const { session, hotspotServers = [], vouchers = [], activeUsers = [], userProfiles = [] } = snapshot;
  const res = session.resource || {};
  const board = res['board-name'] || 'Router';
  const ver = res['version'] || '';

  document.getElementById('ws-router-title').textContent = session.identity || 'MikroTik';
  document.getElementById('ws-router-subtitle').textContent = `${board} • RouterOS ${ver} • ${session.host}:${session.port}`;
  document.getElementById('router-status-badge').classList.remove('offline');
  document.getElementById('router-status-text').textContent = `Online (${session.host})`;

  const nonTrialVouchers = vouchers.filter((v) => v.name && !v.name.startsWith('T-') && v.name !== 'default-trial');
  const unusedCount = nonTrialVouchers.filter((v) => !v.uptime || v.uptime === '0s').length;

  document.getElementById('stat-hotspot-count').textContent = hotspotServers.length;
  document.getElementById('stat-hotspot-desc').textContent = `${userProfiles.length} Paket / User Profile`;
  document.getElementById('stat-total-vouchers').textContent = vouchers.length;
  document.getElementById('stat-unused-vouchers').textContent = `${unusedCount} voucher siap pakai`;
  document.getElementById('stat-online-users').textContent = activeUsers.length;
  document.getElementById('stat-cpu-load').textContent = `${res['cpu-load'] ?? 0}%`;
  document.getElementById('stat-ram-free').textContent = `RAM Bebas: ${formatBytes(res['free-memory'])} / ${formatBytes(res['total-memory'])}`;
  document.getElementById('stat-uptime').textContent = res.uptime || '-';
  document.getElementById('stat-ros-ver').textContent = `RouterOS ${ver || '-'}`;

  document.getElementById('count-hotspot').textContent = hotspotServers.length;
  document.getElementById('count-vouchers').textContent = vouchers.length;
  document.getElementById('count-active').textContent = activeUsers.length;
  document.getElementById('count-profiles').textContent = userProfiles.length;
}

function renderHotspotServersTable(servers, profiles) {
  const tbody = document.getElementById('hotspot-servers-tbody');
  if (servers.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="6" class="table-empty">
          Belum ada Hotspot Server yang dikonfigurasi di <code>/ip/hotspot</code> pada router ini.
        </td>
      </tr>
    `;
    return;
  }

  const profMap = new Map(profiles.map((p) => [p.name, p]));

  tbody.innerHTML = servers
    .map((s) => {
      const prof = profMap.get(s.profile) || {};
      const portal = prof['dns-name'] || prof['hotspot-address'] || '-';
      const isDisabled = s.disabled === 'true';
      return `
        <tr>
          <td><span class="code-badge">${escapeHtml(s.name || 'hotspot')}</span></td>
          <td class="font-mono">${escapeHtml(s.interface || '-')}</td>
          <td class="font-mono">${escapeHtml(s['address-pool'] || '-')}</td>
          <td><span class="profile-tag">${escapeHtml(s.profile || 'default')}</span></td>
          <td class="font-mono">${escapeHtml(portal)}</td>
          <td>
            <span class="status-badge ${isDisabled ? 'disabled' : 'active'}">
              ${isDisabled ? 'Nonaktif' : 'Aktif'}
            </span>
          </td>
        </tr>
      `;
    })
    .join('');
}

function renderActiveTables(activeUsers) {
  const rowsHtml =
    activeUsers.length === 0
      ? `<tr><td colspan="8" class="table-empty">Tidak ada pengguna yang sedang online saat ini.</td></tr>`
      : activeUsers
          .map((u) => {
            const isTrial = u.user && u.user.startsWith('T-');
            return `
              <tr>
                <td>
                  <span class="code-badge">${escapeHtml(u.user || '-')}</span>
                  ${isTrial ? '<span class="status-badge trial">TRIAL</span>' : ''}
                </td>
                <td>${escapeHtml(u.server || 'all')}</td>
                <td class="font-mono">${escapeHtml(u.address || '-')}</td>
                <td class="font-mono" style="font-size: 12px;">${escapeHtml(u['mac-address'] || '-')}</td>
                <td>${escapeHtml(u.uptime || '0s')}</td>
                <td>
                  <span style="color: #38bdf8;">↓ ${escapeHtml(formatBytes(u['bytes-out']))}</span>
                  /
                  <span style="color: #c084fc;">↑ ${escapeHtml(formatBytes(u['bytes-in']))}</span>
                </td>
                <td style="color: #34d399; font-weight: 700;">${escapeHtml(u['session-time-left'] || '-')}</td>
                <td>
                  <button type="button" class="btn btn-danger btn-sm"
                    data-kick-id="${escapeHtml(u['.id'])}"
                    data-kick-user="${escapeHtml(u.user)}">Kick</button>
                </td>
              </tr>
            `;
          })
          .join('');

  for (const id of ['overview-active-tbody', 'active-tbody']) {
    const tbody = document.getElementById(id);
    tbody.innerHTML = rowsHtml;
    for (const btn of tbody.querySelectorAll('[data-kick-id]')) {
      btn.addEventListener('click', () =>
        handleKickUser(btn.getAttribute('data-kick-id'), btn.getAttribute('data-kick-user'))
      );
    }
  }
}

function populateProfileSelectors(profiles, servers) {
  // Filter dropdown in Vouchers tab
  const filterSel = document.getElementById('voucher-filter-profile');
  const prevFilter = filterSel.value || 'all';
  filterSel.innerHTML =
    `<option value="all">Semua Paket / Profil</option>` +
    profiles.map((p) => `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)}</option>`).join('');
  filterSel.value = profiles.some((p) => p.name === prevFilter) ? prevFilter : 'all';

  // Generate dialog profile dropdown
  const genProf = document.getElementById('gen-profile');
  const prevGenProf = genProf.value;
  genProf.innerHTML = profiles
    .map((p) => {
      const rate = p['rate-limit'] ? ` (${p['rate-limit']})` : '';
      return `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name + rate)}</option>`;
    })
    .join('');
  if (profiles.some((p) => p.name === prevGenProf)) {
    genProf.value = prevGenProf;
  }

  // Generate dialog Hotspot server dropdown
  const genServer = document.getElementById('gen-server');
  genServer.innerHTML =
    `<option value="all">Semua Hotspot (all)</option>` +
    servers.map((s) => `<option value="${escapeHtml(s.name)}">${escapeHtml(s.name)} (${escapeHtml(s.interface || '')})</option>`).join('');

  // Trial User Profile dropdown
  const trialProfSel = document.getElementById('trial-cfg-user-profile');
  if (trialProfSel) {
    const prevTrialProf = trialProfSel.value;
    trialProfSel.innerHTML = profiles
      .map((p) => {
        const rate = p['rate-limit'] ? ` (${p['rate-limit']})` : ' (Unlimited)';
        return `<option value="${escapeHtml(p.name)}">${escapeHtml(p.name + rate)}</option>`;
      })
      .join('');
    if (profiles.some((p) => p.name === prevTrialProf)) {
      trialProfSel.value = prevTrialProf;
    }
  }
}

function getFilteredVouchers() {
  const vouchers = state.snapshot?.vouchers || [];
  const q = document.getElementById('voucher-search').value.toLowerCase().trim();
  const prof = document.getElementById('voucher-filter-profile').value;
  const status = document.getElementById('voucher-filter-status').value;

  return vouchers.filter((v) => {
    const name = v.name || '';
    const isTrial = name.startsWith('T-') || name === 'default-trial';
    const isUsed = Boolean(v.uptime && v.uptime !== '0s');

    if (prof !== 'all' && (v.profile || 'default') !== prof) return false;
    if (status === 'unused' && (isUsed || isTrial)) return false;
    if (status === 'used' && !isUsed) return false;
    if (status === 'trial' && !isTrial) return false;

    if (q) {
      const hay = `${name} ${v.profile || ''} ${v.comment || ''} ${v.server || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderVouchersTable() {
  const tbody = document.getElementById('vouchers-tbody');
  const list = getFilteredVouchers();

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="table-empty">Tidak ada voucher yang sesuai filter. Klik "+ Buat Voucher" untuk membuat baru.</td></tr>`;
    updateSelectionButtons();
    return;
  }

  tbody.innerHTML = list
    .map((v) => {
      const id = v['.id'] || '';
      const name = v.name || '';
      const isTrial = name.startsWith('T-') || name === 'default-trial';
      const checked = state.selectedVoucherIds.has(id) ? 'checked' : '';
      const limitTime = v['limit-uptime'] || '-';
      const limitQuota = v['limit-bytes-total'] ? formatBytes(v['limit-bytes-total']) : '-';
      const usedTime = v.uptime || '0s';
      const pwdDisplay = v.password && v.password !== name ? v.password : '(sama)';

      return `
        <tr>
          <td class="col-check">
            <input type="checkbox" data-voucher-check="${escapeHtml(id)}" ${checked} aria-label="Pilih voucher ${escapeHtml(name)}">
          </td>
          <td>
            <span class="code-badge">${escapeHtml(name)}</span>
            ${isTrial ? '<span class="status-badge trial">TRIAL</span>' : ''}
          </td>
          <td class="font-mono" style="font-size: 12.5px;">${escapeHtml(pwdDisplay)}</td>
          <td><span class="profile-tag">${escapeHtml(v.profile || 'default')}</span></td>
          <td>${escapeHtml(limitTime)}</td>
          <td>${escapeHtml(limitQuota)}</td>
          <td class="font-mono">${escapeHtml(usedTime)}</td>
          <td style="font-size: 12px; color: var(--text-muted);">${escapeHtml(v.comment || '-')}</td>
          <td>
            <div class="row-actions">
              <button type="button" class="btn btn-secondary btn-sm"
                data-copy-code="${escapeHtml(name)}"
                data-copy-pass="${escapeHtml(v.password || '')}"
                title="Salin kode voucher untuk diberikan ke pelanggan">Salin</button>
              <button type="button" class="btn btn-danger btn-sm"
                data-del-voucher-id="${escapeHtml(id)}"
                data-del-voucher-name="${escapeHtml(name)}">Hapus</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  for (const cb of tbody.querySelectorAll('[data-voucher-check]')) {
    cb.addEventListener('change', () => {
      const id = cb.getAttribute('data-voucher-check');
      if (cb.checked) state.selectedVoucherIds.add(id);
      else state.selectedVoucherIds.delete(id);
      updateSelectionButtons();
    });
  }

  for (const btn of tbody.querySelectorAll('[data-copy-code]')) {
    btn.addEventListener('click', async () => {
      const code = btn.getAttribute('data-copy-code');
      const pass = btn.getAttribute('data-copy-pass');
      const text = pass && pass !== code ? `User: ${code} | Pass: ${pass}` : code;
      try {
        await navigator.clipboard.writeText(text);
        showToast(`Disalin ke clipboard: ${text}`);
      } catch {
        showToast(`Kode voucher: ${text}`);
      }
    });
  }

  for (const btn of tbody.querySelectorAll('[data-del-voucher-id]')) {
    btn.addEventListener('click', () =>
      handleDeleteVoucher(btn.getAttribute('data-del-voucher-id'), btn.getAttribute('data-del-voucher-name'))
    );
  }

  updateSelectionButtons();
}

function toggleSelectAllVouchers(e) {
  const checked = e.target.checked;
  const list = getFilteredVouchers();
  for (const v of list) {
    const id = v['.id'];
    if (!id) continue;
    if (checked) state.selectedVoucherIds.add(id);
    else state.selectedVoucherIds.delete(id);
  }
  renderVouchersTable();
}

function updateSelectionButtons() {
  const count = state.selectedVoucherIds.size;
  const btnDel = document.getElementById('btn-delete-selected');
  const btnPrint = document.getElementById('btn-print-selected');
  document.getElementById('selected-delete-count').textContent = count;
  document.getElementById('selected-print-count').textContent = count;
  btnDel.hidden = count === 0;
  btnPrint.hidden = count === 0;
}

function renderProfilesSection(profiles) {
  const cardsEl = document.getElementById('profiles-cards-container');
  const tbody = document.getElementById('profiles-tbody');

  if (profiles.length === 0) {
    cardsEl.innerHTML = '';
    tbody.innerHTML = `<tr><td colspan="6" class="table-empty">Belum ada User Profile.</td></tr>`;
    return;
  }

  cardsEl.innerHTML = profiles
    .map((p) => {
      const isDefault = p.name === 'default';
      return `
        <article class="package-card">
          <div class="package-header">
            <div class="package-name">${escapeHtml(p.name)}</div>
            <div class="package-speed-badge">${escapeHtml(p['rate-limit'] || 'Unlimited')}</div>
          </div>
          <div>
            <div class="package-details-row">
              <span>Shared Users</span>
              <b>${escapeHtml(p['shared-users'] || '1')} Perangkat</b>
            </div>
            <div class="package-details-row">
              <span>Session Timeout</span>
              <b>${escapeHtml(p['session-timeout'] || 'Unlimited')}</b>
            </div>
            <div class="package-details-row">
              <span>Status Refresh</span>
              <b>${escapeHtml(p['status-autorefresh'] || '1m')}</b>
            </div>
          </div>
          <div class="row-actions">
            <button type="button" class="btn btn-primary btn-sm" style="flex: 1;" data-gen-for-prof="${escapeHtml(p.name)}">
              + Buat Voucher
            </button>
            <button type="button" class="btn btn-secondary btn-sm" data-edit-prof-id="${escapeHtml(p['.id'])}">
              Edit
            </button>
            ${
              !isDefault
                ? `<button type="button" class="btn btn-danger btn-sm" data-del-prof-id="${escapeHtml(p['.id'])}" data-del-prof-name="${escapeHtml(p.name)}">Hapus</button>`
                : ''
            }
          </div>
        </article>
      `;
    })
    .join('');

  tbody.innerHTML = profiles
    .map((p) => {
      const isDefault = p.name === 'default';
      return `
        <tr>
          <td><span class="code-badge">${escapeHtml(p.name)}</span></td>
          <td class="font-mono" style="color: #38bdf8; font-weight: 700;">${escapeHtml(p['rate-limit'] || 'Unlimited')}</td>
          <td>${escapeHtml(p['shared-users'] || '1')} Perangkat</td>
          <td>${escapeHtml(p['session-timeout'] || '-')}</td>
          <td>${escapeHtml(p['status-autorefresh'] || '1m')}</td>
          <td>
            <div class="row-actions">
              <button type="button" class="btn btn-primary btn-sm" data-gen-for-prof="${escapeHtml(p.name)}">Buat Voucher</button>
              <button type="button" class="btn btn-secondary btn-sm" data-edit-prof-id="${escapeHtml(p['.id'])}">Edit</button>
              ${
                !isDefault
                  ? `<button type="button" class="btn btn-danger btn-sm" data-del-prof-id="${escapeHtml(p['.id'])}" data-del-prof-name="${escapeHtml(p.name)}">Hapus</button>`
                  : ''
              }
            </div>
          </td>
        </tr>
      `;
    })
    .join('');

  for (const btn of document.querySelectorAll('[data-gen-for-prof]')) {
    btn.addEventListener('click', () => openGenerateDialog(btn.getAttribute('data-gen-for-prof')));
  }
  for (const btn of document.querySelectorAll('[data-edit-prof-id]')) {
    btn.addEventListener('click', () => openEditProfileDialog(btn.getAttribute('data-edit-prof-id')));
  }
  for (const btn of document.querySelectorAll('[data-del-prof-id]')) {
    btn.addEventListener('click', () =>
      handleDeleteProfile(btn.getAttribute('data-del-prof-id'), btn.getAttribute('data-del-prof-name'))
    );
  }
}

function wireRatePresetSync(presetSelectId, inputId) {
  const sel = document.getElementById(presetSelectId);
  const input = document.getElementById(inputId);
  if (!sel || !input) return;

  sel.addEventListener('change', () => {
    const val = sel.value;
    if (val === 'custom') {
      input.focus();
    } else {
      input.value = val;
    }
  });

  input.addEventListener('input', () => {
    syncRatePresetFromValue(presetSelectId, input.value);
  });
}

function syncRatePresetFromValue(presetSelectId, value) {
  const sel = document.getElementById(presetSelectId);
  if (!sel) return;
  const trimmed = String(value ?? '').trim();
  const hasMatch = Array.from(sel.options).some((o) => o.value !== 'custom' && o.value === trimmed);
  sel.value = hasMatch ? trimmed : 'custom';
}

function renderTrialConfig(cfg) {
  if (!cfg) return;
  const badge = document.getElementById('trial-status-badge');
  badge.className = `trial-pill ${cfg.enabled ? '' : 'off'}`;
  badge.textContent = cfg.enabled
    ? `Aktif (${cfg.uptimeLimit} • 1x/${cfg.uptimeReset})`
    : 'Nonaktif';

  document.getElementById('trial-profile-label').textContent = cfg.profileName || 'default';
  document.getElementById('trial-user-prof-label').textContent = cfg.userProfileName || 'default';
  document.getElementById('trial-cfg-enabled').checked = Boolean(cfg.enabled);
  setSelectOrAppend('trial-cfg-user-profile', cfg.userProfileName || 'default');
  setSelectOrAppend('trial-cfg-uptime', cfg.uptimeLimit);
  setSelectOrAppend('trial-cfg-reset', cfg.uptimeReset);

  const rate = cfg.rateLimit || '';
  document.getElementById('trial-cfg-rate-val').value = rate;
  syncRatePresetFromValue('trial-cfg-rate-preset', rate);

  document.getElementById('trial-users-count-badge').textContent = `${cfg.trialUsersCount || 0} user trial (T-*) tercatat`;
  updateTrialQrMeta(cfg);
}

let trialQrTimer = null;

function populateDetectedSsids(ssids) {
  const dl = document.getElementById('detected-ssids-list');
  if (!dl) return;
  dl.innerHTML = ssids.map((s) => `<option value="${escapeHtml(s)}"></option>`).join('');
}

function formatTrialDurationLabel(raw) {
  const s = String(raw || '5m').trim();
  if (s.endsWith('m')) return `${s.slice(0, -1)} Menit`;
  if (s.endsWith('h')) return `${s.slice(0, -1)} Jam`;
  if (s.endsWith('d')) return `${s.slice(0, -1)} Hari`;
  return s;
}

function updateTrialQrMeta(cfg) {
  const metaEl = document.getElementById('qr-preview-meta');
  if (!metaEl || !cfg) return;
  const dur = formatTrialDurationLabel(cfg.uptimeLimit || '5m');
  const rst = formatTrialDurationLabel(cfg.uptimeReset || '1d');
  metaEl.textContent = cfg.enabled
    ? `Gratis ${dur} • Reset Tiap ${rst}`
    : 'Free Trial Sedang Nonaktif';
}

function scheduleTrialQrPreview() {
  if (trialQrTimer) clearTimeout(trialQrTimer);
  trialQrTimer = setTimeout(updateTrialQrPreview, 120);
}

async function updateTrialQrPreview() {
  const mode = document.getElementById('qr-trial-mode')?.value || 'url';
  const title = document.getElementById('qr-trial-title')?.value.trim() || 'FREE WIFI ZONE';
  const ssid = document.getElementById('qr-trial-ssid')?.value.trim() || '';
  const security = document.getElementById('qr-trial-security')?.value || 'nopass';
  const password = document.getElementById('qr-trial-wifi-pass')?.value || '';
  const portalUrl = document.getElementById('qr-trial-portal-url')?.value.trim() || '';

  const wifiFields = document.getElementById('qr-wifi-fields');
  const urlFields = document.getElementById('qr-url-fields');
  const passWrap = document.getElementById('qr-trial-wifi-pass-wrap');
  if (wifiFields) wifiFields.hidden = mode !== 'wifi';
  if (urlFields) urlFields.hidden = mode !== 'url';
  if (passWrap) passWrap.hidden = security !== 'WPA';

  document.getElementById('qr-preview-title').textContent = title;
  if (state.snapshot?.trialConfig) {
    updateTrialQrMeta(state.snapshot.trialConfig);
  }

  const targetEl = document.getElementById('qr-preview-target');
  const stepsEl = document.getElementById('qr-preview-steps');
  const svgBox = document.getElementById('qr-preview-svg');
  const hintEl = document.getElementById('qr-payload-hint');

  if (mode === 'wifi') {
    targetEl.textContent = ssid
      ? (security === 'WPA' && password ? `WiFi: ${ssid} (WPA)` : `WiFi: ${ssid} (Terbuka)`)
      : 'WiFi: (isi nama SSID)';
    stepsEl.textContent = '1. Scan QR pakai kamera HP → 2. Tap Gabung Wi-Fi → 3. Pilih Klaim Free Trial atau masukkan Kode Voucher.';
  } else {
    const cleanUrl = portalUrl.replace(/\/$/, '');
    const displayUrl = cleanUrl
      ? (cleanUrl.toLowerCase().endsWith('.html') ? cleanUrl : `${cleanUrl}/trial.html`)
      : '';
    targetEl.textContent = displayUrl ? `URL: ${displayUrl}` : 'URL: (isi alamat portal)';
    stepsEl.textContent = '1. Sambungkan HP ke WiFi Hotspot → 2. Scan QR ini → 3. Free Trial langsung aktif otomatis!';
  }

  try {
    const res = await invoke('generate_trial_qr', {
      req: { mode, ssid, password, security, hidden: false, portalUrl },
    });
    state.lastTrialQrSvg = res.svg || '';
    svgBox.innerHTML = state.lastTrialQrSvg;
    if (hintEl) hintEl.textContent = `Payload QR: ${res.payload}`;
  } catch (err) {
    state.lastTrialQrSvg = '';
    svgBox.innerHTML = `<span class="tqr-placeholder">${escapeHtml(err)}</span>`;
    if (hintEl) hintEl.textContent = '';
  }
}

function printTrialQrPoster() {
  if (!state.lastTrialQrSvg) {
    showToast('QR Code belum siap dicetak. Lengkapi SSID atau URL portal dulu.', 'error');
    return;
  }
  const cleanup = () => document.body.classList.remove('printing-trial-qr');
  window.addEventListener('afterprint', cleanup, { once: true });
  document.body.classList.add('printing-trial-qr');
  window.print();
  setTimeout(cleanup, 1500);
}

function downloadTrialQrSvg() {
  if (!state.lastTrialQrSvg) {
    showToast('QR Code belum tersedia untuk disimpan.', 'error');
    return;
  }
  const blob = new Blob([state.lastTrialQrSvg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'wifi-free-trial-qr.svg';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showToast('QR Code tersimpan sebagai wifi-free-trial-qr.svg');
}

function setSelectOrAppend(selectId, value) {
  if (value === undefined || value === null) return;
  const sel = document.getElementById(selectId);
  if (!sel) return;
  if (!Array.from(sel.options).some((o) => o.value === value)) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = value === '' ? 'Tanpa Batas' : value;
    sel.appendChild(opt);
  }
  sel.value = value;
}

// ==========================================================================
// ADMIN ACTIONS (RUST COMMANDS)
// ==========================================================================
function openGenerateDialog(profileName = null) {
  const dialog = document.getElementById('dialog-generate');
  if (profileName) {
    document.getElementById('gen-profile').value = profileName;
  }
  dialog.showModal();
}

async function handleGenerateVouchers(e) {
  e.preventDefault();
  const btn = document.getElementById('btn-submit-generate');
  btn.disabled = true;
  btn.textContent = 'Menyimpan ke MikroTik...';

  const req = {
    count: Number(document.getElementById('gen-count').value || 1),
    profile: document.getElementById('gen-profile').value || 'default',
    server: document.getElementById('gen-server').value || 'all',
    timeLimit: document.getElementById('gen-timelimit').value,
    dataLimit: document.getElementById('gen-datalimit').value,
    prefix: document.getElementById('gen-prefix').value.trim(),
    codeLength: Number(document.getElementById('gen-length').value || 6),
    charType: document.getElementById('gen-chartype').value,
    samePassword: document.getElementById('gen-samepass').checked,
    comment: document.getElementById('gen-comment').value.trim(),
  };

  try {
    const res = await invoke('generate_vouchers', { req });
    state.lastBatch = res.vouchers || [];
    document.getElementById('dialog-generate').close();
    showToast(`Berhasil membuat ${res.count} voucher baru di MikroTik!`);

    await refreshFullSnapshot(false);
    document.getElementById('print-source').value = 'last-batch';
    switchWorkspaceTab('tab-btn-print');
  } catch (err) {
    showToast(`Gagal membuat voucher: ${err}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Generate ke MikroTik';
  }
}

async function handleDeleteVoucher(id, name) {
  const ok = await confirmAction('Hapus Voucher', `Hapus voucher "${name}" dari router MikroTik?`, 'Hapus');
  if (!ok) return;

  try {
    await invoke('delete_voucher', { id });
    state.selectedVoucherIds.delete(id);
    showToast(`Voucher ${name} berhasil dihapus`);
    await refreshFullSnapshot(false);
  } catch (err) {
    showToast(`Gagal menghapus voucher: ${err}`, 'error');
  }
}

async function handleBulkDeleteVouchers() {
  const ids = Array.from(state.selectedVoucherIds);
  if (ids.length === 0) return;

  const ok = await confirmAction(
    'Hapus Voucher Terpilih',
    `Hapus ${ids.length} voucher yang dipilih dari MikroTik? Tindakan ini tidak bisa dibatalkan.`,
    `Hapus ${ids.length} Voucher`
  );
  if (!ok) return;

  try {
    const deleted = await invoke('delete_vouchers_bulk', { ids });
    state.selectedVoucherIds.clear();
    document.getElementById('voucher-select-all').checked = false;
    showToast(`${deleted} voucher berhasil dihapus`);
    await refreshFullSnapshot(false);
  } catch (err) {
    showToast(`Gagal hapus massal: ${err}`, 'error');
  }
}

async function handleKickUser(id, username) {
  const ok = await confirmAction('Putuskan Sesi', `Putuskan koneksi internet pengguna "${username}" sekarang?`, 'Kick');
  if (!ok) return;

  try {
    await invoke('kick_active_user', { id });
    showToast(`Pengguna ${username} berhasil diputus`);
    await pollTelemetry(false);
  } catch (err) {
    showToast(`Gagal kick user: ${err}`, 'error');
  }
}

function openCreateProfileDialog() {
  state.editingProfile = null;
  document.getElementById('create-profile-form').reset();
  document.getElementById('dialog-prof-title').textContent = 'Buat Paket / User Profile Baru';
  document.getElementById('btn-submit-profile').textContent = 'Simpan ke RouterOS';

  const nameInput = document.getElementById('prof-name');
  nameInput.readOnly = false;
  document.getElementById('prof-name-hint').hidden = true;

  document.getElementById('prof-rate-val').value = '5M/5M';
  syncRatePresetFromValue('prof-rate-preset', '5M/5M');
  setSelectOrAppend('prof-shared', '1');
  setSelectOrAppend('prof-timeout', '');
  document.getElementById('prof-autorefresh').value = '1m';

  document.getElementById('dialog-profile').showModal();
}

function openEditProfileDialog(profileId) {
  const prof = (state.snapshot?.userProfiles || []).find((p) => p['.id'] === profileId);
  if (!prof) {
    showToast('Data profil tidak ditemukan', 'error');
    return;
  }

  state.editingProfile = {
    id: prof['.id'],
    originalName: prof.name || '',
  };

  document.getElementById('dialog-prof-title').textContent = `Edit Paket / User Profile`;
  document.getElementById('btn-submit-profile').textContent = 'Simpan Perubahan';

  const isDefault = prof.name === 'default';
  const nameInput = document.getElementById('prof-name');
  nameInput.value = prof.name || '';
  nameInput.readOnly = isDefault;
  document.getElementById('prof-name-hint').hidden = !isDefault;

  const rate = prof['rate-limit'] || '';
  document.getElementById('prof-rate-val').value = rate;
  syncRatePresetFromValue('prof-rate-preset', rate);

  setSelectOrAppend('prof-shared', prof['shared-users'] || '1');
  const rawTimeout = (prof['session-timeout'] || '').trim();
  const normalizedTimeout = rawTimeout === 'none' || rawTimeout === '0s' ? '' : rawTimeout;
  setSelectOrAppend('prof-timeout', normalizedTimeout);
  document.getElementById('prof-autorefresh').value = prof['status-autorefresh'] || '1m';

  document.getElementById('dialog-profile').showModal();
}

async function handleSaveProfile(e) {
  e.preventDefault();
  const btn = document.getElementById('btn-submit-profile');
  const isEdit = Boolean(state.editingProfile);
  btn.disabled = true;
  btn.textContent = isEdit ? 'Menyimpan perubahan...' : 'Menyimpan...';

  const common = {
    name: document.getElementById('prof-name').value.trim(),
    rateLimit: document.getElementById('prof-rate-val').value.trim(),
    sharedUsers: document.getElementById('prof-shared').value,
    sessionTimeout: document.getElementById('prof-timeout').value,
    statusAutorefresh: document.getElementById('prof-autorefresh').value.trim() || '1m',
  };

  try {
    if (isEdit) {
      await invoke('update_profile', {
        req: {
          id: state.editingProfile.id,
          originalName: state.editingProfile.originalName,
          ...common,
        },
      });
      showToast(`Paket "${common.name}" berhasil diperbarui di RouterOS`);
    } else {
      await invoke('create_profile', { req: common });
      showToast(`Paket "${common.name}" berhasil ditambahkan ke RouterOS`);
    }
    state.editingProfile = null;
    document.getElementById('dialog-profile').close();
    await refreshFullSnapshot(false);
  } catch (err) {
    showToast(`Gagal menyimpan paket: ${err}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = isEdit ? 'Simpan Perubahan' : 'Simpan ke RouterOS';
  }
}

async function handleDeleteProfile(id, name) {
  const ok = await confirmAction('Hapus Paket / Profile', `Hapus user profile "${name}" dari RouterOS?`, 'Hapus');
  if (!ok) return;

  try {
    await invoke('delete_profile', { id, name });
    showToast(`Paket "${name}" berhasil dihapus`);
    await refreshFullSnapshot(false);
  } catch (err) {
    showToast(`Gagal menghapus paket: ${err}`, 'error');
  }
}

async function handleSaveTrialConfig(e) {
  e.preventDefault();
  const btn = document.getElementById('btn-save-trial');
  btn.disabled = true;
  btn.textContent = 'Menyimpan...';

  const currentTrial = state.snapshot?.trialConfig;
  const userProfileName =
    document.getElementById('trial-cfg-user-profile').value || currentTrial?.userProfileName || '';
  const req = {
    enabled: document.getElementById('trial-cfg-enabled').checked,
    uptimeLimit: document.getElementById('trial-cfg-uptime').value,
    uptimeReset: document.getElementById('trial-cfg-reset').value,
    rateLimit: document.getElementById('trial-cfg-rate-val').value.trim(),
    profileName: currentTrial?.profileName || '',
    userProfileName,
  };

  try {
    const updated = await invoke('update_trial_config', { req });
    if (state.snapshot) state.snapshot.trialConfig = updated;
    renderTrialConfig(updated);
    showToast('Pengaturan Free Trial berhasil disimpan ke MikroTik');
    await refreshFullSnapshot(false);
  } catch (err) {
    showToast(`Gagal menyimpan pengaturan trial: ${err}`, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Simpan ke MikroTik';
  }
}

async function handleResetTrial() {
  const ok = await confirmAction(
    'Reset Riwayat Free Trial',
    'Hapus semua catatan user trial (T-*) di MikroTik agar perangkat bisa mencoba ulang?',
    'Reset Trial'
  );
  if (!ok) return;

  try {
    const deleted = await invoke('reset_trial_users');
    showToast(`Berhasil mereset ${deleted} riwayat user trial`);
    await refreshFullSnapshot(false);
  } catch (err) {
    showToast(`Gagal reset trial: ${err}`, 'error');
  }
}

// ==========================================================================
// PRINT VOUCHER RENDERER
// ==========================================================================
function renderPrintCards() {
  const container = document.getElementById('print-cards-container');
  const source = document.getElementById('print-source').value;
  const layout = document.getElementById('print-layout').value;
  const brand = document.getElementById('print-brand-name').value.trim() || 'HOTSPOT WIFI';
  const loginUrl = document.getElementById('print-login-url').value.trim() || 'http://10.10.10.1';

  container.className = `print-grid ${layout === 'thermal' ? 'thermal-mode' : ''}`;

  const allVouchers = (state.snapshot?.vouchers || []).filter(
    (v) => v.name && !v.name.startsWith('T-') && v.name !== 'default-trial'
  );

  let items = [];
  if (source === 'last-batch') {
    items = state.lastBatch.map((v) => ({
      name: v.name,
      password: v.password,
      profile: v.profile,
      limitUptime: v.limitUptime,
      limitBytes: v.limitBytesTotal,
    }));
  } else if (source === 'selected') {
    items = allVouchers
      .filter((v) => state.selectedVoucherIds.has(v['.id']))
      .map(normalizeVoucherForPrint);
  } else if (source === 'all-unused') {
    items = allVouchers
      .filter((v) => !v.uptime || v.uptime === '0s')
      .map(normalizeVoucherForPrint);
  } else {
    items = allVouchers.map(normalizeVoucherForPrint);
  }

  if (items.length === 0) {
    container.innerHTML = `<p class="table-empty" style="grid-column: 1 / -1;">Tidak ada voucher pada sumber yang dipilih. Buat voucher baru atau pilih sumber lain.</p>`;
    return;
  }

  container.innerHTML = items
    .map((v) => {
      const durasi = v.limitUptime || 'Unlimited';
      const kuota = v.limitBytes ? formatBytes(v.limitBytes) : 'Unlimited';
      const hasSeparatePass = v.password && v.password !== v.name;
      return `
        <article class="voucher-card-print">
          <div class="vc-head">
            <span class="vc-title">${escapeHtml(brand)}</span>
            <span class="vc-prof">${escapeHtml(v.profile || 'VOUCHER')}</span>
          </div>
          <div class="vc-code-box">
            <div class="vc-code-label">Kode Voucher</div>
            <div class="vc-code">${escapeHtml(v.name)}</div>
            ${hasSeparatePass ? `<div class="vc-pass">Password: <strong>${escapeHtml(v.password)}</strong></div>` : ''}
          </div>
          <div class="vc-info-row">
            <span>Durasi: <strong>${escapeHtml(durasi)}</strong></span>
            <span>Kuota: <strong>${escapeHtml(kuota)}</strong></span>
          </div>
          <div class="vc-footer">
            Login WiFi: <strong>${escapeHtml(loginUrl)}</strong>
          </div>
        </article>
      `;
    })
    .join('');
}

function normalizeVoucherForPrint(v) {
  return {
    name: v.name,
    password: v.password || v.name,
    profile: v.profile || 'default',
    limitUptime: v['limit-uptime'] || '',
    limitBytes: v['limit-bytes-total'] || '',
  };
}

document.addEventListener('DOMContentLoaded', initApp);
