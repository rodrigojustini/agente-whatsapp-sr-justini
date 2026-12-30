// Servidor do agente de WhatsApp — Barbearia Sr. Justini (v1)
// API oficial do WhatsApp Business (Cloud API) da Meta.
// Sem dependências externas: só módulos nativos do Node (>= 18).
// Segredos SEMPRE por variável de ambiente. Sem token, o servidor roda
// em modo dry-run: as respostas vão para data/outbox.json em vez de
// serem enviadas à Meta — útil para testar sem gastar nada.
const http = require('http');
const { handleMessage, saveSession } = require('./brain');
const store = require('./store');
const agenda = require('./agenda');
const { fetchWithRetry } = require('./net');

const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || '';
// Limpa espaços/aspas de colagem (token colado com sujeira faz a Meta
// rejeitar a requisição inteira com página HTML 400, sem JSON de erro).
const cleanEnv = (v) => (v || '').trim().replace(/^["']|["']$/g, '').replace(/\s+/g, '');
const WHATSAPP_TOKEN = cleanEnv(process.env.WHATSAPP_TOKEN);
const PHONE_NUMBER_ID = cleanEnv(process.env.PHONE_NUMBER_ID);
const GRAPH_VERSION = cleanEnv(process.env.GRAPH_VERSION) || 'v21.0';

function readBody(req, maxBytes = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > maxBytes) { reject(new Error('corpo grande demais')); req.destroy(); }
    });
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

// Transcreve um áudio recebido (mensagem de voz do cliente) com Whisper
// (API compatível com OpenAI). Padrão: Groq (grátis, sem cartão, modelo
// whisper-large-v3 — o que melhor entende sotaque nordestino), com prompt
// de contexto da barbearia pra não confundir termos locais. Sem chave,
// retorna null e o agente pede o texto ao cliente. Áudio vem em OGG/Opus.
const TRANSCRIBE_PROMPT =
  'Áudio de WhatsApp de cliente nordestino para a Barbearia Sr. Justini, Praia do Poço, Cabedelo, Paraíba. ' +
  'Barbeiros: Rodrigo e Tarcísio. Serviços: corte de cabelo, barba, combo cabelo e barba, sobrancelhas, ' +
  'selagem, degradê, navalhado, pezinho, dar um trato, aparar, baixar o cabelo, cabelo na régua. ' +
  'Club Justini, assinatura, créditos, agendar, remarcar, cancelar, encaixe, horário, vaga. ' +
  'Dias e horas falados: hoje, amanhã, terça, quarta, quinta, sexta, sábado, meio-dia, ' +
  'nove da manhã, duas da tarde, quatro da tarde, dezesseis horas. Preços: sessenta, noventa e cinco, ' +
  'cento e sessenta e cinco, duzentos e nove reais, Pix, cartão. Café espresso, cappuccino, coado. ' +
  'Expressões locais: oxe, oxente, visse, meu rei, patrão, meu brother, massa, arretado, desenrolar, ' +
  'entendesse, tu entendesse o que eu falei, veja aí, por favor.';

async function transcribeAudio(mediaId) {
  const key = process.env.TRANSCRIBE_API_KEY || process.env.OPENAI_API_KEY;
  if (!key || !WHATSAPP_TOKEN) return null;
  try {
    // 1) Pega a URL temporária da mídia na Meta.
    const metaRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`, {
      headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    });
    if (!metaRes.ok) return null;
    const meta = await metaRes.json();
    if (!meta.url) return null;
    // 2) Baixa o áudio (a URL da Meta exige o token).
    const audioRes = await fetch(meta.url, { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } });
    if (!audioRes.ok) return null;
    const buf = Buffer.from(await audioRes.arrayBuffer());
    // 3) Transcreve (pt-BR, com contexto local pro sotaque nordestino).
    const base = process.env.TRANSCRIBE_BASE_URL || process.env.OPENAI_BASE_URL || 'https://api.groq.com/openai/v1';
    const form = new FormData();
    form.append('file', new Blob([buf], { type: meta.mime_type || 'audio/ogg' }), 'audio.ogg');
    form.append('model', process.env.TRANSCRIBE_MODEL || 'whisper-large-v3');
    form.append('language', 'pt');
    form.append('prompt', TRANSCRIBE_PROMPT);
    form.append('temperature', '0');
    const res = await fetch(`${base}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
    });
    if (!res.ok) {
      console.error('[transcricao] erro:', res.status, await res.text().catch(() => ''));
      return null;
    }
    const data = await res.json();
    return (data.text || '').trim() || null;
  } catch (e) {
    console.error('[transcricao] erro:', e);
    return null;
  }
}

