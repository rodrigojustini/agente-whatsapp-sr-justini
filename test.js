// Testes locais do agente — sem chamar a Meta, sem número real.
// Sobe o servidor em modo dry-run (sem WHATSAPP_TOKEN) e simula o webhook.
const fs = require('fs');
const path = require('path');
// Definir o token ANTES de carregar o servidor (ele lê as envs no load).
process.env.WHATSAPP_VERIFY_TOKEN = 'test-token';
const { server } = require('./server');
const store = require('./store');

const PORT = 3456;
const BASE = `http://127.0.0.1:${PORT}`;

let passed = 0;
let failed = 0;
function check(name, ok, detail = '') {
  if (ok) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FALHA ${name} ${detail}`); }
}

// Simula uma mensagem de WhatsApp chegando pelo webhook da Meta.
async function sendMsg(from, text) {
  const res = await fetch(`${BASE}/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from, type: 'text', text: { body: text } }] } }] }] }),
  });
  if (res.status !== 200) throw new Error(`webhook retornou ${res.status}`);
  await new Promise((r) => setTimeout(r, 100)); // dá tempo do processamento
  const outbox = store.load('outbox.json', []);
  return outbox[outbox.length - 1]?.body || '';
}

async function run() {
  // Limpa os dados de testes anteriores.
  for (const f of ['sessions.json', 'bookings.json', 'club-leads.json', 'outbox.json', 'clients.json', 'status-notifications.json', 'guard.json', 'pix-attempts.json']) {
    try { fs.unlinkSync(path.join(store.DATA_DIR, f)); } catch (_) {}
  }

  await new Promise((resolve) => server.listen(PORT, resolve));
  console.log('Testes do agente Sr. Justini (dry-run):\n');

  // 1. Saúde
  const health = await (await fetch(`${BASE}/`)).json();
  check('GET / responde ok', health.ok === true);

  // 2. Verificação do webhook — token certo
  const okVerify = await fetch(`${BASE}/webhook?hub.mode=subscribe&hub.verify_token=test-token&hub.challenge=DESAFIO123`);
  check('webhook: token certo devolve o challenge', okVerify.status === 200 && (await okVerify.text()) === 'DESAFIO123');

  // 3. Verificação do webhook — token errado
  const badVerify = await fetch(`${BASE}/webhook?hub.mode=subscribe&hub.verify_token=errado&hub.challenge=X`);
  check('webhook: token errado devolve 403', badVerify.status === 403);

  // 4. Preços
  const r1 = await sendMsg('5583999990001', 'Quanto custa o corte?');
  check('preço do corte = R$ 60', r1.includes('R$ 60'), `resposta: ${r1}`);
  const r2 = await sendMsg('5583999990001', 'Qual o valor do combo?');
  check('preço do combo = R$ 95', r2.includes('R$ 95'), `resposta: ${r2}`);

  // 5. Café
  const r3 = await sendMsg('5583999990001', 'Quanto é o café coado?');
  check('café coado = R$ 16', r3.includes('R$ 16'), `resposta: ${r3}`);
  const r4 = await sendMsg('5583999990001', 'Vocês têm cappuccino de buteco?');
  check('cappuccino de buteco = R$ 10', r4.includes('R$ 10'), `resposta: ${r4}`);

  // 6. Fluxo de agendamento (vários turnos)
  const b1 = await sendMsg('5583999990002', 'Quero agendar');
  check('agendar: pede o serviço', /qual servi/i.test(b1));
  const b2 = await sendMsg('5583999990002', 'corte');
  check('agendar: pede o dia', /dia/i.test(b2));
  const b3 = await sendMsg('5583999990002', 'amanhã');
  check('agendar: pede o horário', /hor[aá]rio/i.test(b3));
  const b4 = await sendMsg('5583999990002', '10h');
  check('agendar: pede o nome', /nome/i.test(b4));
  const b5 = await sendMsg('5583999990002', 'João');
  check('agendar: já nasce confirmado, sem aguardar Rodrigo', /João/.test(b5) && /confirmado/i.test(b5) && !/Rodrigo vai confirmar|aguard/i.test(b5), `resposta: ${b5}`);
  const bookings = store.load('bookings.json', []);
  check('agendamento registrado em bookings.json', bookings.length === 1 && bookings[0].service === 'Corte' && bookings[0].day === 'amanhã' && bookings[0].time === '10:00');

  // 7. Agendamento direto numa só mensagem
  await sendMsg('5583999990003', 'Quero marcar barba sexta às 14:30');
  const b6 = await sendMsg('5583999990003', 'Maria');
  check('agendamento direto: registra barba/sexta/14:30', store.load('bookings.json', []).length === 2 && /Maria/.test(b6));

  // 8. Club: valores
  const c1 = await sendMsg('5583999990004', 'Quanto é o plano do Club?');
  check('Club: mostra R$ 165 e R$ 209', c1.includes('R$ 165') && c1.includes('R$ 209'), `resposta: ${c1}`);
  check('Club: mostra R$ 110 e R$ 140', c1.includes('R$ 110') && c1.includes('R$ 140'));
  check('Club: mostra regra dos 4 créditos', c1.includes('4 créditos'));
  check('Club: nunca fala a palavra lote, só valores atuais', !/lote|esgotado/i.test(c1), `resposta: ${c1}`);

  // 9. Fluxo de assinatura do Club
  const c2 = await sendMsg('5583999990004', 'Quero assinar');
  check('assinar: pede o plano', /qual plano/i.test(c2));
  const c3 = await sendMsg('5583999990004', 'o de 209');
  check('assinar: pede o nome', /nome/i.test(c3));
  const c4 = await sendMsg('5583999990004', 'Carlos');
  check('assinar: confirma e diz que Rodrigo manda o link', /Carlos/.test(c4) && /Rodrigo vai te mandar o link/i.test(c4), `resposta: ${c4}`);
  const leads = store.load('club-leads.json', []);
  check('lead do Club registrado', leads.length === 1 && leads[0].plan.includes('Livre') && leads[0].planPrice === 209);

  // 10. Agente NUNCA manda link de pagamento sozinho
  const outbox = store.load('outbox.json', []);
  const hasLink = outbox.some((m) => /asaas/i.test(m.body) || /link de pagamento é|pague aqui|checkout/i.test(m.body));
  check('nenhuma resposta contém link de pagamento', !hasLink);
  const p1 = await sendMsg('5583999990005', 'Me manda o link de pagamento');
  check('pedido de link: responde que o Rodrigo manda', /Rodrigo/i.test(p1));

  // 11. Cancelamento vai para o Rodrigo
  const p2 = await sendMsg('5583999990005', 'Quero cancelar meu horário');
  check('cancelar: encaminha para o Rodrigo', /Rodrigo/i.test(p2));

  // 12. Pergunta fora do escopo → fallback honesto
  const p3 = await sendMsg('5583999990005', 'Vocês vendem moto?');
  check('fora do escopo: pede confirmacao curta sem inventar', /agendar|preço|Club/i.test(p3) && !/moto/i.test(p3.replace('Vocês vendem moto?','')));

  // 13. Não afirma ser humano
  const allReplies = outbox.map((m) => m.body).join('\n');
  check('nenhuma resposta afirma ser humano', !/sou (um )?humano|eu sou o rodrigo/i.test(allReplies));

  // 14. Endpoint de resumo para o Rodrigo
  const summary = await (await fetch(`${BASE}/bookings`)).json();
  check('GET /bookings lista agendamentos e leads', summary.agendamentos.length === 2 && summary.club_leads.length === 1);

  // 15. Localização com endereço + mapa
  const loc = await sendMsg('5583999990006', 'Onde vocês ficam?');
  check('localização: endereço e mapa', /Carolino Cardoso, 248/.test(loc) && /maps\.app\.goo\.gl/.test(loc), `resposta: ${loc}`);

  // 16. Horários reais
  const hrs = await sendMsg('5583999990006', 'Que horas vocês abrem?');
  check('horários: terça a sexta 9h-18h, sábado 8h-16h', /Terça a sexta/.test(hrs) && /Sábado/.test(hrs), `resposta: ${hrs}`);

  // 17. Memória por cliente: João (0002) volta e é chamado pelo nome
  const back = await sendMsg('5583999990002', 'Oi');
  check('cliente conhecido: cumprimenta pelo nome', /João/.test(back), `resposta: ${back}`);
  const again = await sendMsg('5583999990002', 'Quero agendar de novo');
  check('cliente conhecido: sugere o serviço de sempre', /corte/i.test(again), `resposta: ${again}`);

  // 18. Áudio sem chave de transcrição: pede por escrito (não fica mudo)
  const audioRes = await fetch(`${BASE}/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entry: [{ changes: [{ value: { messages: [{ from: '5583999990007', type: 'audio', audio: { id: 'midia-teste' } }] } }] }] }),
  });
  await new Promise((r) => setTimeout(r, 150));
  const outbox2 = store.load('outbox.json', []);
  const audioReply = outbox2[outbox2.length - 1]?.body || '';
  check('áudio sem transcrição: pede por escrito', audioRes.status === 200 && /por escrito/i.test(audioReply), `resposta: ${audioReply}`);

  // 19. Print real do Rodrigo: cliente responde só "60" e a frase final não repete "anotado"
  await sendMsg('5583999990008', 'Quero agendar');
  const priceReply = await sendMsg('5583999990008', '60');
  check('valor ambíguo 60: pergunta corte ou barba', /corte ou barba/i.test(priceReply), `resposta: ${priceReply}`);
  await sendMsg('5583999990008', 'Corte');
  const dayReply = await sendMsg('5583999990008', 'Amanhã');
  check('dia natural: não fala "Dia amanhã"', !/Dia amanhã/i.test(dayReply) && /Amanhã/.test(dayReply), `resposta: ${dayReply}`);
  await sendMsg('5583999990008', '14h');
  const finalReply = await sendMsg('5583999990008', 'Regis');
  check('confirmação sem repetir anotado', !/Anotado.*Anotado/i.test(finalReply) && /Regis/.test(finalReply), `resposta: ${finalReply}`);
  check('confirmação manda link da agenda', finalReply.includes('barbeariasrjustini.com.br'), `resposta: ${finalReply}`);

  // 20. Link de agendamento + conversão de dia pra data real
  const linkReply = await sendMsg('5583999990009', 'Me manda o link pra agendar');
  check('link de agendamento enviado', linkReply.includes('https://barbeariasrjustini.com.br/'), `resposta: ${linkReply}`);
  const agenda = require('./agenda');
  const hojeISO = agenda.resolveDate('hoje');
  const amanhaISO = agenda.resolveDate('amanhã');
  check('resolveDate hoje/amanhã', /^\d{4}-\d{2}-\d{2}$/.test(hojeISO) && amanhaISO > hojeISO, `${hojeISO} ${amanhaISO}`);
  check('resolveDate dia da semana e dd/mm', /^\d{4}-\d{2}-\d{2}$/.test(agenda.resolveDate('quinta')) && /^\d{4}-\d{2}-\d{2}$/.test(agenda.resolveDate('31/12')));

  // 21. Retry de rede: queda transitória não deixa cliente sem resposta
  const { fetchWithRetry } = require('./net');
  let tries = 0;
  const flaky = async () => {
    tries++;
    if (tries < 3) throw new TypeError('terminated');
    return { status: 200, ok: true };
  };
  const retried = await fetchWithRetry('https://exemplo.invalid', {}, { fetchImpl: flaky });
  check('fetchWithRetry tenta de novo após queda', retried.status === 200 && tries === 3);
  let tries4xx = 0;
  const authFail = async () => { tries4xx++; return { status: 401, ok: false }; };
  const noRetry = await fetchWithRetry('https://exemplo.invalid', {}, { fetchImpl: authFail });
  check('fetchWithRetry não repete erro 4xx', noRetry.status === 401 && tries4xx === 1);

  // 22. Painel: sem login do dono, não envia nada
  const panelNoAuth = await fetch(`${BASE}/panel/send`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ to: '5583999990001', type: 'text', body: 'oi' }),
  });
  check('painel sem login = 401', panelNoAuth.status === 401, `status ${panelNoAuth.status}`);
  const panelBadToken = await fetch(`${BASE}/panel/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-falso' },
    body: JSON.stringify({ to: '5583999990001', type: 'text', body: 'oi' }),
  });
  check('painel token falso = 401', panelBadToken.status === 401, `status ${panelBadToken.status}`);
  const panelCors = await fetch(`${BASE}/panel/send`, {
    method: 'OPTIONS', headers: { Origin: 'https://barbeariasrjustini.com.br' },
  });
  check('painel CORS libera o site', panelCors.headers.get('access-control-allow-origin') === 'https://barbeariasrjustini.com.br');
  const panelCorsBad = await fetch(`${BASE}/panel/send`, {
    method: 'OPTIONS', headers: { Origin: 'https://site-malicioso.example' },
  });
  check('painel CORS bloqueia origem estranha', !panelCorsBad.headers.get('access-control-allow-origin'));

  // 23. Regra de renovação (2026-12-29): vencido sem renovar
  const brain = require('./brain');
  const clubStates = {
    '5583999990010': { is_subscriber: true, renewal_status: 'vencido_nao_renovado', plan_kind: 'livre', plan_name: '1º lote — Cabelo + Barba Livre', cycle_end: '2027-01-03', credits_remaining: 0 },
    '5583999990011': { is_subscriber: true, renewal_status: 'vencido_nao_renovado', plan_kind: 'terca_quarta', plan_name: '1º lote — Só Corte Terça e Quarta', cycle_end: '2027-01-01', credits_remaining: 0 },
    '5583999990012': { is_subscriber: true, renewal_status: 'em_dia', plan_kind: 'livre', plan_name: '1º lote — Cabelo + Barba Livre', cycle_end: '2027-01-18', credits_remaining: 3 },
    '5583999990013': { is_subscriber: true, renewal_status: 'em_dia', awaiting_first_use: true, plan_kind: 'terca_quarta', plan_name: '1º lote — Cabelo + Barba Terça e Quarta', cycle_end: null, credits_remaining: 4 },
  };
  brain._setClubChecker(async (sender) => clubStates[sender] || { is_subscriber: false, renewal_status: null });

  const v1 = await sendMsg('5583999990010', 'E meu Club, como fica?');
  check('vencido: avisa vencimento 03/01 e valor atualizado 209', /venceu dia 03\/01/.test(v1) && v1.includes('R$ 209'), `resposta: ${v1}`);
  check('vencido: oferece avulso e nunca fala lote', /avulso/i.test(v1) && v1.includes('R$ 95') && !/lote/i.test(v1), `resposta: ${v1}`);
  const v2 = await sendMsg('5583999990010', 'Quero voltar pro Club');
  check('vencido volta ao Club: pede nome no plano atualizado', /209/.test(v2) && /nome/i.test(v2) && !/lote/i.test(v2), `resposta: ${v2}`);
  const v3 = await sendMsg('5583999990010', 'Isac');
  const leads2 = store.load('club-leads.json', []);
  const renewalLead = leads2[leads2.length - 1];
  check('lead de retorno indica valor atualizado p/ link certo', /Isac/.test(v3) && renewalLead.planPrice === 209 && renewalLead.renewalExpired === true && /2o lote/.test(renewalLead.linkBatch), JSON.stringify(renewalLead));

  const v4 = await sendMsg('5583999990011', 'Quero agendar corte amanhã às 14h');
  check('vencido agendando: intercepta com regra (plano equivalente 110)', /venceu dia 01\/01/.test(v4) && v4.includes('R$ 110') && !/lote/i.test(v4), `resposta: ${v4}`);
  const v5 = await sendMsg('5583999990011', 'avulso');
  check('vencido escolhe avulso: segue agendamento', /avulso/i.test(v5) && /nome/i.test(v5), `resposta: ${v5}`);
  await sendMsg('5583999990011', 'Darlan');
  const bookings2 = store.load('bookings.json', []);
  check('agendamento avulso registrado sem crédito', bookings2[bookings2.length - 1].avulso === true && bookings2[bookings2.length - 1].service === 'Corte');

  const e1 = await sendMsg('5583999990012', 'Quanto é o plano do Club?');
  check('em dia: Club normal, sem aviso de vencimento', e1.includes('R$ 209') && !/venceu/i.test(e1) && !/lote/i.test(e1), `resposta: ${e1}`);
  const e2 = await sendMsg('5583999990013', 'Quero agendar um corte');
  check('aguardando primeiro uso: agendamento normal, sem vencimento', /dia/i.test(e2) && !/venceu/i.test(e2), `resposta: ${e2}`);
  const e3 = await sendMsg('5583999990014', 'Quanto é o plano do Club?');
  check('não assinante: Club normal com regra de renovação nos termos', e3.includes('R$ 165') && /renovando no dia do vencimento/i.test(e3) && !/lote/i.test(e3), `resposta: ${e3}`);
  brain._setClubChecker(async () => null);

  // Confirmação automática (2026-12-29): agente que cria já confirma na
  // conversa e marca o dedupe, pra notificação do trigger não duplicar.
  brain.suppressConfirmationNotice('appt-teste-123');
  const notifs = store.load('status-notifications.json', {});
  check('dedupe: confirmação do agente suprime aviso do trigger', Boolean(notifs['appt-teste-123:confirmado']));
  check('dedupe: cancelamento continua livre pra avisar', !notifs['appt-teste-123:cancelado']);

  // Áudios reais de 2026-12-30 que o agente nao entendeu (transcricao
  // estava boa; o cerebro caia em saudacao/fallback). Regressao:
  const a1 = await sendMsg('5583999990021', 'Fala, meu brother, beleza, eu gostaria de agendar um horário contigo, pode ser amanhã às 16 horas. Aí, se tu puder, meu irmão, por favor, visse. Eita, oxe, eu vi aqui que tu só atende de meio dia, até meio dia. Pode marcar de meio dia pra mim, por favor? Rodrigo, meu nome.');
  check('audio longo: entende agendar amanha meio-dia (correcao vence 16h) e pede so o servico', /Entendi: amanhã às 12:00/.test(a1) && /serviço/i.test(a1), `resposta: ${a1}`);
  const a2 = await sendMsg('5583999990021', 'combo');
  check('audio longo: servico dito depois fecha com dia/hora/nome ja ditos', /confirmado|registrado|Anotado/i.test(a2) && /12:00/.test(a2), `resposta: ${a2}`);
  const a3 = await sendMsg('5583999990022', 'Tu entendesse o que eu falei no áudio aí?');
  check('clarify: entendesse nao cai no fallback', /Entendi sim|Ouvi sim/.test(a3), `resposta: ${a3}`);
  const a4 = await sendMsg('5583999990023', 'Oxe, quer dizer que você não entende o que eu escrevi por cima, não? Por favor, veja aí, meu rei.');
  check('clarify: oxe+meu rei nao vira saudacao generica', /Entendi sim|Ouvi sim/.test(a4), `resposta: ${a4}`);
  const a5 = await sendMsg('5583999990024', 'Meu rei me diga hoje tem horário');
  check('hoje tem horario: guarda o dia e pede servico', /Entendi: hoje/.test(a5) && /serviço/i.test(a5), `resposta: ${a5}`);
  const a6 = await sendMsg('5583999990024', 'corte às 4 da tarde, meu nome é Carlos');
  check('servico+4 da tarde+nome fecha agendamento hoje 16:00', /16:00/.test(a6), `resposta: ${a6}`);
  const a7 = await sendMsg('5583999990025', 'oxe meu rei, quanto é a sombrancelha?');
  check('variante transcricao sombrancelha = R$ 30', a7.includes('R$ 30'), `resposta: ${a7}`);

  // Travas + comprovante Pix (2026-12-30)
  const guard = require('./guard');
  const pix = require('./pix');
  check('trava grupo: @g.us detectado', guard.isGroupMessage({}, { from: '120363@g.us', type: 'text' }));
  check('trava grupo: group_id detectado', guard.isGroupMessage({}, { from: '5583', group_id: '123', type: 'audio' }));
  check('trava grupo: participant detectado', guard.isGroupMessage({}, { from: '5583', participant: '55831', type: 'image' }));
  check('trava grupo: individual nao e grupo', !guard.isGroupMessage({}, { from: '5583999990001', type: 'text' }));
  check('trava bot: menu automatico detectado', guard.botTextSignal('Mensagem automática: digite 1 para agendar, 2 para preços'));
  check('trava bot: assistente virtual detectado', guard.botTextSignal('Olá, sou um assistente virtual. Escolha uma opção'));
  check('trava bot: cliente humano nao dispara', !guard.botTextSignal('oxe meu rei, tem horário amanhã?'));
  const burstFrom = '5583999990099';
  let burstBot = false;
  for (let i = 0; i < 10; i++) burstBot = guard.assessBot(burstFrom, 'oi ' + i, 1000000 + i * 100).bot;
  check('trava bot: rajada 10 em 10s dispara', burstBot);
  const humanFrom = '5583999990098';
  const humanOk = !guard.assessBot(humanFrom, 'oi', 2000000).bot
    && !guard.assessBot(humanFrom, 'quero cortar amanhã', 2005000).bot;
  check('trava bot: humano 2 mensagens nao dispara', humanOk);

  const hoje = new Date(Date.now() - 3 * 3600000);
  const dd = String(hoje.getUTCDate()).padStart(2, '0');
  const mm = String(hoje.getUTCMonth() + 1).padStart(2, '0');
  const receiptText = `Comprovante Pix Valor R$ 95,00 Data ${dd}/${mm}/${hoje.getUTCFullYear()} 10:30 `
    + 'Destinatário Barbearia Sr Justini Chave srjustinibarbearia2020@gmail.com Pagador Carlos Silva';
  const receipt = pix.parseReceiptText(receiptText);
  check('pix: parse valor/chave/data', receipt.amount === 95 && receipt.key === pix.PIX_KEY && !!receipt.date,
    JSON.stringify(receipt));
  check('pix: comprovante batendo confirma', pix.matchReceipt(receipt, { amount: 95 }).ok);
  check('pix: valor errado nao confirma', !pix.matchReceipt(receipt, { amount: 60 }).ok);
  const wrongKey = { ...receipt, key: 'outra@chave.com', recipient: 'Outra Loja' };
  check('pix: chave errada nao confirma', !pix.matchReceipt(wrongKey, { amount: 95 }).ok);
  const old = { ...receipt, date: '2020-01-01T10:00:00-03:00' };
  check('pix: comprovante antigo nao confirma', !pix.matchReceipt(old, { amount: 95 }).ok);
  check('pix: ilegivel nao confirma', !pix.matchReceipt({ amount: null }, { amount: 95 }).ok);


  // Regressão 2026-12-31: payload realista da Meta (texto simples de
  // cliente) tem que responder; reentrega do mesmo wamid, não duplica.
  const metaPayload = {
    object: 'whatsapp_business_account',
    entry: [{
      id: '1206000218698136',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '15556490159', phone_number_id: '1575947045598011' },
          contacts: [{ profile: { name: 'Rodrigo justini' }, wa_id: '5583999990077' }],
          messages: [{
            from: '5583999990077', id: 'wamid.REGRESSAO-31-12',
            timestamp: '1798712640', type: 'text',
            text: { body: 'Funcionando até que horas hoje' },
          }],
        },
      }],
    }],
  };
  const beforeOut = store.load('outbox.json', []).length;
  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${BASE}/webhook`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(metaPayload),
    });
    check(`webhook real Meta: 200 (entrega ${i + 1})`, res.status === 200);
    await new Promise((r) => setTimeout(r, 150));
  }
  const newOut = store.load('outbox.json', []).slice(beforeOut);
  check('webhook real Meta: respondeu horario 1x so (dedupe wamid)',
    newOut.length === 1 && /9h às 18h/.test(newOut[0]?.body || ''),
    `saidas: ${JSON.stringify(newOut)}`);

  console.log(`\nResultado: ${passed} passaram, ${failed} falharam.`);
  server.close();
  process.exit(failed ? 1 : 0);
}

run().catch((e) => { console.error(e); server.close(); process.exit(1); });
