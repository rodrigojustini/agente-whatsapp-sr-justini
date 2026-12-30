// Leitura e conferência de comprovante Pix (2026-12-30).
// A imagem é lida por modelo de visão da Groq com a MESMA chave já
// usada na transcrição (TRANSCRIBE_API_KEY) — custo novo zero.
// Regra do Rodrigo: nunca confirmar no escuro. Só confirma quando
// valor + chave/destinatário + data recente batem com o esperado.
const PIX_KEY = 'srjustinibarbearia2020@gmail.com';

const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

// Extrai campos de um texto de comprovante (OCR/visão ou fixture).
function parseReceiptText(text) {
  const t = String(text || '');
  const out = { amount: null, date: null, key: null, payer: null, recipient: null };
  const valor = t.match(/r\$\s*([\d.]+,\d{2})/i) || t.match(/valor[:\s]*([\d.]+,\d{2})/i);
  if (valor) out.amount = Number(valor[1].replace(/\./g, '').replace(',', '.'));
  const data = t.match(/(\d{2})\/(\d{2})\/(\d{4})(?:[^\d]+(\d{2}):(\d{2}))?/);
  if (data) {
    out.date = `${data[3]}-${data[2]}-${data[1]}${data[4] ? `T${data[4]}:${data[5]}:00-03:00` : 'T12:00:00-03:00'}`;
  }
  const email = t.match(/[\w.+-]+@[\w-]+\.[\w.]+/);
  if (email) out.key = email[0].toLowerCase();
  const pagador = t.match(/(?:pagador|de|nome do pagador)[:\s]+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ ]{2,60})/i);
  if (pagador) out.payer = pagador[1].trim();
  const destino = t.match(/(?:destinat[aá]rio|recebedor|para|favorecido)[:\s]+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ ]{2,60})/i);
  if (destino) out.recipient = destino[1].trim();
  if (/justini/i.test(t)) out.recipient = out.recipient || 'Sr. Justini';
  return out;
}

// Confere o comprovante contra o esperado. Retorna { ok, reasons[] }.
function matchReceipt(receipt, expected, now = Date.now()) {
  const reasons = [];
  if (!receipt || receipt.amount == null) reasons.push('valor não lido');
  else if (Math.abs(receipt.amount - expected.amount) > 0.009) {
    reasons.push(`valor R$ ${receipt.amount.toFixed(2)} difere do esperado R$ ${Number(expected.amount).toFixed(2)}`);
  }
  const keyOk = receipt?.key === PIX_KEY;
  const recipientOk = /justini/i.test(receipt?.recipient || '');
  if (!keyOk && !recipientOk) reasons.push('chave/destinatário não é o da barbearia');
  if (!receipt?.date) reasons.push('data não lida');
  else {
    const when = new Date(receipt.date).getTime();
    if (Number.isNaN(when) || when > now + 3600000 || now - when > 7 * 86400000) {
      reasons.push('data do comprovante não é recente');
    }
  }
  return { ok: reasons.length === 0, reasons };
}

// Lê a imagem do comprovante via Groq (visão). Retorna receipt ou null.
async function readReceiptImage(buf, mimeType) {
  const key = process.env.TRANSCRIBE_API_KEY || process.env.OPENAI_API_KEY;
  if (!key || !buf?.length) return null;
  const base = process.env.TRANSCRIBE_BASE_URL || process.env.OPENAI_BASE_URL || 'https://api.groq.com/openai/v1';
  const model = process.env.VISION_MODEL || 'meta-llama/llama-4-scout-17b-16e-instruct';
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0,
        messages: [{
          role: 'user',
          content: [
            {
              type: 'text',
              text: 'Isto é um comprovante de Pix brasileiro. Extraia e responda SOMENTE um JSON: {"amount": numero ou null, "date": "dd/mm/aaaa hh:mm" ou null, "key": "chave pix do destinatario ou null", "payer": "nome de quem pagou ou null", "recipient": "nome de quem recebeu ou null"}. Se não for comprovante Pix, responda {"amount":null}.',
            },
            { type: 'image_url', image_url: { url: `data:${mimeType || 'image/jpeg'};base64,${buf.toString('base64')}` } },
          ],
        }],
      }),
    });
    if (!res.ok) {
      console.error('[pix] visão erro:', res.status, (await res.text().catch(() => '')).slice(0, 300));
      return null;
    }
    const data = await res.json();
    const content = data.choices?.[0]?.message?.content || '';
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return null;
    const parsed = JSON.parse(jsonMatch[0]);
    // Normaliza data dd/mm/aaaa hh:mm -> ISO
    if (parsed.date && /^\d{2}\/\d{2}\/\d{4}/.test(parsed.date)) {
      const d = parsed.date.match(/(\d{2})\/(\d{2})\/(\d{4})(?:\s+(\d{2}):(\d{2}))?/);
      parsed.date = `${d[3]}-${d[2]}-${d[1]}T${d[4] || '12'}:${d[5] || '00'}:00-03:00`;
    }
    if (parsed.key) parsed.key = String(parsed.key).toLowerCase();
    return parsed;
  } catch (e) {
    console.error('[pix] visão erro:', e.message);
    return null;
  }
}

module.exports = { PIX_KEY, parseReceiptText, matchReceipt, readReceiptImage };