// Registra no painel de conversas (Supabase) sem travar o envio.
function recordOut(to, sender, msgType, body, waMessageId) {
  agenda.recordAgentMessage({
    whatsapp: to, direction: 'out', sender, msgType, body, waMessageId,
  }).catch(() => {});
}

async function sendWhatsApp(to, body, sender = 'agente') {
  // Modo dry-run (sem credenciais): registra a saída para inspeção/teste.
  if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) {
    store.append('outbox.json', { to, body, at: new Date().toISOString(), mode: 'dry-run' });
    console.log(`[dry-run] -> ${to}: ${body}`);
    return { dryRun: true };
  }
  const res = await fetchWithRetry(`https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body } }),
  });
  const data = await res.json();
  if (!res.ok) console.error('[meta] erro ao enviar (status ' + res.status + '):', JSON.stringify(data).slice(0, 600));
  else recordOut(to, sender, 'text', body, data.messages?.[0]?.id);
  return data;
}

// Áudio do Rodrigo pelo painel: sobe a mídia pra Meta e envia como
// mensagem de voz. O painel converte pra MP3 (formato que a Meta
// aceita; webm do Chrome ela recusa).
async function sendWhatsAppAudio(to, audioBuffer, mimeType = 'audio/mpeg') {
  if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) {
    store.append('outbox.json', { to, body: '[áudio]', at: new Date().toISOString(), mode: 'dry-run' });
    return { dryRun: true };
  }
  const form = new FormData();
  form.append('messaging_product', 'whatsapp');
  form.append('type', mimeType);
  form.append('file', new Blob([audioBuffer], { type: mimeType }), 'audio.mp3');
  const up = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/media`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    body: form,
  });
  const upData = await up.json().catch(() => ({}));
  if (!up.ok || !upData.id) {
    console.error('[meta] erro ao subir áudio:', up.status, JSON.stringify(upData).slice(0, 400));
    return { error: upData.error || { message: 'upload de mídia falhou' } };
  }
  const res = await fetchWithRetry(`https://graph.facebook.com/${GRAPH_VERSION}/${PHONE_NUMBER_ID}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${WHATSAPP_TOKEN}` },
    body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'audio', audio: { id: upData.id } }),
  });
  const data = await res.json();
  if (!res.ok) console.error('[meta] erro ao enviar áudio:', res.status, JSON.stringify(data).slice(0, 400));
  else recordOut(to, 'rodrigo', 'audio', '[áudio enviado pelo Rodrigo]', data.messages?.[0]?.id);
  return data;
}

const PANEL_ORIGINS = [
  'https://barbeariasrjustini.com.br',
  'https://www.barbeariasrjustini.com.br',
  'http://localhost:8000',
  'http://127.0.0.1:8000',
];
function panelCors(req, res) {
  const origin = req.headers.origin || '';
  if (PANEL_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  }
}

