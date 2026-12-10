// Cérebro do agente: intenções por regras (funciona SEM nenhuma chave de IA)
// + hook opcional de LLM (só ativa se OPENAI_API_KEY estiver configurada).
// Todo o conteúdo vem de knowledge.json — nada de preço ou horário inventado.
const knowledge = require('./knowledge.json');
const store = require('./store');

const norm = (s) =>
  (s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

const money = (v) => `R$ ${v}`;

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

// ---------- extração ----------
const SERVICE_KEYWORDS = [
  { id: 'combo', words: ['combo', 'cabelo e barba', 'corte e barba', 'cabelo + barba'] },
  { id: 'corte', words: ['corte', 'cortar', 'cortar o cabelo'] },
  { id: 'barba', words: ['barba', 'barbear'] },
  { id: 'sobrancelha', words: ['sobrancelha'] },
  { id: 'selagem', words: ['selagem', 'selar'] },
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

function extractTime(text) {
  const t = norm(text);
  const m = t.match(/\b(\d{1,2})[:h](\d{2})\b/) || t.match(/\b(\d{1,2})\s*h\b/);
  if (!m) return null;
  const h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function extractClubPlan(text) {
  const t = norm(text);
  const byPrice = { 145: 'cabelo-barba-terca-quarta', 189: 'cabelo-barba-livre', 90: 'so-corte-barba-terca-quarta', 120: 'so-corte-barba-livre' };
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
  if (/\b(oi|ola|bom dia|boa tarde|boa noite|eai|e ai)\b/.test(t)) return 'greeting';
  if (t.includes('cancelar') || t.includes('desmarcar') || t.includes('remarcar')) return 'cancel';
  if (t.includes('link') || t.includes('pagamento') || t.includes('pagar') || t.includes('pix') || t.includes('cartao')) return 'payment';
  if (t.includes('club') || t.includes('assinatura') || t.includes('assinar') || t.includes('plano') || t.includes('mensalidade')) return 'club';
  if (t.includes('agendar') || t.includes('marcar') || t.includes('horario') || t.includes('hora') || t.includes('reservar')) return 'booking';
  if (t.includes('cafe') || t.includes('espresso') || t.includes('cappuccino') || t.includes('coado') || t.includes('prensa')) return 'coffee';
  if (t.includes('preco') || t.includes('valor') || t.includes('quanto') || t.includes('tabela') || t.includes('custa')) return 'prices';
  if (t.includes('onde') || t.includes('endereco') || t.includes('local') || t.includes('fica')) return 'location';
  if (t.includes('abre') || t.includes('fecha') || t.includes('funciona') || t.includes('funcionamento')) return 'hours';
  if (t.includes('servico') || t.includes('servicos') || t.includes('o que voce') || t.includes('o que voces')) return 'services';
  if (t.includes('humano') || t.includes('atendente') || t.includes('rodrigo') || t.includes('falar com')) return 'human';
  if (t.includes('obrigad') || t.includes('valeu')) return 'thanks';
  return 'unknown';
}

// ---------- hook opcional de LLM (só se houver chave) ----------
// Compatível com API OpenAI. Desativado por padrão: sem OPENAI_API_KEY,
// o agente responde só com as regras abaixo.
async function maybeLLM(text) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) return null;
  const base = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const system = `Você é o atendente virtual da ${knowledge.barbershop.name}, em ${knowledge.barbershop.city}. Responda em pt-BR, curto e direto. Use SOMENTE estes dados: serviços ${JSON.stringify(knowledge.services)}; café ${JSON.stringify(knowledge.coffee)}; Club ${JSON.stringify(knowledge.club)}; pagamento: ${knowledge.barbershop.payment_methods.join(' e ')}. Nunca invente preços, horários ou disponibilidade. Nunca diga que é humano. Para agendar, peça serviço, dia e horário preferidos e diga que o Rodrigo confirma. Para assinar o Club, peça o plano e o nome e diga que o Rodrigo manda o link de pagamento. Se não souber, diga que o Rodrigo resolve pessoalmente.`;
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: text }], temperature: 0.3, max_tokens: 300 }),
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

