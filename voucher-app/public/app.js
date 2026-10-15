let allVouchers = [];
let allActiveUsers = [];

// Init on DOM ready
document.addEventListener('DOMContentLoaded', () => {
  loadConfig();
  fetchStatus();
  fetchProfiles();
  fetchVouchers();
  fetchActiveUsers();

  // Poll status every 6 seconds
  setInterval(() => {
    fetchStatus();
    fetchActiveUsers();
  }, 6000);
});

// Load config from server/local
async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    const data = await res.json();
    if (data.ok && data.config) {
      if (document.getElementById('cfg-host')) document.getElementById('cfg-host').value = data.config.host || '';
      if (document.getElementById('cfg-user')) document.getElementById('cfg-user').value = data.config.user || 'admin';
      if (document.getElementById('cfg-port')) document.getElementById('cfg-port').value = data.config.port || 80;

      if (!data.config.isConfigured) {
        switchTab('tab-settings');
        showToast('Silakan masukkan Alamat IP & Password MikroTik Anda', 'error');
      }
    }
  } catch (e) {
    console.error('Failed to load config:', e);
  }
}

// Toast notification helper
function showToast(message, type = 'success') {
  const container = document.getElementById('toasts');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.innerHTML = `
    <span>${type === 'success' ? '✅' : '⚠️'}</span>
    <span>${message}</span>
  `;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateX(100%)';
    setTimeout(() => toast.remove(), 300);
  }, 3500);
}

// Tab Switching
function switchTab(tabId) {
  document.querySelectorAll('.tab-pane').forEach(el => el.style.display = 'none');
  document.querySelectorAll('.nav-tab-btn').forEach(el => el.classList.remove('active'));

  const targetPane = document.getElementById(tabId);
  if (targetPane) targetPane.style.display = 'block';

  const buttons = document.querySelectorAll('.nav-tab-btn');
  buttons.forEach(btn => {
    if (btn.getAttribute('onclick') && btn.getAttribute('onclick').includes(tabId)) {
      btn.classList.add('active');
    }
  });

  if (tabId === 'tab-print') {
    renderPrintCards(allVouchers);
  }
  if (tabId === 'tab-profiles') {
    fetchProfiles();
  }
  if (tabId === 'tab-vouchers') {
    fetchVouchers();
  }
  if (tabId === 'tab-active') {
    fetchActiveUsers();
  }
}

// Helper: Format bytes to KB / MB / GB
function formatBytes(bytes) {
  if (!bytes || bytes === '0') return '0 B';
  const num = parseInt(bytes, 10);
  if (isNaN(num)) return bytes;
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(num) / Math.log(k));
  return parseFloat((num / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

// 1. Fetch System Status
async function fetchStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    const badge = document.getElementById('router-status-badge');
    const badgeText = document.getElementById('router-status-text');

    if (data.ok) {
      badge.classList.remove('offline');
      badgeText.innerText = `${data.identity || 'MikroTik'} • Online (${data.config.host})`;
      document.getElementById('sub-identity').innerText = `Target: ${data.config.host} • CHR RouterOS ${data.resource.version || ''}`;

      document.getElementById('stat-cpu-load').innerText = `${data.resource['cpu-load'] || 0}%`;
      const freeMem = formatBytes(data.resource['free-memory']);
      const totalMem = formatBytes(data.resource['total-memory']);
      document.getElementById('stat-ram-free').innerText = `RAM Bebas: ${freeMem} / ${totalMem}`;

      document.getElementById('stat-uptime').innerText = data.resource.uptime || '-';
      document.getElementById('stat-ros-ver').innerText = `RouterOS ${data.resource.version || 'v7'}`;
    } else {
      badge.classList.add('offline');
      badgeText.innerText = `Terputus (${data.error || 'Offline'})`;
    }
  } catch (e) {
    const badge = document.getElementById('router-status-badge');
    badge.classList.add('offline');
    document.getElementById('router-status-text').innerText = 'Gagal Konek ke Server';
  }
}

let allProfiles = [];

