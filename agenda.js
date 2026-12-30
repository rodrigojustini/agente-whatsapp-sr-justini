// Integração com o app da barbearia (Supabase do site
// barbeariasrjustini.com.br). Usa a chave pública "anon" — a mesma que
// já vai no JavaScript do site — porque quem protege os dados é o RLS
// e as RPCs SECURITY DEFINER (book_appointment valida horário,
// bloqueios, antecedência e regras do Club no servidor).
// Variáveis de ambiente podem sobrescrever URL/chave se um dia trocar.
const SUPABASE_URL = process.env.SUPABASE_URL || 'https://stioyfdiaiviinfdjorx.supabase.co';
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InN0aW95ZmRpYWl2aWluZmRqb3J4Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTczNjQyMzIsImV4cCI6MjExMjk0MDIzMn0.LreoDltqe3v14XeRmQA2Tbe-kDm60s-kI7jvpUSXF3w';

// Só agenda de verdade quando o agente está ao vivo (token da Meta
// presente) ou quando AGENDA_REAL=1. Em teste local/dry-run, devolve
// null e o cérebro só registra o pedido localmente — teste nunca cria
// agendamento real na agenda do Rodrigo.
function agendaRealEnabled() {
  if (process.env.AGENDA_REAL === '0') return false;
  if (process.env.AGENDA_REAL === '1') return true;
  return Boolean(process.env.WHATSAPP_TOKEN && process.env.PHONE_NUMBER_ID);
}

const { fetchWithRetry, httpsJson } = require('./net');

async function sbFetch(path, options = {}) {
  const { retry = true, ...fetchOptions } = options;
  const doFetch = retry ? fetchWithRetry : httpsJson;
  const res = await doFetch(`${SUPABASE_URL}${path}`, {
    ...fetchOptions,
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
  return { ok: res.ok, status: res.status, data };
}

async function rpc(name, args, options = {}) {
  return sbFetch(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(args), ...options });
}

const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Data local de Cabedelo (America/Fortaleza = UTC-3, sem horário de verão).
function localToday() {
  const d = new Date(Date.now() - 3 * 60 * 60 * 1000);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), dow: d.getUTCDay() };
}

const WEEKDAY_INDEX = { domingo: 0, segunda: 1, terca: 2, quarta: 3, quinta: 4, sexta: 5, sabado: 6 };

// Converte "hoje" / "amanhã" / dia da semana / dd/mm em data ISO (yyyy-mm-dd).
function resolveDate(dayText) {
  const t = norm(dayText).trim();
  const today = localToday();
  const base = Date.UTC(today.y, today.m - 1, today.d);
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
  if (t === 'hoje') return iso(base);
  if (t === 'amanha') return iso(base + 86400000);
  if (t in WEEKDAY_INDEX) {
    let delta = (WEEKDAY_INDEX[t] - today.dow + 7) % 7;
    return iso(base + delta * 86400000);
  }
  const m = t.match(/^(\d{1,2})\/(\d{1,2})$/);
  if (m) {
    let candidate = Date.UTC(today.y, Number(m[2]) - 1, Number(m[1]));
    if (candidate < base) candidate = Date.UTC(today.y + 1, Number(m[2]) - 1, Number(m[1]));
    return iso(candidate);
  }
  return null;
}

function startsAtISO(dateISO, time) {
  // Fortaleza é UTC-3 o ano todo.
  return `${dateISO}T${time}:00-03:00`;
}

function formatDateBR(dateISO) {
  const [y, m, d] = dateISO.split('-');
  return `${d}/${m}/${y}`;
}

// Cria o agendamento no app (nasce confirmado, desde 2026-12-29). Retorna:
//  { ok:true, id, dateISO, professionalName, usedClub }
//  { ok:false, error: 'mensagem amigável vinda do banco' }
//  null quando a agenda real está desligada (teste/dry-run).
// Estado do Club do remetente (regra de renovação, 2026-12-29):
// renewal_status 'em_dia' | 'vencido_nao_renovado' | null.
// Só consulta com a agenda real ligada — teste local nunca chama o banco.
async function checkClubSubscriber(customerWhatsapp) {
  if (!agendaRealEnabled()) return null;
  try {
    const res = await rpc('check_club_subscriber', {
      p_whatsapp: customerWhatsapp,
      p_date: null,
      p_cpf: null,
    });
    return res.ok ? res.data : null;
  } catch (_) {
    return null;
  }
}

