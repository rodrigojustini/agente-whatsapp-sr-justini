// Cérebro do agente: intenções por regras (funciona SEM nenhuma chave de IA)
// + hook opcional de LLM (só ativa se OPENAI_API_KEY estiver configurada).
// Todo o conteúdo vem de knowledge.json — nada de preço ou horário inventado.
//
// Tom humanizado (pedido do Rodrigo, 2026-12-28): respostas curtas, como
// conversa de WhatsApp de verdade, variando a frase pra não parecer robô
// repetindo o mesmo texto. O agente aprende com cada conversa no sentido
// prático: guarda nome, serviço preferido e histórico de cada cliente
// (data/clients.json) e usa isso pra cumprimentar pelo nome e sugerir
// o de sempre. Não é treino de modelo — é memória por cliente.
const knowledge = require('./knowledge.json');
const store = require('./store');
const agenda = require('./agenda');

const BOOKING_LINK = knowledge.barbershop.site;

const norm = (s) =>
  (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const money = (v) => `R$ ${v}`;

// Varia a frase a cada resposta pra conversa não soar decorada.
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// Saudação conforme a hora (fuso de Cabedelo, America/Fortaleza = UTC-3).
function timeGreeting() {
  const h = new Date(Date.now() - 3 * 60 * 60 * 1000).getUTCHours();
  if (h >= 5 && h < 12) return 'Bom dia';
  if (h >= 12 && h < 18) return 'Boa tarde';
  return 'Boa noite';
}

function servicesText() {
  return knowledge.services.map((s) => `• ${s.label}: ${money(s.price)}`).join('\n');
}

function coffeeText() {
  return knowledge.coffee.map((c) => `• ${c.label}: ${money(c.price)}`).join('\n');
}

function clubText() {
  const lines = knowledge.club.plans.map((p) => `• ${p.name}: ${money(p.price)}/mês`).join('\n');
  return `Club Justini:\n${lines}\n\n${knowledge.club.terms}`;
}

// ---------- regra de renovação (Rodrigo, 2026-12-29) ----------
// Assinante que não renova no dia do vencimento perde o valor antigo:
// volta pelo valor atualizado ou paga avulso. Nunca dizer "lote" ao
// cliente (regra de 2026-12-28) — nem ecoar o nome interno do plano,
// que pode conter essa palavra.
let clubChecker = (sender) => agenda.checkClubSubscriber(sender);
function _setClubChecker(fn) { clubChecker = fn; } // só para testes

function equivalentCurrentPlan(club) {
  const name = norm(club?.plan_name || '');
  const kind = club?.plan_kind === 'terca_quarta' ? 'terca-quarta' : 'livre';
  let type = null;
  if (name.includes('cabelo') && name.includes('barba')) type = 'cabelo-barba';
  else if (name.includes('so corte') || name.includes('so barba')) type = 'so-corte-barba';
  if (!type) return null;
  return knowledge.club.plans.find((p) => p.id === `${type}-${kind}`) || null;
}

function formatDayMonth(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  return m ? `${m[3]}/${m[2]}` : null;
}

function expiredRenewalText(club, nome) {
  const plan = equivalentCurrentPlan(club);
  const when = formatDayMonth(club?.cycle_end);
  const combo = knowledge.services.find((s) => s.id === 'combo');
  const corte = knowledge.services.find((s) => s.id === 'corte');
  const head = `Fala${nome ? `, ${nome}` : ''}! Seu ciclo do Club Justini ${when ? `venceu dia ${when}` : 'venceu'} e não foi renovado, então o valor antigo não vale mais.`;
  if (plan) {
    return `${head}\n\nPra voltar pro Club é pelo valor atualizado: ${plan.name} — ${money(plan.price)}/mês. Se preferir, agenda avulso: combo cabelo e barba ${money(combo.price)}, corte ou barba ${money(corte.price)}.\n\nQual você quer: voltar pro Club ou agendar avulso?`;
  }
  return `${head}\n\nPra voltar pro Club é pelos valores atualizados:\n${clubText()}\n\nSe preferir, agenda avulso: combo cabelo e barba ${money(combo.price)}, corte ou barba ${money(corte.price)}.\n\nQual você quer: voltar pro Club ou agendar avulso?`;
}

// ---------- memória por cliente (aprende com cada conversa) ----------
function getClient(sender) {
  const clients = store.load('clients.json', {});
  return clients[sender] || null;
}
function saveClient(sender, patch) {
  const clients = store.load('clients.json', {});
  const now = new Date().toISOString();
  clients[sender] = {
    ...(clients[sender] || { firstSeen: now, conversations: 0 }),
    ...patch,
    lastSeen: now,
  };
  store.save('clients.json', clients);
  return clients[sender];
}
function firstName(full) {
  return (full || '').trim().split(/\s+/)[0] || '';
}

// ---------- extração ----------
const SERVICE_KEYWORDS = [
  { id: 'combo', words: ['combo', 'cabelo e barba', 'corte e barba', 'cabelo + barba', 'completo', 'trato completo'] },
  { id: 'corte', words: ['corte', 'cortar', 'cortar o cabelo', 'aparar', 'degrade', 'navalhado', 'dar um trato', 'baixar o cabelo', 'corta o cabelo', 'cortar cabelo', 'cabelo na regua', 'na regua', 'pezinho'] },
  { id: 'barba', words: ['barba', 'barbear', 'fazer a barba'] },
  { id: 'sobrancelha', words: ['sobrancelha', 'sombrancelha', 'sobrancelhas'] },
  { id: 'selagem', words: ['selagem', 'celagem', 'selar', 'alisar', 'progressiva'] },
];

function extractService(text) {
  const t = norm(text);
  for (const s of SERVICE_KEYWORDS) {
    if (s.words.some((w) => t.includes(w))) {
      return knowledge.services.find((x) => x.id === s.id);
    }
  }
  return null;
}

const WEEKDAYS = ['domingo', 'segunda', 'terca', 'quarta', 'quinta', 'sexta', 'sabado'];
function extractDay(text) {
  const t = norm(text);
  if (/\bhoje\b/.test(t)) return 'hoje';
  if (/\bamanha\b/.test(t)) return 'amanhã';
  for (const d of WEEKDAYS) if (t.includes(d)) return d;
  const m = t.match(/\b(\d{1,2})\/(\d{1,2})\b/);
  if (m) return `${m[1]}/${m[2]}`;
  return null;
}

const HOUR_WORDS = { uma:1, duas:2, tres:3, quatro:4, cinco:5, seis:6, sete:7, oito:8, nove:9, dez:10, onze:11, doze:12, treze:13, quatorze:14, catorze:14, quinze:15, dezesseis:16, dezessete:17, dezoito:18 };
function extractTime(text) {
  const t = norm(text);
  // Coleta TODAS as mencoes com posicao; a ultima vence, porque em
  // audio o cliente se corrige ("amanha as 16 horas... pode marcar
  // de meio dia") — vale a correcao, nao o primeiro horario citado.
  const found = [];
  const push = (idx, h, min) => { if (h >= 0 && h <= 23 && min >= 0 && min <= 59) found.push({ idx, h, min }); };
  let m;
  const reClock = /\b(\d{1,2})[:h](\d{2})\b/g;
  while ((m = reClock.exec(t))) push(m.index, +m[1], +m[2]);
  const reHours = /\b(\d{1,2})\s*(?:h|horas?|hrs?)\b/g;
  while ((m = reHours.exec(t))) push(m.index, +m[1], 0);
  const rePeriod = /\b(\d{1,2})\s*(?:e meia|e\s*(\d{2}))?\s*da\s+(manha|tarde|noite)\b/g;
  while ((m = rePeriod.exec(t))) {
    let h = +m[1];
    if ((m[3] === 'tarde' || m[3] === 'noite') && h < 12) h += 12;
    push(m.index, h, m[0].includes('meia') ? 30 : (m[2] ? +m[2] : 0));
  }
  const reWord = new RegExp('\\b(' + Object.keys(HOUR_WORDS).join('|') + ')\\s*(?:horas?)?\\s*(?:da\\s+(manha|tarde|noite))?\\b', 'g');
  while ((m = reWord.exec(t))) {
    // So vale por extenso se vier com "horas" ou periodo, pra nao
    // confundir "quatro creditos" com horario.
    if (!/horas?|da\s+(manha|tarde|noite)/.test(m[0])) continue;
    let h = HOUR_WORDS[m[1]];
    if ((m[2] === 'tarde' || m[2] === 'noite') && h < 12) h += 12;
    push(m.index, h, 0);
  }
  const reNoon = /\bmeio[- ]dia\b/g;
  while ((m = reNoon.exec(t))) push(m.index, 12, 0);
  if (!found.length) return null;
  found.sort((a, b) => a.idx - b.idx);
  const last = found[found.length - 1];
  return `${String(last.h).padStart(2, '0')}:${String(last.min).padStart(2, '0')}`;
}

// Nome dito no audio: "meu nome e Rodrigo", "Rodrigo, meu nome",
// "me chamo Rodrigo", "sou o Rodrigo".
function extractName(text) {
  const t = norm(text);
  const patterns = [
    /meu nome (?:e|eh)\s+([a-z]+(?:\s+[a-z]+)?)/,
    /me chamo\s+([a-z]+(?:\s+[a-z]+)?)/,
    /\b([a-z]+),?\s+meu nome\b/,
    /\bsou (?:o|a)\s+([a-z]+)\b/,
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m && m[1] && m[1].length > 1) {
      return m[1].split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    }
  }
  return null;
}