// 2. Fetch User Profiles / Packages
async function fetchProfiles() {
  try {
    const res = await fetch('/api/profiles');
    const data = await res.json();
    if (data.ok && Array.isArray(data.profiles)) {
      allProfiles = data.profiles;
      const select = document.getElementById('gen-profile');
      select.innerHTML = '';
      allProfiles.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.name;
        opt.innerText = `${p.name} ${p['rate-limit'] ? '(' + p['rate-limit'] + ')' : ''}`;
        if (p.name === 'trial-5min') opt.selected = true;
        select.appendChild(opt);
      });

      const countEl = document.getElementById('tab-profiles-count');
      if (countEl) countEl.innerText = allProfiles.length;

      const statProf = document.getElementById('stat-total-profiles');
      if (statProf) statProf.innerText = `${allProfiles.length} Paket`;

      renderProfileCards(allProfiles);
      renderProfilesTable(allProfiles);
    }
  } catch (e) {
    console.error('Error fetching profiles:', e);
  }
}

// 3. Fetch Vouchers
async function fetchVouchers() {
  try {
    const res = await fetch('/api/vouchers');
    const data = await res.json();
    const tbody = document.getElementById('vouchers-tbody');

    if (data.ok && Array.isArray(data.vouchers)) {
      allVouchers = data.vouchers;
      document.getElementById('stat-total-vouchers').innerText = allVouchers.length;
      renderVouchersTable(allVouchers);
    } else {
      tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--rose); padding: 30px;">Error: ${data.error || 'Gagal memuat voucher'}</td></tr>`;
    }
  } catch (e) {
    console.error('Error fetching vouchers:', e);
  }
}

function renderVouchersTable(list) {
  const tbody = document.getElementById('vouchers-tbody');
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" style="text-align: center; color: var(--text-muted); padding: 30px;">Belum ada voucher yang dibuat. Klik tombol "+ Buat Voucher" di atas.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(v => {
    const isTrial = v.name && v.name.startsWith('T-');
    const limitUptime = v['limit-uptime'] || '-';
    const limitBytes = v['limit-bytes-total'] ? formatBytes(v['limit-bytes-total']) : '-';
    const uptimeUsed = v.uptime || '0s';

    return `
      <tr>
        <td>
          <span class="code-badge">${v.name}</span>
          ${isTrial ? '<span style="font-size: 10px; background: #f59e0b; color: #000; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: 700;">TRIAL</span>' : ''}
        </td>
        <td><span style="font-family: var(--font-mono); font-size: 13px;">${v.password || '<i>(sama)</i>'}</span></td>
        <td><span class="profile-tag">${v.profile || 'default'}</span></td>
        <td>${limitUptime}</td>
        <td>${limitBytes}</td>
        <td>${uptimeUsed}</td>
        <td style="color: var(--text-muted); font-size: 12px;">${v.comment || '-'}</td>
        <td>
          <button class="btn btn-danger btn-sm" onclick="deleteVoucher('${v['.id']}', '${v.name}')" title="Hapus voucher ini">
            Hapus
          </button>
        </td>
      </tr>
    `;
  }).join('');
}

function filterVouchers() {
  const q = document.getElementById('voucher-search-input').value.toLowerCase().trim();
  if (!q) {
    renderVouchersTable(allVouchers);
    return;
  }
  const filtered = allVouchers.filter(v => 
    (v.name && v.name.toLowerCase().includes(q)) ||
    (v.profile && v.profile.toLowerCase().includes(q)) ||
    (v.comment && v.comment.toLowerCase().includes(q))
  );
  renderVouchersTable(filtered);
}

