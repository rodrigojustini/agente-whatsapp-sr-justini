# Agente de WhatsApp — Barbearia Sr. Justini (v1)

Agente de atendimento para o WhatsApp da Barbearia Sr. Justini (Cabedelo/PB),
usando a **API oficial do WhatsApp Business (Cloud API)** da Meta.

## O que a v1 faz

1. **Atendimento** — responde dúvidas com os dados reais da barbearia:
   preços dos serviços, café, Club Justini, localização e pagamento.
2. **Agendamento** — recolhe serviço, dia e horário preferidos e o nome do
   cliente, cria direto no app da barbearia e já avisa que está
   **confirmado** (confirmação automática desde 2026-12-29, sem o Rodrigo
   confirmar na mão). **Não inventa horários livres**: quem valida é o banco.
3. **Venda do Club Justini** — explica os planos com valores e regras reais,
   qualifica o interesse e recolhe nome + plano. **Não envia link de
   pagamento**: o Rodrigo manda o link (Asaas) pessoalmente.
4. **Aviso ao Rodrigo** — agendamentos e interessados no Club ficam salvos
   em `data/bookings.json` e `data/club-leads.json`, e podem ser vistos no
   endpoint local `GET /bookings`. Nada é enviado para fora sozinho.

## Como funciona

- **Regras primeiro:** o agente responde por palavras-chave a partir de
  `knowledge.json` (preços, café, Club, agendamento). Funciona **sem
  nenhuma chave de IA**.
- **LLM opcional:** se `OPENAI_API_KEY` estiver configurada, perguntas fora
  das regras podem ser respondidas por um modelo compatível com a API da
  OpenAI — sempre limitado aos dados de `knowledge.json`. Sem a chave, o
  agente usa a resposta padrão ("o Rodrigo resolve pessoalmente").
- **Sem dependências externas:** só Node.js 18+ (módulos nativos).

## Dados reais usados (knowledge.json)

| Item | Valor |
|---|---|
| Corte | R$ 60 |
| Barba | R$ 60 |
| Combo cabelo e barba | R$ 95 |
| Sobrancelhas | R$ 30 |
| Selagem | R$ 150 |
| Espresso | R$ 9 |
| Prensa francesa | R$ 14 |
| Coado | R$ 16 |
| Cappuccino | R$ 14 |
| Cappuccino de buteco | R$ 10 |
| Club — Cabelo + Barba Terça & Quarta | R$ 145/mês |
| Club — Cabelo + Barba Livre | R$ 189/mês |
| Club — Só corte ou só barba Terça & Quarta | R$ 90/mês |
| Club — Só corte ou só barba Livre | R$ 120/mês |

Regras do Club: 4 créditos por mês, mínimo de 7 dias entre as visitas.
Pagamento: cartão ou Pix. WhatsApp: (83) 99830-7516.

> Para mudar um preço, edite `knowledge.json` — nunca edite o código.

## Rodar localmente

```bash
cp .env.example .env   # edite com seus tokens quando for ligar de verdade
node server.js          # sobe na porta 3000
```

Sem tokens, o servidor roda em **dry-run**: as respostas vão para
`data/outbox.json` em vez de irem para a Meta.

## Testar

```bash
node test.js
```

O teste sobe o servidor numa porta de teste e simula o webhook da Meta:
verificação do webhook (token certo/errado), perguntas de preço e café,
fluxo completo de agendamento, fluxo de assinatura do Club, pedido de link
de pagamento (o agente nunca manda), cancelamento e fallback. Tudo sem
chamar a Meta e sem número real.

## Colocar no ar — passo a passo

### 1. Criar o app no Meta for Developers