async function createAppointment({ serviceLabel, dayText, time, customerName, customerWhatsapp, forceAvulso = false }) {
  if (!agendaRealEnabled()) return null;
  const dateISO = resolveDate(dayText);
  if (!dateISO) return { ok: false, error: 'Não entendi o dia. Me diz hoje, amanhã ou um dia da semana.' };

  const [servicesRes, professionalsRes] = await Promise.all([
    sbFetch('/rest/v1/services?select=id,name,price,duration_minutes&active=eq.true'),
    sbFetch('/rest/v1/professionals?select=id,name,active,sort_order,is_owner&active=eq.true&order=sort_order.asc'),
  ]);
  if (!servicesRes.ok || !professionalsRes.ok) {
    return { ok: false, error: 'Não consegui acessar a agenda agora. Tenta de novo em instantes ou agenda pelo link.' };
  }
  const service = (servicesRes.data || []).find((s) => norm(s.name) === norm(serviceLabel));
  if (!service) return { ok: false, error: 'Esse serviço não está disponível na agenda agora.' };
  const professionals = professionalsRes.data || [];
  if (!professionals.length) return { ok: false, error: 'Nenhum profissional disponível na agenda agora.' };

  const startsAt = startsAtISO(dateISO, time);
  const startMs = new Date(startsAt).getTime();
  const endMs = startMs + service.duration_minutes * 60000;

  // Profissional livre no horário (como a opção "qualquer um" do site),
  // preferindo a ordem da agenda (Rodrigo primeiro).
  const busyRes = await rpc('public_busy_slots', {
    p_from: startsAtISO(dateISO, '00:00'),
    p_to: startsAtISO(new Date(Date.parse(`${dateISO}T00:00:00Z`) + 86400000).toISOString().slice(0, 10), '00:00'),
  });
  const busy = busyRes.ok && Array.isArray(busyRes.data) ? busyRes.data : [];
  const free = professionals.filter((p) => !busy.some((o) =>
    o.professional_id === p.id &&
    startMs < new Date(o.ends_at).getTime() &&
    endMs > new Date(o.starts_at).getTime()));
  const candidates = free.length ? free : professionals;

  // Assinante do Club identificado pelo WhatsApp usa crédito, com as
  // regras do plano validadas no servidor. Se o banco recusar por
  // regra do Club, NÃO cai para avulso escondido: avisa o cliente.
  let useClub = false;
  if (!forceAvulso) {
    const clubRes = await rpc('check_club_subscriber', {
      p_whatsapp: customerWhatsapp,
      p_date: dateISO,
      p_cpf: null,
    });
    // Vencido sem renovar não usa crédito (regra 2026-12-29); o cérebro
    // já ofereceu valor atualizado ou avulso antes de chegar aqui.
    if (clubRes.ok && clubRes.data && clubRes.data.is_subscriber
      && clubRes.data.renewal_status !== 'vencido_nao_renovado') useClub = true;
  }

  let lastError = null;
  for (const professional of candidates) {
    const res = await rpc('book_appointment', {
      p_service_id: service.id,
      p_professional_id: professional.id,
      p_starts_at: startsAt,
      p_customer_name: customerName,
      p_customer_whatsapp: customerWhatsapp,
      p_use_club: useClub,
      p_customer_cpf: null,
    }, { retry: false }); // criar agendamento não repete: resposta perdida viraria conflito
    if (res.ok) {
      return {
        ok: true,
        id: typeof res.data === 'string' ? res.data : res.data?.id || null,
        dateISO,
        professionalName: professional.name,
        usedClub: useClub,
      };
    }
    lastError = res.data?.message || res.data?.hint || 'Não consegui reservar esse horário.';
    // Erro de regra (fechado, antecedência, Club, bloqueio) não muda
    // trocando de profissional; só conflito de horário tenta o próximo.
    if (!/não está disponível|reservado|conflito/i.test(lastError)) break;
  }
  return { ok: false, error: lastError, dateISO };
}

// Confere o status real no banco antes de avisar o cliente (o aviso
// chega por POST do trigger; aqui a gente confirma a verdade).
async function getAppointmentStatus(id, customerWhatsapp) {
  const res = await rpc('agent_appointment_status', {
    p_id: id,
    p_whatsapp: customerWhatsapp,
  });
  if (!res.ok || !res.data) return null;
  return res.data;
}