// 4. Fetch Active Hotspot Users
async function fetchActiveUsers() {
  try {
    const res = await fetch('/api/active');
    const data = await res.json();
    const dashTbody = document.getElementById('dashboard-active-tbody');
    const activeTbody = document.getElementById('active-tbody');

    if (data.ok && Array.isArray(data.activeUsers)) {
      allActiveUsers = data.activeUsers;
      document.getElementById('stat-online-users').innerText = allActiveUsers.length;
      document.getElementById('tab-active-count').innerText = allActiveUsers.length;

      const rowsHtml = allActiveUsers.length === 0 
        ? `<tr><td colspan="7" style="text-align: center; color: var(--text-muted); padding: 30px;">Tidak ada pengguna yang sedang online saat ini.</td></tr>`
        : allActiveUsers.map(u => {
            const down = formatBytes(u['bytes-out']);
            const up = formatBytes(u['bytes-in']);
            const timeLeft = u['session-time-left'] || '-';
            const isTrial = u.user && u.user.startsWith('T-');

            return `
              <tr>
                <td>
                  <span class="code-badge">${u.user}</span>
                  ${isTrial ? '<span style="font-size: 10px; background: #06b6d4; color: #000; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: 700;">TRIAL ACTIVE</span>' : ''}
                </td>
                <td><span style="font-family: var(--font-mono); font-size: 13px;">${u.address || '-'}</span></td>
                <td><span style="font-family: var(--font-mono); font-size: 12px; color: var(--text-muted);">${u['mac-address'] || '-'}</span></td>
                <td>${u.uptime || '0s'}</td>
                <td><span style="color: #38bdf8;">${down}</span> / <span style="color: #a78bfa;">${up}</span></td>
                <td style="color: #34d399; font-weight: 700;">${timeLeft}</td>
                <td>
                  <button class="btn btn-danger btn-sm" onclick="kickUser('${u['.id']}', '${u.user}')" title="Putuskan koneksi pengguna ini">
                    Kick
                  </button>
                </td>
              </tr>
            `;
          }).join('');

      dashTbody.innerHTML = rowsHtml;
      activeTbody.innerHTML = rowsHtml;
    }
  } catch (e) {
    console.error('Error fetching active users:', e);
  }
}

// 5. Kick / Disconnect Active User
async function kickUser(id, username) {
  if (!confirm(`Yakin ingin memutuskan koneksi pengguna "${username}"?`)) return;
  try {
    const res = await fetch('/api/active/kick', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    });
    const data = await res.json();
    if (data.ok) {
      showToast(`Pengguna ${username} berhasil diputus.`);
      fetchActiveUsers();
      fetchVouchers();
    } else {
      showToast(`Gagal memutuskan: ${data.error}`, 'error');
    }
  } catch (e) {
    showToast('Terjadi kesalahan jaringan', 'error');
  }
}

// 6. Delete Voucher
async function deleteVoucher(id, username) {
  if (!confirm(`Hapus voucher "${username}" dari router?`)) return;
  try {
    const res = await fetch('/api/vouchers/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id })
    });
    const data = await res.json();
    if (data.ok) {
      showToast(`Voucher ${username} berhasil dihapus.`);
      fetchVouchers();
    } else {
      showToast(`Gagal menghapus: ${data.error}`, 'error');
    }
  } catch (e) {
    showToast('Terjadi kesalahan jaringan', 'error');
  }
}

// 7. Reset Free Trial Users
async function resetTrialUsers() {
  if (!confirm('Reset semua riwayat Free Trial? Pengguna yang sudah memakai jatah 5 menit akan bisa mencoba kembali.')) return;
  try {
    const res = await fetch('/api/trial/reset', { method: 'POST' });
    const data = await res.json();
    if (data.ok) {
      showToast(data.message || 'Riwayat trial berhasil di-reset!');
      fetchVouchers();
      fetchActiveUsers();
    } else {
      showToast(`Gagal reset: ${data.error}`, 'error');
    }
  } catch (e) {
    showToast('Terjadi kesalahan jaringan', 'error');
  }
}

// 8. Generate Vouchers Modal
function openGenerateModal() {
  document.getElementById('modal-generate').classList.add('active');
}

function closeGenerateModal() {
  document.getElementById('modal-generate').classList.remove('active');
}