1. Acesse [developers.facebook.com](https://developers.facebook.com) com a
   conta do Meta Business da barbearia.
2. **Meus aplicativos → Criar aplicativo → Outro → Negócios**.
3. No painel do app, adicione o produto **WhatsApp**.
4. Em **WhatsApp → Configuração da API**, anote:
   - **ID do número de telefone** → `PHONE_NUMBER_ID`
   - Gere um **token de acesso temporário** (para testar) ou um **token
     permanente** (token de usuário do sistema, recomendado para produção)
     → `WHATSAPP_TOKEN`
5. Crie um **token de verificação** (qualquer frase secreta, ex.:
   `sr-justini-2026`) → `WHATSAPP_VERIFY_TOKEN`.

### 2. Hospedar o servidor

Opções simples e baratas (plano gratuito disponível):

- **Render** (recomendado): crie um Web Service a partir deste repositório,
  comando de início `node server.js`, e cadastre as variáveis de ambiente
  (`WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_TOKEN`, `PHONE_NUMBER_ID`).
- **Railway**: mesmo fluxo — novo projeto a partir do repositório, variáveis
  de ambiente no painel, deploy automático.

O servidor precisa de uma **URL pública HTTPS** (a Meta só aceita HTTPS).

### 3. Configurar o webhook na Meta

Em **WhatsApp → Configuração → Webhook**:

- **URL de retorno:** `https://SEU-DOMINIO/webhook`
- **Token de verificação:** o mesmo `WHATSAPP_VERIFY_TOKEN`
- Clique em **Verificar e salvar**.
- Em **Campos do webhook**, assine **`messages`** (é o que entrega as
  mensagens recebidas).

### 4. Testar com um número real

1. No painel da Meta, adicione o seu número como **destinatário de teste**
   (enquanto o app não for aprovado, só números de teste recebem mensagens).
2. Envie "Oi" para o número da barbearia no WhatsApp e veja a resposta.
3. Confira os pedidos em `GET https://SEU-DOMINIO/bookings`.

## Testar o webhook com curl

```bash
# Verificação (a Meta faz isso ao salvar o webhook)
curl "http://localhost:3000/webhook?hub.mode=subscribe&hub.verify_token=SEU_TOKEN&hub.challenge=123"

# Simular uma mensagem recebida
curl -X POST http://localhost:3000/webhook \
  -H "Content-Type: application/json" \
  -d '{"entry":[{"changes":[{"value":{"messages":[{"from":"5583999990001","type":"text","text":{"body":"Quanto custa o corte?"}}]}}]}]}'

# Ver agendamentos e leads do Club
curl http://localhost:3000/bookings
```

## O que ainda falta do Rodrigo para ir ao ar

1. **Acesso ao Meta Business** da barbearia (para criar o app e gerar os
   tokens acima).
2. **Decidir sobre o número (83) 99830-7516:** ele continua no aplicativo
   do WhatsApp no celular, ou passa a ser **só da API**? Um número não pode
   ficar nos dois ao mesmo tempo: ao migrar para a Cloud API, o app no
   celular para de receber as mensagens desse número. Alternativa: usar um
   segundo número só para o agente.
3. **Confirmar os preços e as regras** em `knowledge.json` (estão como o
   Rodrigo passou em 10/12/2026).
4. **Aprovação do app na Meta** (para falar com qualquer cliente, não só
   números de teste) — o processo pede dados da empresa e pode levar dias.
5. **Opcional:** chave da OpenAI (`OPENAI_API_KEY`) se quiser respostas de
   IA generativa além das regras. Sem ela, o agente já funciona.

## Estrutura

```
server.js        servidor HTTP + webhook + envio à Meta
brain.js         intenções por regras + fluxos (agendamento e Club) + hook LLM
knowledge.json   todos os dados reais (preços, café, Club)
store.js         arquivos JSON locais (sessões, agendamentos, leads, outbox)
test.js          testes automatizados (dry-run, sem Meta)
data/            gerado em execução (não versionar)
```

## Painel de conversas (2026-12-28)
- Env nova no Render: `AGENT_PANEL_SECRET` (segredo gerado; no Supabase fica só o hash em `agent_config`). Sem ela, o agente responde normal mas não grava conversas nem respeita pausa.
- Tabelas `agent_conversations`/`agent_messages` no Supabase justini-controle (RLS só do dono; SQL em `sql/supabase-painel-conversas-agente.sql` do repo da barbearia).
- Painel: aba "Conversas" na Área da barbearia (só dono). Rodrigo responde texto/áudio (MP3 convertido no navegador) via `POST /panel/send` (autenticação = access_token Supabase de perfil dono) e pausa/reativa o agente por conversa.
