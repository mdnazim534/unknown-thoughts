/**
 * Pre-launch & post-deploy live check for UNKNOWN THOUGHTS.
 * Usage:
 *   npm run check
 *   node test-live.js https://your-custom-url.example
 */
const { randomUUID } = require('crypto');

const BASE_URL = (process.argv[2] || process.env.LIVE_URL || 'https://unknown-thoughts.onrender.com').replace(/\/+$/, '');
const TIMEOUT_MS = 25000;

const results = [];

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const tag = ok ? 'PASS' : 'FAIL';
  console.log(`[${tag}] ${name} — ${detail}`);
}

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const start = performance.now();
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    const ms = Math.round(performance.now() - start);
    return { res, ms };
  } finally {
    clearTimeout(timer);
  }
}

async function checkRoute(path, { expectJson = false, label } = {}) {
  const name = label || `GET ${path}`;
  try {
    const { res, ms } = await fetchWithTimeout(`${BASE_URL}${path}`, {
      headers: { 'User-Agent': 'unknown-thoughts-live-check/1.0' }
    });
    const okStatus = res.status === 200;
    let detail = `HTTP ${res.status} (${ms} ms)`;

    if (okStatus && expectJson) {
      const data = await res.json();
      const count = Array.isArray(data) ? `${data.length} posts` : 'valid JSON';
      detail += `, ${count}`;
    } else if (okStatus) {
      const ct = res.headers.get('content-type') || '';
      const cl = res.headers.get('content-length');
      if (ct) detail += `, ${ct.split(';')[0]}`;
      if (cl) detail += `, ${(Number(cl) / 1024).toFixed(1)} KB`;
    }

    // Drain body so sockets close cleanly
    if (!expectJson) await res.arrayBuffer();
    record(name, okStatus, detail);
    return okStatus;
  } catch (err) {
    record(name, false, err.name === 'AbortError' ? `Timed out after ${TIMEOUT_MS / 1000}s` : err.message);
    return false;
  }
}

async function checkSocketIO() {
  const name = 'Socket.io handshake & auth connect';
  const token = randomUUID();
  const start = performance.now();
  try {
    // 1. Engine.IO v4 open handshake
    const openUrl = `${BASE_URL}/socket.io/?EIO=4&transport=polling`;
    const { res: openRes } = await fetchWithTimeout(openUrl);
    if (openRes.status !== 200) {
      record(name, false, `Open handshake returned HTTP ${openRes.status}`);
      return false;
    }
    const openText = await openRes.text();
    if (!openText.startsWith('0{')) {
      record(name, false, `Unexpected Engine.IO payload: ${openText.slice(0, 60)}`);
      return false;
    }
    const { sid } = JSON.parse(openText.slice(1));
    if (!sid) {
      record(name, false, 'Missing Socket.io session ID (sid)');
      return false;
    }

    // 2. Socket.IO namespace CONNECT packet carrying valid UUID auth token
    const postUrl = `${BASE_URL}/socket.io/?EIO=4&transport=polling&sid=${encodeURIComponent(sid)}`;
    const connectBody = `40${JSON.stringify({ token })}`;
    const { res: postRes } = await fetchWithTimeout(postUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=UTF-8',
        Cookie: `ut_token=${token}`
      },
      body: connectBody
    });
    await postRes.text();
    if (postRes.status !== 200) {
      record(name, false, `CONNECT POST returned HTTP ${postRes.status}`);
      return false;
    }

    // 3. Read CONNECT ACK (expects packet starting with "40{" containing namespace sid)
    const { res: ackRes } = await fetchWithTimeout(postUrl, {
      headers: { Cookie: `ut_token=${token}` }
    });
    const ackText = await ackRes.text();
    const ms = Math.round(performance.now() - start);
    const connected = ackRes.status === 200 && ackText.includes('40{');

    // Best-effort disconnect so server cleans up online counter immediately
    fetchWithTimeout(postUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8', Cookie: `ut_token=${token}` },
      body: '41'
    }).catch(() => {});

    if (connected) {
      record(name, true, `Connected & authenticated (${ms} ms)`);
    } else {
      record(name, false, `Expected CONNECT ACK, got HTTP ${ackRes.status}: ${ackText.slice(0, 80)}`);
    }
    return connected;
  } catch (err) {
    record(name, false, err.name === 'AbortError' ? `Timed out after ${TIMEOUT_MS / 1000}s` : err.message);
    return false;
  }
}

async function checkAdminProtected() {
  const name = 'Admin API auth protection';
  try {
    const { res, ms } = await fetchWithTimeout(`${BASE_URL}/api/admin/stats`);
    await res.arrayBuffer();
    const ok = res.status === 401;
    record(name, ok, `HTTP ${res.status} (${ms} ms)${ok ? ' — properly blocked' : ' — expected 401!'}`);
    return ok;
  } catch (err) {
    record(name, false, err.message);
    return false;
  }
}

(async () => {
  console.log(`\nChecking live site: ${BASE_URL}\n`);

  await checkRoute('/', { label: 'Home page (/)' });
  await checkRoute('/terms.html', { label: 'Terms page (/terms.html)' });
  await checkRoute('/favicon.png', { label: 'Favicon (/favicon.png)' });
  await checkRoute('/mascot.gif', { label: 'Mascot GIF (/mascot.gif)' });
  await checkRoute('/api/posts', { expectJson: true, label: 'API response (/api/posts)' });
  await checkAdminProtected();
  await checkSocketIO();

  const passed = results.filter(r => r.ok).length;
  const failed = results.length - passed;
  console.log(`\nSummary: ${passed}/${results.length} passed, ${failed} failed.`);
  if (failed > 0) process.exitCode = 1;
})();