async function submitGenerateVouchers(e) {
  e.preventDefault();
  const btn = document.getElementById('btn-submit-generate');
  btn.disabled = true;
  btn.innerText = 'Menyimpan ke Router...';

  const payload = {
    count: document.getElementById('gen-count').value,
    profile: document.getElementById('gen-profile').value,
    timeLimit: document.getElementById('gen-timelimit').value,
    dataLimit: document.getElementById('gen-datalimit').value,
    prefix: document.getElementById('gen-prefix').value,
    codeLength: document.getElementById('gen-length').value,
    charType: document.getElementById('gen-chartype').value,
    samePassword: document.getElementById('gen-samepass').checked
  };

  try {
    const res = await fetch('/api/vouchers/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();

    if (data.ok) {
      showToast(data.message || 'Voucher berhasil dibuat!');
      closeGenerateModal();
      await fetchVouchers();
      switchTab('tab-print');
      renderPrintCards(data.vouchers);
    } else {
      showToast(`Gagal: ${data.error || 'Tidak dapat membuat voucher'}`, 'error');
    }
  } catch (err) {
    showToast('Terjadi kesalahan jaringan', 'error');
  } finally {
    btn.disabled = false;
    btn.innerText = 'Generate & Simpan ke Router';
  }
}

// 9. Printable Cards Render
function renderPrintCards(list) {
  const container = document.getElementById('print-cards-container');
  // Exclude internal default trial if present
  const printable = list.filter(v => v.name !== 'default-trial');

  if (printable.length === 0) {
    container.innerHTML = `<p style="color: var(--text-muted); padding: 30px; grid-column: 1/-1; text-align: center;">Tidak ada voucher yang dapat dicetak. Buat voucher terlebih dahulu.</p>`;
    return;
  }

  container.innerHTML = printable.map(v => {
    const time = v['limit-uptime'] || v.timeLimit || 'Unlimited';
    const quota = v['limit-bytes-total'] ? formatBytes(v['limit-bytes-total']) : (v.dataLimit ? formatBytes(v.dataLimit) : 'Unlimited');
    const pwd = v.password || v.name;

    return `
      <div class="voucher-card-print">
        <div class="vc-head">
          <span class="vc-title">⚡ FAST WIFI HOTSPOT</span>
          <span style="font-size: 11px; font-weight: 700; background: #e0f2fe; color: #0284c7; padding: 2px 6px; border-radius: 4px;">${v.profile || 'VOUCHER'}</span>
        </div>
        <div class="vc-code-box">
          <div style="font-size: 10px; color: #64748b; text-transform: uppercase; font-weight: 700; margin-bottom: 2px;">Kode Voucher / Login</div>
          <div class="vc-code">${v.name || v.username}</div>
          ${v.password && v.password !== v.name ? `<div style="font-size: 11px; color: #475569; margin-top: 2px;">Pass: <b>${v.password}</b></div>` : ''}
        </div>
        <div class="vc-info-row">
          <span>Durasi: <b>${time}</b></span>
          <span>Kuota: <b>${quota}</b></span>
        </div>
        <div style="margin-top: 6px; font-size: 10px; color: #94a3b8; text-align: center; border-top: 1px dotted #e2e8f0; padding-top: 4px;">
          Buka browser: <b>http://10.10.10.1</b>
        </div>
      </div>
    `;
  }).join('');
}

// 10. Save Settings
async function saveSettings(e) {
  e.preventDefault();
  const host = document.getElementById('cfg-host').value;
  const user = document.getElementById('cfg-user').value;
  const pass = document.getElementById('cfg-pass').value;
  const port = document.getElementById('cfg-port').value;

  try {
    const res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host, user, pass, port })
    });
    const data = await res.json();
    if (data.ok) {
      showToast('Koneksi router berhasil disimpan & terhubung!');
      fetchStatus();
      fetchVouchers();
      fetchActiveUsers();
      fetchProfiles();
      setTimeout(() => switchTab('tab-dashboard'), 800);
    } else {
      showToast(`Gagal konek: ${data.error || 'Periksa IP/Password'}`, 'error');
    }
  } catch (err) {
    showToast('Terjadi kesalahan jaringan', 'error');
  }
}

// 11. Profile Packages Functions
function renderProfileCards(list) {
  const container = document.getElementById('profiles-cards-container');
  if (!container) return;

  if (list.length === 0) {
    container.innerHTML = `<p style="color: var(--text-muted); padding: 20px;">Belum ada profil paket.</p>`;
    return;
  }

  container.innerHTML = list.map(p => {
    const isDefault = p.name === 'default';
    const isTrial = p.name === 'trial-5min';
    const speed = p['rate-limit'] || 'Tanpa Limit';
    const shared = p['shared-users'] || '1';
    const timeout = p['session-timeout'] || '-';

    return `
      <div class="package-card">
        <div class="package-header">
          <div class="package-name">${p.name}</div>
          <div class="package-speed-badge">⚡ ${speed}</div>
        </div>

        <div style="font-size: 13px; color: var(--text-slate);">
          ${isTrial ? 'Profil khusus Free Trial harian (5 Menit).' : (isDefault ? 'Profil default RouterOS.' : 'Paket internet siap cetak / generate.')}
        </div>

        <div>
          <div class="package-details-row">
            <span>Perangkat Bersamaan:</span>
            <b>📱 ${shared} Device</b>
          </div>
          <div class="package-details-row">
            <span>Batas Sesi:</span>
            <b>⏱️ ${timeout}</b>
          </div>
          <div class="package-details-row">
            <span>Refresh Status:</span>
            <b>${p['status-autorefresh'] || '1m'}</b>
          </div>
        </div>

        <div class="package-actions">
          <button class="btn btn-primary btn-sm" style="flex: 1;" onclick="generateForProfile('${p.name}')">
            Buat Voucher
          </button>
          ${!isDefault && !isTrial ? `
            <button class="btn btn-danger btn-sm" onclick="deleteProfile('${p['.id']}', '${p.name}')" title="Hapus paket ini">
              Hapus
            </button>
          ` : ''}
        </div>
      </div>
    `;
  }).join('');
}

