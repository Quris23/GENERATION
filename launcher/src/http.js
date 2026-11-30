// All of the launcher's web requests. In the app they go through Chromium's network stack, which follows the system proxy
// the way a browser does: many VPN apps only set that proxy, and Node's own fetch ignores it. Plain Node (tests) has no
// Electron network stack and uses its own fetch.
const electron = require('electron');

const fetch = electron.net ? (url, opts) => electron.net.fetch(url, opts) : globalThis.fetch;

const reason = e => e.cause?.code || e.message;

// GET a JSON document, retrying: a connection (often through a VPN) sometimes does not come up in time.
// fresh: a new query string each time, for GitHub's CDN, which may serve the previous manifest for a few minutes.
async function fetchJson(url, { attempts = 4, fresh = false } = {}) {
  let last;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, attempt * 1500));
    try {
      const target = fresh ? `${url}${url.includes('?') ? '&' : '?'}t=${Date.now()}` : url;
      const res = await fetch(target, { redirect: 'follow', cache: 'no-store', signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      last = e;
    }
  }
  throw new Error(`Нет ответа от ${new URL(url).host} (проверьте интернет): ${reason(last)}`);
}

module.exports = { fetch, fetchJson, reason };
