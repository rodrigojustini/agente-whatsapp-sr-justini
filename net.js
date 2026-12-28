// fetch com retry para quedas transitórias de rede (ex.: stream HTTP/2
// fechado no meio da resposta — aconteceu em produção em 2026-12-28 e
// o cliente ficou sem resposta). Tenta de novo em erro de rede e em
// 429/5xx; erro 4xx (ex.: token inválido) não adianta repetir.
async function fetchWithRetry(url, options = {}, { attempts = 3, fetchImpl = fetch } = {}) {
  let lastError = null;
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetchImpl(url, options);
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

module.exports = { fetchWithRetry };