function extractServicesByPrice(text) {
  const m = norm(text).match(/\b(\d{2,3})\b/);
  if (!m) return [];
  const price = parseInt(m[1], 10);
  return knowledge.services.filter((s) => s.price === price);
}

function extractClubPlan(text) {
  const t = norm(text);
  const byPrice = { 165: 'cabelo-barba-terca-quarta', 209: 'cabelo-barba-livre', 110: 'so-corte-barba-terca-quarta', 140: 'so-corte-barba-livre' };
  for (const [price, id] of Object.entries(byPrice)) {
    if (t.includes(price)) return knowledge.club.plans.find((p) => p.id === id);
  }
  if (t.includes('livre') && (t.includes('cabelo') || t.includes('barba'))) {
    return t.includes('so ') || t.includes('somente') || t.includes('só')
      ? knowledge.club.plans.find((p) => p.id === 'so-corte-barba-livre')
      : knowledge.club.plans.find((p) => p.id === 'cabelo-barba-livre');
  }
  if (t.includes('terca') || t.includes('quarta')) {
    return t.includes('so ') || t.includes('somente') || t.includes('só')
      ? knowledge.club.plans.find((p) => p.id === 'so-corte-barba-terca-quarta')
      : knowledge.club.plans.find((p) => p.id === 'cabelo-barba-terca-quarta');
  }
  return null;
}

