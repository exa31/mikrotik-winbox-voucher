const http = require('http');
const fs = require('fs');
const path = require('path');
const url = require('url');

// If running packaged inside an .exe, save config.json in the actual folder next to the .exe
const APP_DIR = process.pkg ? path.dirname(process.execPath) : __dirname;
const CONFIG_FILE = path.join(APP_DIR, 'config.json');

let config = {
  host: process.env.ROUTER_HOST || '192.168.64.2',
  user: process.env.ROUTER_USER || 'admin',
  pass: process.env.ROUTER_PASS || 'admin',
  port: 80,
  isConfigured: false
};

// Auto-load saved config if exists
try {
  if (fs.existsSync(CONFIG_FILE)) {
    const raw = fs.readFileSync(CONFIG_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    config = { ...config, ...parsed, isConfigured: true };
  }
} catch (e) {
  console.error('Failed to load config.json:', e.message);
}

function saveConfigFile() {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify({
      host: config.host,
      user: config.user,
      pass: config.pass,
      port: config.port
    }, null, 2), 'utf8');
  } catch (e) {
    console.error('Failed to write config.json:', e.message);
  }
}

// Helper: Make request to MikroTik RouterOS REST API
function mikrotikRequest(method, endpoint, payload) {
  return new Promise((resolve, reject) => {
    const auth = Buffer.from(`${config.user}:${config.pass}`).toString('base64');
    const postData = payload ? JSON.stringify(payload) : null;

    const options = {
      hostname: config.host,
      port: config.port,
      path: `/rest${endpoint}`,
      method: method,
      headers: {
        'Authorization': `Basic ${auth}`,
        'Content-Type': 'application/json',
        ...(postData ? { 'Content-Length': Buffer.byteLength(postData) } : {})
      },
      timeout: 5000
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => {
        try {
          const parsed = data ? JSON.parse(data) : {};
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ ok: true, status: res.statusCode, data: parsed });
          } else {
            resolve({ ok: false, status: res.statusCode, error: parsed.message || parsed.detail || `HTTP ${res.statusCode}` });
          }
        } catch (e) {
          resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, raw: data });
        }
      });
    });

    req.on('error', (err) => {
      resolve({ ok: false, error: err.message });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ ok: false, error: 'Connection to MikroTik timed out' });
    });

    if (postData) {
      req.write(postData);
    }
    req.end();
  });
}

