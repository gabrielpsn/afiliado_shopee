// Envio e leitura de mensagens pela Bot API do Telegram.
//
// Mora em `scripts/` porque faz rede. Duas regras valem para tudo aqui:
//
//   - A URL da API contém o token. Nenhum erro, log ou exceção carrega a URL:
//     o repositório é público e o log do Actions também.
//   - Sem webhook. As respostas do Gabriel são lidas com `getUpdates`, que
//     guarda as mensagens por até 24 horas; por isso `publicar` roda todo dia.

const API = 'https://api.telegram.org'

export class ErroTelegram extends Error {
  constructor(metodo, descricao, codigo) {
    super(`Telegram ${metodo}: ${descricao}`)
    this.codigo = codigo
  }
}

function dormir(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

/**
 * Cliente com o token fechado dentro. `fetchImpl` é injetável para teste.
 * Limite de taxa (429) espera o `retry_after` que o próprio Telegram manda.
 */
export function criarTelegram(token, { fetchImpl = fetch, tentativas = 3 } = {}) {
  if (!token) throw new Error('falta TELEGRAM_BOT_TOKEN')

  async function chamar(metodo, parametros = {}) {
    for (let tentativa = 1; ; tentativa++) {
      let corpo
      try {
        const r = await fetchImpl(`${API}/bot${token}/${metodo}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parametros),
        })
        corpo = await r.json().catch(() => ({ ok: false, description: `HTTP ${r.status}` }))
      } catch {
        // A mensagem do erro de rede pode trazer a URL; ela não sai daqui.
        if (tentativa >= tentativas) throw new ErroTelegram(metodo, 'falha de rede')
        await dormir(1000 * tentativa)
        continue
      }

      if (corpo.ok) return corpo.result
      const espera = corpo.parameters?.retry_after
      if (corpo.error_code === 429 && espera && tentativa < tentativas) {
        await dormir((espera + 1) * 1000)
        continue
      }
      throw new ErroTelegram(metodo, corpo.description ?? 'erro desconhecido', corpo.error_code)
    }
  }

  return {
    /** Texto puro, sem `parse_mode`: nome de produto com `*` ou `_` não quebra o envio. */
    async texto(chatId, texto) {
      const m = await chamar('sendMessage', { chat_id: chatId, text: texto, link_preview_options: { is_disabled: true } })
      return m.message_id
    },

    /**
     * Foto com legenda. Se o Telegram não conseguir baixar a foto da Shopee,
     * cai para texto com o link de preview ligado — o anúncio sai, sem a foto
     * grande, em vez de não sair.
     */
    async foto(chatId, url, legenda) {
      try {
        const m = await chamar('sendPhoto', { chat_id: chatId, photo: url, caption: legenda })
        return m.message_id
      } catch (erro) {
        if (!(erro instanceof ErroTelegram) || erro.codigo !== 400) throw erro
        const m = await chamar('sendMessage', { chat_id: chatId, text: legenda })
        return m.message_id
      }
    },

    /** Atualizações pendentes, sem confirmar a leitura. */
    async atualizacoes() {
      return chamar('getUpdates', { timeout: 0, allowed_updates: ['message'] })
    },

    /**
     * Confirma a leitura até `offset - 1`. Só depois do commit da decisão:
     * confirmar antes e cair no meio perderia o "aprovar" do Gabriel.
     */
    async confirmar(offset) {
      if (offset === null || offset === undefined) return
      await chamar('getUpdates', { offset, limit: 1, timeout: 0 })
    },
  }
}