// ---------- intenções ----------
function detectIntent(text) {
  const t = norm(text);
  // "Tu entendesse o que eu falei?" — cliente conferindo se o audio
  // foi entendido. Responde recapitulando, nunca cai no fallback.
  if (/(entend|ouv|escut).{0,30}(audio|falei|disse|escrevi|mensagem)/.test(t) || /entendesse|entendeu o que/.test(t)) return 'clarify';
  if (t.includes('cancelar') || t.includes('desmarcar') || t.includes('remarcar')) return 'cancel';
  if ((t.includes('link') || t.includes('site')) && (t.includes('agend') || t.includes('horario') || t.includes('marcar'))) return 'booking_link';
  if (t.includes('link') || t.includes('pagamento') || t.includes('pagar') || t.includes('pix') || t.includes('cartao')) return 'payment';
  if (t.includes('club') || t.includes('assinatura') || t.includes('assinar') || t.includes('plano') || t.includes('mensalidade')) return 'club';
  if (t.includes('abre') || t.includes('fecha') || t.includes('funciona') || t.includes('funcionamento') || t.includes('aberto') || t.includes('que horas')) return 'hours';
  // Agendamento antes da saudacao: audio longo comeca com "fala meu
  // brother... oxe" e pede horario no meio — a intencao e agendar.
  if (t.includes('agendar') || t.includes('agendamento') || t.includes('marcar') || t.includes('horario') || t.includes('reservar') || t.includes('vaga') || t.includes('encaixe') || t.includes('desenrolar') || t.includes('tem como') || t.includes('da pra') || /\btem (algum )?horario\b/.test(t)) return 'booking';
  if (t.includes('cafe') || t.includes('espresso') || t.includes('cappuccino') || t.includes('coado') || t.includes('prensa')) return 'coffee';
  if (t.includes('preco') || t.includes('valor') || t.includes('quanto') || t.includes('tabela') || t.includes('custa') || t.includes('ta quanto') || t.includes('sai por quanto')) return 'prices';
  if (t.includes('onde') || t.includes('endereco') || t.includes('local') || t.includes('fica') || t.includes('como chego') || t.includes('localizacao')) return 'location';
  if (t.includes('servico') || t.includes('servicos') || t.includes('o que voce') || t.includes('o que voces')) return 'services';
  if (t.includes('obrigad') || t.includes('valeu')) return 'thanks';
  if (/\b(oi|ola|bom dia|boa tarde|boa noite|eai|e ai|opa|salve|oxe|oxente|meu rei|patrao|meu brother|beleza)\b/.test(t)) return 'greeting';
  if (t.includes('humano') || t.includes('atendente') || t.includes('falar com')) return 'human';
  return 'unknown';
}

