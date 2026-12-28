// Transporte HTTP/1.1 + retry.
//
// Em 2026-12-28 o fetch nativo (undici, HTTP/2) passou a abortar toda
// chamada à Meta a partir do Render: "TypeError: terminated /
// ERR_HTTP2_STREAM_ERROR NGHTTP2_STREAM_CLOSED" — nem o retry resolveu,
// porque cada tentativa reusava o mesmo caminho HTTP/2 quebrado e o
// cliente ficava sem resposta. Chamadas JSON (Meta e Supabase) vão por
// https.request (HTTP/1.1), que não tem esse problema. FormData
// (transcrição de áudio) continua no fetch nativo.
const https = require('https');

function httpsJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const headers = {
      Accept: 'application/json',
      'User-Agent': 'agente-whatsapp-sr-justini/1.0',
      ...(options.headers || {}),
    };
    if (options.body) headers['Content-Length'] = Buffer.byteLength(options.body);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: options.method || 'GET',
        headers,
        timeout: 20000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            ok: res.statusCode >= 200 && res.statusCode < 300,
            status: res.statusCode,
            text: async () => text,
            json: async () => {
              try { return JSON.parse(text); } catch (_) { return { _raw: text.slice(0, 500), _status: res.statusCode }; }
            },
          });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

// fetch com retry para quedas transitórias de rede. Tenta de novo em
// erro de rede e em 429/5xx; erro 4xx (ex.: token inválido) não repete.
async function fetchWithRetry(url, options = {}, { attempts = 3, fetchImpl = null } = {}) {
  const transport = fetchImpl || (typeof options.body === 'string' || !options.body ? httpsJson : fetch);
  let lastError = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await transport(url, options);
      if ((res.status === 429 || res.status >= 500) && i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 400 * (i + 1) * (i + 1)));
        continue;
      }
      return res;
    } catch (e) {
      lastError = e;
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 400 * (i + 1) * (i + 1)));
      }
    }
  }
  throw lastError;
}

module.exports = { fetchWithRetry, httpsJson };