function renderProfilesTable(list) {
  const tbody = document.getElementById('profiles-tbody');
  if (!tbody) return;

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" style="text-align: center; color: var(--text-muted); padding: 20px;">Belum ada profil paket.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(p => {
    const isDefault = p.name === 'default';
    const isTrial = p.name === 'trial-5min';
    const speed = p['rate-limit'] || 'Unlimited';
    const shared = p['shared-users'] || '1';
    const refresh = p['status-autorefresh'] || '1m';

    return `
      <tr>
        <td>
          <span class="code-badge">${p.name}</span>
          ${isTrial ? '<span style="font-size: 10px; background: #06b6d4; color: #000; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: 700;">TRIAL</span>' : ''}
          ${isDefault ? '<span style="font-size: 10px; background: #64748b; color: #fff; padding: 2px 6px; border-radius: 4px; margin-left: 6px; font-weight: 700;">DEFAULT</span>' : ''}
        </td>
        <td><span style="color: #38bdf8; font-weight: 700;">⚡ ${speed}</span></td>
        <td>📱 ${shared} Perangkat</td>
        <td>${refresh}</td>
        <td>
          <div style="display: flex; gap: 6px;">
            <button class="btn btn-primary btn-sm" onclick="generateForProfile('${p.name}')">
              Buat Voucher
            </button>
            ${!isDefault && !isTrial ? `
              <button class="btn btn-danger btn-sm" onclick="deleteProfile('${p['.id']}', '${p.name}')">
                Hapus
              </button>
            ` : ''}
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

function openCreateProfileModal() {
  document.getElementById('modal-create-profile').classList.add('active');
}

function closeCreateProfileModal() {
  document.getElementById('modal-create-profile').classList.remove('active');
}

function syncRatePreset(val) {
  if (val !== 'custom') {
    document.getElementById('prof-rate-val').value = val;
  } else {
    document.getElementById('prof-rate-val').value = '';
    document.getElementById('prof-rate-val').focus();
  }
}

async function submitCreateProfile(e) {
  e.preventDefault();
  const btn = document.getElementById('btn-submit-profile');
  btn.disabled = true;
  btn.innerText = 'Menyimpan Paket...';

  const payload = {
    name: document.getElementById('prof-name').value,
    rateLimit: document.getElementById('prof-rate-val').value,
    sharedUsers: document.getElementById('prof-shared').value,
    sessionTimeout: document.getElementById('prof-timeout').value
  };

  try {
    const res = await fetch('/api/profiles/create', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json();

    if (data.ok) {
      showToast(`Paket "${payload.name}" berhasil dibuat di RouterOS!`);
      closeCreateProfileModal();
      document.getElementById('create-profile-form').reset();
      await fetchProfiles();
    } else {
      showToast(`Gagal: ${data.error || 'Tidak dapat membuat paket'}`, 'error');
    }
  } catch (err) {
    showToast('Terjadi kesalahan jaringan', 'error');
  } finally {
    btn.disabled = false;
    btn.innerText = 'Simpan Paket ke RouterOS';
  }
}

async function deleteProfile(id, name) {
  if (!confirm(`Hapus paket profil "${name}" dari router?`)) return;
  try {
    const res = await fetch('/api/profiles/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, name })
    });
    const data = await res.json();
    if (data.ok) {
      showToast(`Paket "${name}" berhasil dihapus.`);
      fetchProfiles();
    } else {
      showToast(`Gagal: ${data.error}`, 'error');
    }
  } catch (err) {
    showToast('Terjadi kesalahan jaringan', 'error');
  }
}

function generateForProfile(profileName) {
  openGenerateModal();
  const select = document.getElementById('gen-profile');
  if (select) {
    select.value = profileName;
  }
}