// ---------- hook opcional de LLM (só se houver chave) ----------
// Compatível com API OpenAI. Desativado por padrão: sem OPENAI_API_KEY,
// o agente responde só com as regras abaixo.
async function maybeLLM(text, client) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const base = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const known = client?.name ? ` O cliente se chama ${client.name}${client.lastService ? ` e costuma fazer ${client.lastService}` : ''}.` : '';
  const system = `Você é o atendimento da ${knowledge.barbershop.name}, em ${knowledge.barbershop.city}, respondendo no WhatsApp.${known} Fale como gente: pt-BR informal e educado, frases curtas, sem texto de robô, sem listas longas se não precisar. Use SOMENTE estes dados: serviços ${JSON.stringify(knowledge.services)}; café ${JSON.stringify(knowledge.coffee)}; Club ${JSON.stringify(knowledge.club)}; endereço ${knowledge.barbershop.address}; horários ${knowledge.barbershop.hours}; pagamento: ${knowledge.barbershop.payment_methods.join(' e ')}. Nunca invente preços, horários ou disponibilidade. Nunca diga que é humano. Para agendar, peça serviço, dia e horário preferidos e diga que o horário já fica confirmado na hora, sem aguardar confirmação manual. Para assinar o Club, peça o plano e o nome e diga que o Rodrigo manda o link de pagamento. Se não souber, diga que o Rodrigo resolve pessoalmente.`;
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: text }], temperature: 0.7, max_tokens: 300 }),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data.choices?.[0]?.message?.content?.trim() || null;
  } catch (_) {
    return null;
  }
}

// ---------- máquina de estados ----------
function getSession(sender) {
  const sessions = store.load('sessions.json', {});
  return sessions[sender] || { state: 'idle', data: {} };
}
function saveSession(sender, session) {
  const sessions = store.load('sessions.json', {});
  sessions[sender] = session;
  store.save('sessions.json', sessions);
}
function resetSession(sender) {
  saveSession(sender, { state: 'idle', data: {} });
}

// Desde 2026-12-29 o agendamento online nasce CONFIRMADO no app
// (confirmação automática, sem o Rodrigo confirmar na mão). Quando o
// agente cria, ele mesmo já avisa o cliente na resposta — então marca
// o dedupe de status pra notificação do trigger do banco
// (POST /appointment-status) não repetir a mesma confirmação.
// Cancelamento pelo Rodrigo continua avisando normalmente.
function suppressConfirmationNotice(appointmentId) {
  if (!appointmentId) return;
  const sent = store.load('status-notifications.json', {});
  sent[`${appointmentId}:confirmado`] = new Date().toISOString();
  store.save('status-notifications.json', sent);
}

