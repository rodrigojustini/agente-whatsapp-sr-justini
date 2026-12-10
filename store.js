// Armazenamento simples em arquivos JSON (sem banco de dados).
// - sessions.json: estado da conversa de cada cliente (máquina de estados)
// - bookings.json: pedidos de agendamento (para o Rodrigo confirmar)
// - club-leads.json: interessados no Club Justini (para o Rodrigo mandar o link)
// - outbox.json: mensagens que o agente "enviou" em modo dry-run (sem token da Meta)
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, 'data');

function ensureDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function filePath(name) {
  ensureDir();
  return path.join(DATA_DIR, name);
}

function load(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath(name), 'utf8'));
  } catch (_) {
    return fallback;
  }
}

function save(name, data) {
  fs.writeFileSync(filePath(name), JSON.stringify(data, null, 2), 'utf8');
}

function append(name, item) {
  const list = load(name, []);
  list.push(item);
  save(name, list);
  return list;
}

module.exports = { load, save, append, DATA_DIR };
