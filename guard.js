// Travas de segurança do agente (2026-12-30, pedido do Rodrigo):
// 1) Grupo de WhatsApp: nunca responder, nem texto, nem áudio, nem arquivo.
// 2) Outro robô/agente de IA: detectar conversa automática, pausar e
//    avisar no painel. Arquivo/áudio só de cliente humano individual.
const store = require('./store');

const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Qualquer sinal de grupo no webhook = grupo. A Cloud API oficial nem
// entrega grupo, mas se um dia entregar (ou vier de outro canal), a
// trava já está posta antes de transcrever/baixar qualquer coisa.
function isGroupMessage(value, msg) {
  if (!msg) return false;
  const from = String(msg.from || '');
  if (from.endsWith('@g.us')) return true;
  if (msg.group_id || msg.groupId || value?.group_id || value?.groupId) return true;
  if (msg.participant || msg.author) return true; // remetente dentro de grupo
  const chatType = norm(msg.chat_type || value?.chat_type || '');
  if (chatType.includes('group') || chatType.includes('grupo')) return true;
  if (msg.context?.group_id || msg.referral?.group_id) return true;
  return false;
}

// Texto típico de menu/atendimento automático de outro bot.
const BOT_PATTERNS = [
  /mensagem automatica/, /atendimento automatico/, /resposta automatica/,
  /sou (um|uma) (assistente|robo|bot)/, /assistente virtual/,
  /digite (o numero|a opcao|[0-9])/, /escolha (uma|a) opcao/,
  /menu (principal|de opcoes)/, /nao responda (a )?esta mensagem/,
  /este (numero|canal) nao recebe/, /horario de atendimento.*digite/,
  /para falar com (um atendente|o suporte),? digite/,
  /protocolo (de atendimento )?(n|numero)/,
];

function botTextSignal(text) {
  const t = norm(text);
  return BOT_PATTERNS.some((re) => re.test(t));
}

// Estado por conversa (arquivo local; some em deploy, tudo bem — a
// pausa de verdade fica no Supabase via agent_pause_conversation).
let memoryState = null;
function loadState() {
  if (!memoryState) memoryState = store.load('guard.json', {});
  return memoryState;
}
function saveState(s) { memoryState = s; } // memória; pausa real fica no Supabase

// Avalia uma mensagem recebida. Retorna { bot:true, reason } quando a
// conversa parece automática: rajada, repetição idêntica ou texto de bot.
// Humano mandando 2-3 mensagens seguidas NÃO dispara.
function assessBot(from, text, now = Date.now()) {
  const state = loadState();
  const entry = state[from] || { hits: [] };
  entry.hits = entry.hits.filter((h) => now - h.at < 120000);
  entry.hits.push({ at: now, text: norm(text).slice(0, 200) });
  state[from] = entry;
  saveState(state);

  if (text && botTextSignal(text)) {
    return { bot: true, reason: 'texto padrão de atendimento automático de outro robô' };
  }
  const last10s = entry.hits.filter((h) => now - h.at < 10000);
  if (last10s.length >= 10) {
    return { bot: true, reason: 'rajada de mensagens (10+ em 10 segundos)' };
  }
  if (text) {
    const same = norm(text).length >= 15
      ? entry.hits.filter((h) => h.text === norm(text) && now - h.at < 60000) : [];
    if (same.length >= 3) {
      return { bot: true, reason: 'mesma mensagem repetida 3x em 1 minuto (loop)' };
    }
  }
  return { bot: false };
}

module.exports = { isGroupMessage, botTextSignal, assessBot };