// Fecha o agendamento: cria direto no app da barbearia (agenda.js),
// já confirmado. Se o banco recusar
// (horário ocupado, fechado, regra do Club), explica e pede outro
// horário, mantendo o fluxo aberto. Em dry-run/teste, só registra local.
async function finishBooking(sender, data, customerName) {
  const b = { ...data, name: customerName, from: sender, type: 'agendamento', createdAt: new Date().toISOString() };
  let result = null;
  try {
    result = await agenda.createAppointment({
      serviceLabel: b.service,
      dayText: b.day,
      time: b.time,
      customerName,
      customerWhatsapp: sender,
      forceAvulso: Boolean(data.avulso),
    });
  } catch (e) {
    console.error('[agenda] erro ao agendar:', e);
    result = { ok: false, error: 'Não consegui acessar a agenda agora. Tenta de novo em instantes.' };
  }

  if (result && !result.ok) {
    const closedDay = /fechada|fora do funcionamento|plano Club|créditos|7 dias/i.test(result.error || '');
    saveSession(sender, {
      state: closedDay ? 'booking_day' : 'booking_time',
      data: { service: b.service, ...(closedDay ? {} : { day: b.day }) },
    });
    return `${result.error}\n\nMe diz ${closedDay ? 'outro dia' : 'outro horário'} que eu tento de novo — ou escolhe direto pelo link: ${BOOKING_LINK}`;
  }

  if (result && result.ok) {
    // A resposta abaixo já confirma pro cliente; suprime o aviso
    // duplicado que o trigger do banco mandaria via /appointment-status.
    suppressConfirmationNotice(result.id);
    b.appointmentId = result.id;
    b.dateISO = result.dateISO;
    b.professional = result.professionalName;
    b.usedClub = result.usedClub;
  }
  store.append('bookings.json', b);
  saveClient(sender, { name: customerName, lastService: b.service, lastBooking: `${b.day} ${b.time}` });
  resetSession(sender);

  const when = result?.dateISO ? `${agenda.formatDateBR(result.dateISO)} às ${b.time}` : `${b.day} às ${b.time}`;
  const clubNote = result?.usedClub ? ' Reservado com 1 crédito do seu Club Justini.' : '';
  if (result?.ok) {
    return pick([
      `Pronto, ${firstName(customerName)}! Seu horário já está confirmado ✅ ${b.service.toLowerCase()}, ${when}, na Barbearia Sr. Justini (Praia do Poço).${clubNote} Te esperamos! Se precisar remarcar, chama por aqui ou abre: ${BOOKING_LINK}`,
      `Fechado, ${firstName(customerName)}: ${b.service.toLowerCase()}, ${when} — confirmado ✅ já entrou na agenda da barbearia.${clubNote} Te esperamos! Link da agenda: ${BOOKING_LINK}`,
    ]);
  }
  return pick([
    `Pronto, ${firstName(customerName)}! Pedido registrado: ${b.service}, ${b.day} às ${b.time}. ${knowledge.booking.confirm_message} Se preferir, agenda direto pelo link: ${BOOKING_LINK}`,
    `Anotado, ${firstName(customerName)}: ${b.service.toLowerCase()}, ${b.day} às ${b.time}. ${knowledge.booking.confirm_message} Link da agenda: ${BOOKING_LINK}`,
  ]);
}

// Avanca o fluxo de agendamento pedindo SO o que falta. Audio longo
// costuma trazer dia/horario/nome de uma vez, sem o servico — nada
// do que o cliente ja disse pode ser descartado.
async function advanceBooking(sender, session, client) {
  const d = session.data;
  if (!d.service) {
    session.state = 'booking_service';
    saveSession(sender, session);
    const parts = [];
    if (d.day) parts.push(d.day);
    if (d.time) parts.push(`às ${d.time}`);
    const heard = parts.length ? `Entendi: ${parts.join(' ')}. ` : '';
    return `${heard}Só falta o serviço: corte (R$ 60), barba (R$ 60), combo cabelo e barba (R$ 95), sobrancelhas (R$ 30) ou selagem (R$ 150)?`;
  }
  if (!d.day) {
    session.state = 'booking_day';
    saveSession(sender, session);
    return pick([`Beleza, ${d.service.toLowerCase()}. Pra qual dia?`, `${d.service}, anotado. Qual dia fica bom pra você?`]);
  }
  if (!d.time) {
    session.state = 'booking_time';
    saveSession(sender, session);
    const dayLabel = d.day.charAt(0).toUpperCase() + d.day.slice(1);
    return pick([`${dayLabel}, certo. Qual horário você prefere?`, `${dayLabel} anotado. Qual horário fica bom?`]);
  }
  const name = d.name || client?.name;
  if (name) return finishBooking(sender, d, name);
  session.state = 'booking_name';
  saveSession(sender, session);
  return `Anotado: ${d.service.toLowerCase()}, ${d.day} às ${d.time}. Só falta seu nome pra registrar.`;
}