module.exports = { createAppointment, getAppointmentStatus, resolveDate, formatDateBR, agendaRealEnabled, checkClubSubscriber };

// ---------- Painel de conversas ----------
// O agente grava cada mensagem no Supabase (painel do Rodrigo) via RPC
// com segredo próprio (env AGENT_PANEL_SECRET no Render; no banco só o
// hash). Sem a env, gravação/pausa ficam desligadas e o agente segue
// respondendo normal — painel nunca derruba o atendimento.
const PANEL_SECRET = (process.env.AGENT_PANEL_SECRET || '').trim();

async function recordAgentMessage({ whatsapp, contactName, direction, sender, msgType, body, waMessageId }) {
  if (!PANEL_SECRET) return null;
  try {
    const res = await rpc('agent_record_message', {
      p_secret: PANEL_SECRET,
      p_whatsapp: whatsapp,
      p_contact_name: contactName || null,
      p_direction: direction,
      p_sender: sender,
      p_msg_type: msgType || 'text',
      p_body: body || null,
      p_wa_message_id: waMessageId || null,
    });
    if (!res.ok) {
      console.error('[painel] erro ao gravar:', res.status, JSON.stringify(res.data).slice(0, 200));
      return null;
    }
    return res.data === true; // agent_paused
  } catch (e) {
    console.error('[painel] erro ao gravar:', e.message);
    return null;
  }
}

// Confere se o Rodrigo pausou o agente nesta conversa (ele assumiu).
async function conversationPaused(whatsapp) {
  if (!PANEL_SECRET) return false;
  try {
    const res = await rpc('agent_conversation_paused', {
      p_secret: PANEL_SECRET, p_whatsapp: whatsapp,
    });
    return res.ok && res.data === true;
  } catch (_) {
    return false;
  }
}

// Valida o login do painel: token do Supabase Auth + perfil dono.
// O painel manda o access_token da sessão; barbeiro não passa.
async function verifyOwnerToken(accessToken) {
  if (!accessToken) return false;
  try {
    const res = await httpsJson(`${SUPABASE_URL}/rest/v1/rpc/my_profile`, {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    if (!res.ok) return false;
    const data = await res.json();
    return Array.isArray(data) && data.length > 0 && data[0].is_owner === true;
  } catch (_) {
    return false;
  }
}

module.exports.recordAgentMessage = recordAgentMessage;
module.exports.conversationPaused = conversationPaused;
module.exports.verifyOwnerToken = verifyOwnerToken;
module.exports.panelEnabled = () => Boolean(PANEL_SECRET);

// ---------- Travas + comprovante Pix (2026-12-30) ----------
async function pauseConversation(whatsapp, reason) {
  if (!PANEL_SECRET) return false;
  try {
    const res = await rpc('agent_pause_conversation', {
      p_secret: PANEL_SECRET, p_whatsapp: whatsapp, p_reason: reason,
    });
    return res.ok;
  } catch (_) { return false; }
}

async function pixContext(whatsapp) {
  if (!PANEL_SECRET || !agendaRealEnabled()) return null;
  try {
    const res = await rpc('agent_pix_context', {
      p_secret: PANEL_SECRET, p_whatsapp: whatsapp,
    });
    return res.ok ? res.data : null;
  } catch (_) { return null; }
}

async function confirmPixAppointment(appointmentId, whatsapp, amount) {
  if (!PANEL_SECRET) return { ok: false, error: 'painel desligado' };
  const res = await rpc('agent_confirm_pix_appointment', {
    p_secret: PANEL_SECRET, p_appointment_id: appointmentId,
    p_whatsapp: whatsapp, p_amount: amount,
  }, { retry: false });
  return res.ok ? res.data : { ok: false, error: 'banco recusou' };
}

async function confirmPixClub(subscriberId, whatsapp, amount) {
  if (!PANEL_SECRET) return { ok: false, error: 'painel desligado' };
  const res = await rpc('agent_confirm_pix_club', {
    p_secret: PANEL_SECRET, p_subscriber_id: subscriberId,
    p_whatsapp: whatsapp, p_amount: amount,
  }, { retry: false });
  return res.ok ? res.data : { ok: false, error: 'banco recusou' };
}

module.exports.pauseConversation = pauseConversation;
module.exports.pixContext = pixContext;
module.exports.confirmPixAppointment = confirmPixAppointment;
module.exports.confirmPixClub = confirmPixClub;