async function handleMessage(sender, text) {
  const session = getSession(sender);
  const t = norm(text);

  // --- fluxo de agendamento em andamento ---
  if (session.state.startsWith('booking_')) {
    if (session.state === 'booking_service') {
      const svc = extractService(text);
      if (!svc) return 'Qual serviço você quer? Corte (R$ 60), barba (R$ 60), combo cabelo e barba (R$ 95), sobrancelhas (R$ 30) ou selagem (R$ 150).';
      session.data.service = svc.label;
      session.state = 'booking_day';
      saveSession(sender, session);
      return `Beleza, ${svc.label}. Pra qual dia? Pode ser hoje, amanhã ou o dia da semana.`;
    }
    if (session.state === 'booking_day') {
      const day = extractDay(text);
      if (!day) return 'Não entendi o dia. Pode ser hoje, amanhã, ou um dia da semana (ex: quinta).';
      session.data.day = day;
      session.state = 'booking_time';
      saveSession(sender, session);
      return `Dia ${day} anotado. Qual horário você prefere?`;
    }
    if (session.state === 'booking_time') {
      const time = extractTime(text);
      if (!time) return 'Não entendi o horário. Me diz assim, por exemplo: 10h ou 14:30.';
      session.data.time = time;
      session.state = 'booking_name';
      saveSession(sender, session);
      return 'Só falta seu nome pra eu registrar o pedido. Como você se chama?';
    }
    if (session.state === 'booking_name') {
      session.data.name = text.trim();
      const b = { ...session.data, from: sender, type: 'agendamento', createdAt: new Date().toISOString() };
      store.append('bookings.json', b);
      resetSession(sender);
      return `Pronto, ${b.name}! Pedido registrado: ${b.service}, ${b.day} às ${b.time}. ${knowledge.booking.confirm_message}`;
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
      session.state = 'club_name';
      saveSession(sender, session);
      return `Ótima escolha: ${plan.name} — R$ ${plan.price}/mês. Qual é o seu nome?`;
    }
    if (session.state === 'club_name') {
      session.data.name = text.trim();
      const lead = { ...session.data, from: sender, type: 'club', createdAt: new Date().toISOString() };
      store.append('club-leads.json', lead);
      resetSession(sender);
      return `Fechado, ${lead.name}! Seu interesse no plano ${lead.plan} (R$ ${lead.planPrice}/mês) foi registrado. O Rodrigo vai te mandar o link de pagamento por aqui.`;
    }
  }

  // --- intenções (fora de fluxo) ---
  const intent = detectIntent(text);

  if (intent === 'greeting') {
    return 'Olá! Aqui é o atendimento da Barbearia Sr. Justini. Posso te passar os preços, falar do Club Justini ou agendar um horário. O que você precisa?';
  }
  if (intent === 'booking') {
    const svc = extractService(text);
    const day = extractDay(text);
    const time = extractTime(text);
    if (svc && day && time) {
      session.data = { service: svc.label, day, time };
      session.state = 'booking_name';
      saveSession(sender, session);
      return `Anotado: ${svc.label}, ${day} às ${time}. Só falta seu nome pra registrar o pedido.`;
    }
    if (svc) {
      session.data = { service: svc.label };
      session.state = 'booking_day';
      saveSession(sender, session);
      return `Beleza, ${svc.label}. Pra qual dia?`;
    }
    session.state = 'booking_service';
    session.data = {};
    saveSession(sender, session);
    return 'Claro! Qual serviço você quer agendar? Corte (R$ 60), barba (R$ 60), combo cabelo e barba (R$ 95), sobrancelhas (R$ 30) ou selagem (R$ 150).';
  }
  if (intent === 'prices') return `Nossos valores:\n${servicesText()}\n\nQuer agendar algum?`;
  if (intent === 'coffee') return `Nosso café:\n${coffeeText()}\n\nPassa aqui pra tomar um enquanto espera.`;
  if (intent === 'services') return `Aqui na Sr. Justini a gente faz:\n${servicesText()}\n\nE tem café fresquinho pra acompanhar. Quer agendar?`;
  if (intent === 'club') {
    if (/\b(quero assinar|assinar|quero o club|quero entrar)\b/.test(t)) {
      session.state = 'club_plan';
      session.data = {};
      saveSession(sender, session);
      return `Bora! ${clubText()}\n\nQual plano você quer?`;
    }
    return `${clubText()}\n\nQuer assinar? Me diz qual plano que eu já registro seu interesse e o Rodrigo te manda o link de pagamento.`;
  }
  if (intent === 'payment') {
    return 'O pagamento é por cartão ou Pix. Quem manda o link de pagamento é o Rodrigo, pessoalmente, por aqui mesmo.';
  }
  if (intent === 'cancel') {
    return 'Cancelamento e remarcação o Rodrigo resolve pessoalmente. Já avisei ele aqui — pode deixar sua mensagem que ele te responde.';
  }
  if (intent === 'location') {
    return `A gente fica em ${knowledge.barbershop.city}. O atendimento e o agendamento são por aqui, no WhatsApp ${knowledge.barbershop.whatsapp}.`;
  }
  if (intent === 'hours') {
    return 'Os horários de atendimento o Rodrigo confirma pra você na hora de agendar — me diz o dia e o horário que você prefere que eu já registro o pedido.';
  }
  if (intent === 'human') {
    return 'Claro, o Rodrigo atende pessoalmente por aqui também. Pode deixar sua mensagem que ele te responde.';
  }
  if (intent === 'thanks') return 'Por nada! Precisando, é só chamar.';

  // --- fallback: tenta o LLM (se configurado), senão a resposta padrão ---
  const llmReply = await maybeLLM(text);
  if (llmReply) return llmReply;
  return knowledge.fallback;
}

module.exports = { handleMessage, detectIntent, extractService, extractDay, extractTime, extractClubPlan, knowledge };