// Generate random voucher code
function generateCode(length = 6, type = 'alphanumeric') {
  let chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  if (type === 'numeric') chars = '0123456789';
  let result = '';
  for (let i = 0; i < length; i++) {
    result += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return result;
}

// Static File Mime Types
const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const server = http.createServer(async (req, res) => {
  const parsedUrl = url.parse(req.url, true);
  const pathname = parsedUrl.pathname;

  // JSON API Helper
  const sendJSON = (statusCode, obj) => {
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify(obj));
  };

  // Read Body helper
  const readBody = () => new Promise(resolve => {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (e) {
        resolve({});
      }
    });
  });

  // API ROUTES
  if (pathname.startsWith('/api/')) {
    // 1. System Status
    if (pathname === '/api/status' && req.method === 'GET') {
      const resource = await mikrotikRequest('GET', '/system/resource');
      const identity = await mikrotikRequest('GET', '/system/identity');
      return sendJSON(200, {
        ok: resource.ok,
        config: { host: config.host, user: config.user },
        resource: resource.data || {},
        identity: identity.data ? identity.data.name : 'MikroTik Router',
        error: resource.error
      });
    }

    // 2. Hotspot User Profiles
    if (pathname === '/api/profiles' && req.method === 'GET') {
      const resp = await mikrotikRequest('GET', '/ip/hotspot/user/profile');
      return sendJSON(200, { ok: resp.ok, profiles: Array.isArray(resp.data) ? resp.data : [] });
    }

    // 2b. Create Hotspot User Profile / Package
    if (pathname === '/api/profiles/create' && req.method === 'POST') {
      const body = await readBody();
      if (!body.name) return sendJSON(400, { ok: false, error: 'Nama profil paket harus diisi' });

      const payload = {
        name: body.name.trim(),
        'shared-users': String(body.sharedUsers || 1),
        'status-autorefresh': body.statusAutorefresh || '1m'
      };
      if (body.rateLimit) payload['rate-limit'] = body.rateLimit.trim();
      if (body.sessionTimeout) payload['session-timeout'] = body.sessionTimeout.trim();

      const resp = await mikrotikRequest('PUT', '/ip/hotspot/user/profile', payload);
      return sendJSON(200, { ok: resp.ok, profile: resp.data, error: resp.error });
    }

    // 2c. Delete Hotspot User Profile / Package
    if (pathname === '/api/profiles/delete' && req.method === 'POST') {
      const body = await readBody();
      if (!body.id) return sendJSON(400, { ok: false, error: 'Missing profile ID' });
      if (body.name === 'default') return sendJSON(400, { ok: false, error: 'Profil default bawaan tidak boleh dihapus' });

      const resp = await mikrotikRequest('DELETE', `/ip/hotspot/user/profile/${body.id}`);
      return sendJSON(200, { ok: resp.ok, error: resp.error });
    }

    // 3. List Vouchers (Hotspot Users)
    if (pathname === '/api/vouchers' && req.method === 'GET') {
      const resp = await mikrotikRequest('GET', '/ip/hotspot/user');
      return sendJSON(200, { ok: resp.ok, vouchers: Array.isArray(resp.data) ? resp.data : [], error: resp.error });
    }

    // 4. Generate Vouchers (Single or Batch)
    if (pathname === '/api/vouchers/generate' && req.method === 'POST') {
      const body = await readBody();
      const count = Math.min(Math.max(parseInt(body.count || 1, 10), 1), 50);
      const profile = body.profile || 'default';
      const timeLimit = body.timeLimit || '';
      const dataLimit = body.dataLimit || '';
      const prefix = body.prefix || '';
      const charType = body.charType || 'alphanumeric';
      const codeLength = parseInt(body.codeLength || 6, 10);
      const isSamePass = body.samePassword !== false;
      const comment = body.comment || 'Voucher Web Manager';

      const results = [];
      for (let i = 0; i < count; i++) {
        const username = (prefix + generateCode(codeLength, charType)).trim();
        const password = isSamePass ? username : generateCode(4, 'numeric');

        const payload = {
          name: username,
          password: password,
          profile: profile,
          comment: comment
        };
        if (timeLimit) payload['limit-uptime'] = timeLimit;
        if (dataLimit) payload['limit-bytes-total'] = dataLimit;

        const resRouter = await mikrotikRequest('PUT', '/ip/hotspot/user', payload);
        if (resRouter.ok) {
          results.push({ username, password, profile, timeLimit, dataLimit, id: resRouter.data ? resRouter.data['.id'] : null });
        }
      }

      return sendJSON(200, {
        ok: results.length > 0,
        count: results.length,
        vouchers: results,
        message: `Berhasil membuat ${results.length} voucher baru!`
      });
    }

    // 5. Delete Voucher
    if (pathname.startsWith('/api/vouchers/delete') && req.method === 'POST') {
      const body = await readBody();
      const id = body.id;
      if (!id) return sendJSON(400, { ok: false, error: 'Missing voucher ID' });

      const resp = await mikrotikRequest('DELETE', `/ip/hotspot/user/${id}`);
      return sendJSON(200, { ok: resp.ok, error: resp.error });
    }

    // 6. Active Hotspot Users
    if (pathname === '/api/active' && req.method === 'GET') {
      const resp = await mikrotikRequest('GET', '/ip/hotspot/active');
      return sendJSON(200, { ok: resp.ok, activeUsers: Array.isArray(resp.data) ? resp.data : [], error: resp.error });
    }

    // 7. Kick Active User
    if (pathname === '/api/active/kick' && req.method === 'POST') {
      const body = await readBody();
      const id = body.id;
      if (!id) return sendJSON(400, { ok: false, error: 'Missing active user ID' });

      const resp = await mikrotikRequest('DELETE', `/ip/hotspot/active/${id}`);
      return sendJSON(200, { ok: resp.ok, error: resp.error });
    }

    // 8. Reset Free Trial Users
    if (pathname === '/api/trial/reset' && req.method === 'POST') {
      // Find all trial users starting with T-
      const listResp = await mikrotikRequest('GET', '/ip/hotspot/user');
      let deleted = 0;
      if (Array.isArray(listResp.data)) {
        for (const u of listResp.data) {
          if (u.name && u.name.startsWith('T-')) {
            await mikrotikRequest('DELETE', `/ip/hotspot/user/${u['.id']}`);
            deleted++;
          }
        }
      }
      return sendJSON(200, { ok: true, deleted, message: `Berhasil mereset ${deleted} riwayat user trial!` });
    }

    // 9. Get & Update Connection Config
    if (pathname === '/api/config' && req.method === 'GET') {
      return sendJSON(200, {
        ok: true,
        config: {
          host: config.host,
          user: config.user,
          port: config.port,
          isConfigured: config.isConfigured
        }
      });
    }

    if (pathname === '/api/config' && req.method === 'POST') {
      const body = await readBody();
      if (body.host) config.host = body.host.trim();
      if (body.user) config.user = body.user.trim();
      if (body.pass !== undefined) config.pass = body.pass;
      if (body.port) config.port = parseInt(body.port, 10);
      config.isConfigured = true;

      const test = await mikrotikRequest('GET', '/system/resource');
      if (test.ok) {
        saveConfigFile();
      }
      return sendJSON(200, { ok: test.ok, config: { host: config.host, user: config.user, port: config.port }, error: test.error });
    }

    return sendJSON(404, { error: 'Not Found' });
  }

  // STATIC ASSETS
  let filePath = path.join(__dirname, 'public', pathname === '/' ? 'index.html' : pathname);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';

  fs.readFile(filePath, (err, content) => {
    if (err) {
      if (err.code === 'ENOENT') {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('404 Not Found');
      } else {
        res.writeHead(500);
        res.end(`Server Error: ${err.code}`);
      }
    } else {
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(content);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n======================================================`);
  console.log(`🚀 MikroTik Voucher Manager Running at http://localhost:${PORT}`);
  console.log(`📡 Connected Router Target: http://${config.host} (user: ${config.user})`);
  console.log(`======================================================\n`);

  // Auto open browser for convenient desktop use
  if (process.env.AUTO_OPEN !== 'false') {
    const { exec } = require('child_process');
    const startCmd = process.platform === 'win32' ? `start http://localhost:${PORT}` : (process.platform === 'darwin' ? `open http://localhost:${PORT}` : `xdg-open http://localhost:${PORT}`);
    exec(startCmd, () => {});
  }
});