async function handleMessage(sender, text) {
  const session = getSession(sender);
  const t = norm(text);
  const client = getClient(sender);
  const nome = client?.name ? firstName(client.name) : null;

  // Registra a conversa (memória do cliente).
  saveClient(sender, { conversations: (client?.conversations || 0) + 1, lastMessage: text.slice(0, 200) });

  // --- assinante vencido escolhendo: Club (valor atualizado) ou avulso ---
  if (session.state === 'club_renewal_choice') {
    const pending = session.data.pending || {};
    const wantsClub = /\b(club|voltar|renovar|renovacao|assinatura|assinar|atualizado)\b/.test(t)
      || (session.data.planPrice && t.includes(String(session.data.planPrice)));
    const wantsAvulso = /\b(avulso|agendar|marcar|corte|barba|combo)\b/.test(t) && !wantsClub;
    if (wantsClub) {
      const plan = knowledge.club.plans.find((p) => p.id === session.data.planId)
        || extractClubPlan(text);
      if (!plan) {
        session.state = 'club_plan';
        session.data = { renewalExpired: true };
        saveSession(sender, session);
        return `Bora! ${clubText()}\n\nQual plano você quer?`;
      }
      // Lead interno pro Rodrigo mandar o link certo (valor atualizado);
      // a marcação do lote fica só no registro, nunca na msg ao cliente.
      const leadData = {
        plan: plan.name, planPrice: plan.price,
        renewalExpired: true, linkBatch: '2o lote (valor atualizado)',
      };
      if (nome) {
        const lead = { ...leadData, name: client.name, from: sender, type: 'club', createdAt: new Date().toISOString() };
        store.append('club-leads.json', lead);
        saveClient(sender, { clubInterest: plan.name });
        resetSession(sender);
        return `Fechado, ${nome}! Você volta pro Club no plano ${plan.name} — ${money(plan.price)}/mês. O Rodrigo vai te mandar o link de pagamento por aqui.`;
      }
      session.state = 'club_name';
      session.data = leadData;
      saveSession(sender, session);
      return `${plan.name} — ${money(plan.price)}/mês. Me diz seu nome pra registrar.`;
    }
    if (wantsAvulso) {
      const svc = extractService(text)
        || knowledge.services.find((s) => s.label === pending.service);
      const day = extractDay(text) || pending.day;
      const time = extractTime(text) || pending.time;
      if (svc && day && time) {
        if (nome) return finishBooking(sender, { service: svc.label, day, time, avulso: true }, client.name);
        session.state = 'booking_name';
        session.data = { service: svc.label, day, time, avulso: true };
        saveSession(sender, session);
        return `Anotado avulso: ${svc.label.toLowerCase()}, ${day} às ${time}. Só falta seu nome pra registrar.`;
      }
      if (svc) {
        session.state = 'booking_day';
        session.data = { service: svc.label, avulso: true };
        saveSession(sender, session);
        return `Beleza, ${svc.label.toLowerCase()} avulso. Pra qual dia?`;
      }
      session.state = 'booking_service';
      session.data = { avulso: true };
      saveSession(sender, session);
      return 'Fechado, avulso. Qual serviço você quer? Corte (R$ 60), barba (R$ 60), combo cabelo e barba (R$ 95), sobrancelhas (R$ 30) ou selagem (R$ 150).';
    }
    return 'Me diz só isso: quer voltar pro Club pelo valor atualizado ou prefere agendar avulso?';
  }

  // --- fluxo de agendamento em andamento ---
  if (session.state.startsWith('booking_')) {
    if (session.state === 'booking_service') {
      let svc = extractService(text);
      if (!svc) {
        const byPrice = extractServicesByPrice(text);
        if (byPrice.length === 1) svc = byPrice[0];
        else if (byPrice.length > 1) {
          return `O de ${money(byPrice[0].price)} pode ser ${byPrice.map((s) => s.label.toLowerCase()).join(' ou ')}. Qual dos dois você quer?`;
        }
      }
      // Atualiza dia/horario/nome que vierem junto na mesma mensagem.
      session.data.day = extractDay(text) || session.data.day;
      session.data.time = extractTime(text) || session.data.time;
      session.data.name = extractName(text) || session.data.name;
      if (!svc) return pick([
        'Qual serviço você quer? Corte (R$ 60), barba (R$ 60), combo cabelo e barba (R$ 95), sobrancelhas (R$ 30) ou selagem (R$ 150).',
        'Me diz o serviço: corte R$ 60, barba R$ 60, combo R$ 95, sobrancelhas R$ 30 ou selagem R$ 150.',
      ]);
      session.data.service = svc.label;
      return advanceBooking(sender, session, client);
    }
    if (session.state === 'booking_day') {
      const day = extractDay(text);
      if (!day) return 'Não entendi o dia. Pode ser hoje, amanhã, ou um dia da semana (ex: quinta).';
      session.data.day = day;
      session.data.time = extractTime(text) || session.data.time;
      session.data.name = extractName(text) || session.data.name;
      return advanceBooking(sender, session, client);
    }
    if (session.state === 'booking_time') {
      const time = extractTime(text);
      if (!time) return 'Não entendi o horário. Me diz assim, por exemplo: 10h ou 14:30.';
      session.data.time = time;
      session.data.name = extractName(text) || session.data.name;
      return advanceBooking(sender, session, client);
    }
    if (session.state === 'booking_name') {
      return finishBooking(sender, session.data, text.trim());
    }
  }

  // --- fluxo de assinatura do Club em andamento ---
  if (session.state.startsWith('club_')) {
    if (session.state === 'club_plan') {
      const plan = extractClubPlan(text);
      if (!plan) {
        return `Qual plano você quer?\n${clubText()}\n\nMe diz o valor ou o nome do plano.`;
      }
      session.data.plan = plan.name;
      session.data.planPrice = plan.price;
      if (session.data.renewalExpired) {
        session.data.linkBatch = '2o lote (valor atualizado)';
      }
      if (nome) {
        const lead = { ...session.data, name: client.name, from: sender, type: 'club', createdAt: new Date().toISOString() };
        store.append('club-leads.json', lead);
        saveClient(sender, { clubInterest: plan.name });
        resetSession(sender);
        return `Fechado, ${nome}! Interesse no plano ${plan.name} (R$ ${plan.price}/mês) registrado. O Rodrigo vai te mandar o link de pagamento por aqui.`;
      }
      session.state = 'club_name';
      saveSession(sender, session);
      return pick([
        `Ótima escolha: ${plan.name} — R$ ${plan.price}/mês. Qual é o seu nome?`,
        `${plan.name}, R$ ${plan.price}/mês. Me diz seu nome pra registrar.`,
      ]);
    }
    if (session.state === 'club_name') {
      session.data.name = text.trim();
      const lead = { ...session.data, from: sender, type: 'club', createdAt: new Date().toISOString() };
      store.append('club-leads.json', lead);
      saveClient(sender, { name: lead.name, clubInterest: lead.plan });
      resetSession(sender);
      return `Fechado, ${firstName(lead.name)}! Seu interesse no plano ${lead.plan} (R$ ${lead.planPrice}/mês) foi registrado. O Rodrigo vai te mandar o link de pagamento por aqui.`;
    }
  }

  // --- intenções (fora de fluxo) ---
  const intent = detectIntent(text);

  // Assinante vencido sem renovar: responde direto com a regra antes
  // de qualquer fluxo de Club/agendamento (sem oferecer crédito vencido).
  if (intent === 'club' || intent === 'booking') {
    let club = null;
    try { club = await clubChecker(sender); } catch (_) { club = null; }
    if (club?.is_subscriber && club.renewal_status === 'vencido_nao_renovado') {
      const plan = equivalentCurrentPlan(club);
      const svc = extractService(text);
      saveSession(sender, {
        state: 'club_renewal_choice',
        data: {
          planId: plan?.id || null,
          planPrice: plan?.price || null,
          cycleEnd: club.cycle_end || null,
          pending: {
            service: svc?.label || null,
            day: extractDay(text),
            time: extractTime(text),
          },
        },
      });
      return expiredRenewalText(club, nome);
    }
  }

  if (intent === 'clarify') {
    return pick([
      'Entendi sim! Só me confirma o serviço que você quer — corte, barba, combo, sobrancelhas ou selagem — e o dia e horário, que eu já deixo agendado.',
      'Ouvi sim, meu rei. Me diz o serviço e quando você quer vir, que eu registro na hora.',
    ]);
  }
  if (intent === 'greeting') {
    if (nome) {
      const usual = client.lastService ? ` Vai de ${client.lastService.toLowerCase()} de novo?` : '';
      return pick([
        `${timeGreeting()}, ${nome}! Que bom te ver por aqui.${usual} Ou precisa de outra coisa?`,
        `E aí, ${nome}! ${timeGreeting()}.${usual} Me diz o que você precisa.`,
      ]);
    }
    return pick([
      `${timeGreeting()}! Aqui é o atendimento da Barbearia Sr. Justini. Quer agendar um horário, saber os preços ou conhecer o Club Justini?`,
      `Opa, ${timeGreeting().toLowerCase()}! Barbearia Sr. Justini por aqui. Posso te passar os preços, falar do Club ou já agendar. O que você precisa?`,
    ]);
  }
  if (intent === 'booking') {
    const svc = extractService(text);
    const day = extractDay(text);
    const time = extractTime(text);
    const saidName = extractName(text);
    if (svc || day || time) {
      session.data = {
        ...(svc ? { service: svc.label } : {}),
        ...(day ? { day } : {}),
        ...(time ? { time } : {}),
        ...(saidName ? { name: saidName } : {}),
      };
      return advanceBooking(sender, session, client);
    }
    if (client?.lastService) {
      const usual = knowledge.services.find((s) => s.label === client.lastService);
      if (usual) {
        session.data = { service: usual.label };
        session.state = 'booking_day';
        saveSession(sender, session);
        return `Claro${nome ? `, ${nome}` : ''}! Vai de ${usual.label.toLowerCase()} de novo (${money(usual.price)})? Se for outro serviço, me diz. E pra qual dia?`;
      }
    }
    session.state = 'booking_service';
    session.data = {};
    saveSession(sender, session);
    return `Claro! Eu agendo pra você por aqui mesmo. Qual serviço você quer? Corte (R$ 60), barba (R$ 60), combo cabelo e barba (R$ 95), sobrancelhas (R$ 30) ou selagem (R$ 150).\n\nSe preferir escolher sozinho, o link da agenda é: ${BOOKING_LINK}`;
  }
  if (intent === 'booking_link') {
    return `Aqui está o link pra agendar direto na agenda da barbearia: ${BOOKING_LINK}\n\nSe preferir, eu agendo pra você por aqui mesmo — é só me dizer o serviço, o dia e o horário.`;
  }
  if (intent === 'prices') {
    const svc = extractService(text);
    if (svc) return pick([
      `O ${svc.label.toLowerCase()} sai por ${money(svc.price)}. Quer que eu já agende?`,
      `${svc.label}: ${money(svc.price)}. Quer marcar um horário?`,
    ]);
    return `Nossos valores:\n${servicesText()}\n\nQuer agendar algum?`;
  }
  if (intent === 'coffee') return `Nosso café:\n${coffeeText()}\n\nPassa aqui pra tomar um enquanto espera.`;
  if (intent === 'services') return `Aqui na Sr. Justini a gente faz:\n${servicesText()}\n\nE tem café fresquinho pra acompanhar. Quer agendar?`;
  if (intent === 'club') {
    if (/\b(quero assinar|assinar|quero o club|quero entrar)\b/.test(t)) {
      session.state = 'club_plan';
      session.data = {};
      saveSession(sender, session);
      return `Bora${nome ? `, ${nome}` : ''}! ${clubText()}\n\nQual plano você quer?`;
    }
    return `${clubText()}\n\nQuer assinar? Me diz qual plano que eu já registro seu interesse e o Rodrigo te manda o link de pagamento.`;
  }
  if (intent === 'payment') {
    return pick([
      'O pagamento é por cartão ou Pix. Quem manda o link de pagamento é o Rodrigo, pessoalmente, por aqui mesmo.',
      'Aceitamos cartão e Pix. O link de pagamento o Rodrigo te manda pessoalmente por aqui, tá?',
    ]);
  }
  if (intent === 'cancel') {
    return 'Cancelamento e remarcação o Rodrigo resolve pessoalmente. Já avisei ele aqui — pode deixar sua mensagem que ele te responde.';
  }
  if (intent === 'location') {
    return pick([
      `A gente fica na ${knowledge.barbershop.address}. Como chegar: ${knowledge.barbershop.google_maps}\n\nSe quiser, já agendo seu horário por aqui mesmo.`,
      `Estamos na ${knowledge.barbershop.address} — Praia do Poço, Cabedelo. Mapa: ${knowledge.barbershop.google_maps}`,
    ]);
  }
  if (intent === 'hours') {
    return `${knowledge.barbershop.hours}\n\nQuer agendar? Me diz o serviço e o dia que eu registro pra você.`;
  }
  if (intent === 'human') {
    return 'Claro, o Rodrigo atende pessoalmente por aqui também. Pode deixar sua mensagem que ele te responde.';
  }
  if (intent === 'thanks') return pick(['Por nada! Precisando, é só chamar.', 'Imagina! Qualquer coisa, chama aqui.']);

  // --- fallback: tenta o LLM (se configurado), senão a resposta padrão ---
  const llmReply = await maybeLLM(text, client);
  if (llmReply) return llmReply;
  // Nao entendeu: confirma curto em vez de responder errado ou
  // empurrar pro Rodrigo de primeira (audio transcrito imperfeito).
  return pick([
    'Oxe, não peguei bem. Você quer agendar um horário, saber um preço ou falar do Club Justini?',
    'Me ajuda aí: é pra agendar, saber preço ou conhecer o Club? Me diz que eu desenrolo.',
  ]);
}

module.exports = { handleMessage, detectIntent, extractService, extractDay, extractTime, extractClubPlan, extractName, knowledge, getSession, saveSession, resetSession, equivalentCurrentPlan, expiredRenewalText, _setClubChecker, suppressConfirmationNotice };
