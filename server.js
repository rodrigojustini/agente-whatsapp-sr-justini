// Servidor do agente de WhatsApp — Barbearia Sr. Justini (v1)
// API oficial do WhatsApp Business (Cloud API) da Meta.
// Sem dependências externas: só módulos nativos do Node (>= 18).
// Segredos SEMPRE por variável de ambiente. Sem token, o servidor roda
// em modo dry-run: as respostas vão para data/outbox.json em vez de
// serem enviadas à Meta — útil para testar sem gastar nada.
const http = require('http');
const { handleMessage } = require('./brain');
const store = require('./store');

const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || '';
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN || '';
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID || '';
const GRAPH_VERSION = process.env.GRAPH_VERSION || 'v21.0';

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

async function sendWhatsApp(to, body) {
  // Modo dry-run (sem credenciais): registra a saída para inspeção/teste.
  if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) {
    store.append('outbox.json', { to, body, at: new Date().toISOString(), mode: 'dry-run' });
    console.log(`[dry-run] -> ${to}: ${body}`);
    return { dryRun: true };
  }
  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body } }),
  });
  const data = await res.json();
  if (!res.ok) console.error('[meta] erro ao enviar:', JSON.stringify(data));
  return data;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  // Saúde
  if (req.method === 'GET' && url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, service: 'whatsapp-agent-sr-justini', version: '1.0.0', live: Boolean(WHATSAPP_TOKEN && PHONE_NUMBER_ID) }));
  }

  // Resumo local para o Rodrigo: pedidos de agendamento + interessados no Club.
  // (Nada é enviado para fora; é só uma leitura dos arquivos locais.)
  if (req.method === 'GET' && url.pathname === '/bookings') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        agendamentos: store.load('bookings.json', []),
        club_leads: store.load('club-leads.json', []),
        outbox: store.load('outbox.json', []),
      }, null, 2)
    );
  }

  // Verificação do webhook (Meta chama isso ao configurar o webhook).
  if (req.method === 'GET' && url.pathname === '/webhook') {
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');
    if (mode === 'subscribe' && token && token === VERIFY_TOKEN) {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end(challenge);
    }
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('verify token invalido');
  }

  // Mensagens recebidas da Meta.
  if (req.method === 'POST' && url.pathname === '/webhook') {
    let payload;
    try {
      payload = await readBody(req);
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      return res.end('json invalido');
    }
    // Responde rápido à Meta; processa em seguida.
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');

    try {
      for (const entry of payload.entry || []) {
        for (const change of entry.changes || []) {
          const value = change.value || {};
          for (const msg of value.messages || []) {
            if (msg.type !== 'text' || !msg.text?.body) continue;
            const from = msg.from;
            const reply = await handleMessage(from, msg.text.body);
            await sendWhatsApp(from, reply);
          }
        }
      }
    } catch (e) {
      console.error('[webhook] erro ao processar:', e);
    }
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('nao encontrado');
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Agente Sr. Justini ouvindo na porta ${PORT} (${WHATSAPP_TOKEN && PHONE_NUMBER_ID ? 'AO VIVO (Meta)' : 'dry-run — sem token'})`);
  });
}

module.exports = { server, sendWhatsApp };