function metaErrorText(data) {
  const err = data?.error || {};
  if (err.code === 131047 || /24 hours|re-engagement/i.test(err.message || '')) {
    return 'Passou de 24h da última mensagem do cliente: a Meta só deixa mandar modelo aprovado. Espera ele chamar de novo.';
  }
  if (err.code === 131030) return 'Número fora da lista de teste da Meta (modo teste).';
  return err.message || 'a Meta recusou o envio';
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

  // Aviso de status: o banco do app chama aqui via trigger pg_net.
  // Desde 2026-12-29 o agendamento online nasce confirmado; quem
  // agendou pelo site recebe a confirmação por aqui, e quem agendou
  // pelo agente já ouviu "confirmado" na própria conversa (o cérebro
  // marca o dedupe pra não duplicar). Cancelamento pelo Rodrigo
  // sempre avisa. Antes de avisar, conferimos o status real no banco
  // com id + WhatsApp — o POST sozinho não prova nada. Dedupe por
  // agendamento+status pra não avisar duas vezes.
  if (req.method === 'POST' && url.pathname === '/appointment-status') {
    let payload;
    try {
      payload = await readBody(req);
    } catch (_) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'json invalido' }));
    }
    const id = payload.id || payload.appointment_id;
    const whatsapp = String(payload.customer_whatsapp || payload.whatsapp || '').replace(/\D/g, '');
    if (!id || !whatsapp) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'faltam id/whatsapp' }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));

    try {
      const info = await agenda.getAppointmentStatus(id, whatsapp);
      if (!info || !['confirmado', 'cancelado'].includes(info.status)) return;
      const sent = store.load('status-notifications.json', {});
      const key = `${id}:${info.status}`;
      if (sent[key]) return;
      if (info.status === 'confirmado'
        && store.load('bookings.json', []).some((bk) => bk.appointmentId === id)) {
        // Criado pelo agente: cliente já recebeu a confirmação na conversa.
        sent[key] = new Date().toISOString();
        store.save('status-notifications.json', sent);
        return;
      }
      sent[key] = new Date().toISOString();
      store.save('status-notifications.json', sent);

      const to = whatsapp.startsWith('55') ? whatsapp : `55${whatsapp}`;
      const first = (info.customer_name || '').trim().split(/\s+/)[0] || '';
      const when = info.starts_at
        ? new Date(info.starts_at).toLocaleString('pt-BR', {
            timeZone: 'America/Fortaleza', day: '2-digit', month: '2-digit',
            hour: '2-digit', minute: '2-digit',
          }).replace(', ', ' às ')
        : '';
      const service = (info.service_name || 'seu horário').toLowerCase();
      if (info.status === 'confirmado') {
        await sendWhatsApp(to,
          `Pronto${first ? `, ${first}` : ''}! Seu agendamento foi confirmado ✅\n${service}, ${when}, na Barbearia Sr. Justini (Praia do Poço). Te esperamos! Se precisar remarcar, chama por aqui.`);
      } else {
        // Recusado/cancelado: já deixa o fluxo aberto pra novo horário.
        saveSession(to, { state: 'booking_day', data: { service: info.service_name || 'Corte' } });
        await sendWhatsApp(to,
          `Oi${first ? `, ${first}` : ''}. Seu horário de ${service} ${when} foi cancelado — desculpa o transtorno.\n\nQuer agendar um novo horário? Me diz outro dia que eu tento na hora, ou escolhe pelo link: https://barbeariasrjustini.com.br/`);
      }
    } catch (e) {
      console.error('[appointment-status] erro:', e);
    }
    return;
  }

  // Painel do Rodrigo: enviar texto/áudio pessoalmente pro cliente.
  // Autenticação: access_token do Supabase Auth de um perfil DONO
  // (conferido no banco via my_profile). Barbeiro não envia.
  if (url.pathname === '/panel/send' && req.method === 'OPTIONS') {
    panelCors(req, res);
    res.writeHead(204);
    return res.end();
  }
  if (req.method === 'POST' && url.pathname === '/panel/send') {
    panelCors(req, res);
    const json = (status, obj) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(obj));
    };
    const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    if (!(await agenda.verifyOwnerToken(token))) {
      return json(401, { ok: false, error: 'login do dono necessário' });
    }
    let payload;
    try {
      payload = await readBody(req, 8 * 1024 * 1024);
    } catch (_) {
      return json(400, { ok: false, error: 'json inválido ou grande demais' });
    }
    const to = String(payload.to || '').replace(/\D/g, '');
    if (!to) return json(400, { ok: false, error: 'faltou o número do cliente' });
    try {
      if (payload.type === 'audio') {
        if (!payload.audio_base64) return json(400, { ok: false, error: 'faltou o áudio' });
        const buf = Buffer.from(payload.audio_base64, 'base64');
        if (!buf.length || buf.length > 5 * 1024 * 1024) {
          return json(400, { ok: false, error: 'áudio vazio ou grande demais (máx. 5 MB)' });
        }
        const data = await sendWhatsAppAudio(to, buf, payload.mime || 'audio/mpeg');
        if (data.error) return json(502, { ok: false, error: metaErrorText(data) });
        return json(200, { ok: true });
      }
      const body = String(payload.body || '').trim();
      if (!body) return json(400, { ok: false, error: 'mensagem vazia' });
      const data = await sendWhatsApp(to, body.slice(0, 4000), 'rodrigo');
      if (data.error) return json(502, { ok: false, error: metaErrorText(data) });
      return json(200, { ok: true });
    } catch (e) {
      console.error('[painel] erro ao enviar:', e);
      return json(500, { ok: false, error: 'falha ao enviar, tenta de novo' });
    }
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
          const contactName = value.contacts?.[0]?.profile?.name || null;
          for (const msg of value.messages || []) {
            const from = msg.from;
            let text = null;
            let msgType = 'text';
            if (msg.type === 'text' && msg.text?.body) {
              text = msg.text.body;
            } else if (msg.type === 'audio' && msg.audio?.id) {
              // Mensagem de voz: transcreve e trata como texto.
              msgType = 'audio';
              text = await transcribeAudio(msg.audio.id);
              if (!text) {
                await agenda.recordAgentMessage({
                  whatsapp: from, contactName, direction: 'in', sender: 'cliente',
                  msgType: 'audio', body: '[áudio não transcrito]', waMessageId: msg.id,
                }).catch(() => null);
                if (!(await agenda.conversationPaused(from))) {
                  await sendWhatsApp(from, 'Recebi seu áudio, mas não consegui ouvir por aqui. Pode me mandar por escrito? Assim eu te ajudo na hora.');
                }
                continue;
              }
              console.log(`[audio] ${from}: "${text}"`);
            } else {
              // Foto/documento/etc.: registra no painel pro Rodrigo ver
              // que chegou algo, mas o agente não responde esse tipo.
              await agenda.recordAgentMessage({
                whatsapp: from, contactName, direction: 'in', sender: 'cliente',
                msgType: 'other', body: `[${msg.type || 'mensagem'} recebida]`,
                waMessageId: msg.id,
              }).catch(() => null);
              continue;
            }
            // Grava no painel e confere a pausa: se o Rodrigo assumiu
            // a conversa, o agente fica quieto (só registra).
            const paused = await agenda.recordAgentMessage({
              whatsapp: from, contactName, direction: 'in', sender: 'cliente',
              msgType, body: msgType === 'audio' ? `[áudio] ${text}` : text,
              waMessageId: msg.id,
            }).catch(() => null);
            if (paused === true) {
              console.log(`[painel] agente pausado em ${from}; só registrei`);
              continue;
            }
            try {
              const reply = await handleMessage(from, text);
              await sendWhatsApp(from, reply);
            } catch (e) {
              console.error('[webhook] erro ao responder:', e);
              // Nunca deixar o cliente no vácuo por uma queda transitória.
              try {
                await sendWhatsApp(from, 'Opa, tive uma instabilidade aqui. Pode repetir sua mensagem? Se preferir agendar direto, o link é https://barbeariasrjustini.com.br/');
              } catch (e2) {
                console.error('[webhook] fallback também falhou:', e2);
              }
            }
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
    console.log(`Agente Sr. Justini ouvindo na porta ${PORT} (${WHATSAPP_TOKEN && PHONE_NUMBER_ID ? 'AO VIVO (Meta)' : 'dry-run — sem token'}) token=${WHATSAPP_TOKEN.length} chars phone_id=${PHONE_NUMBER_ID.length} chars`);
  });
}

module.exports = { server, sendWhatsApp };
