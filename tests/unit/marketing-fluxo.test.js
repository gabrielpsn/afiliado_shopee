import { describe, it, expect } from 'vitest'

import { executarRascunhar, executarPublicar, reconferir, AJUDA } from '../../scripts/marketing.js'
import { criarTelegram, ErroTelegram } from '../../scripts/telegram-cliente.js'
import { idsDoProduto } from '../../src/engine/shopee-api.js'

// Fluxo inteiro com Telegram, API da Shopee e gravação de mentira. `eventos`
// guarda a ordem: é ela que impede post duplicado e "aprovar" perdido.

const HOJE = '2026-12-22'
const AGORA = '2026-12-22T15:00:00.000Z'
const DONO = '111'
const CANAL = '-100555'

const produto = (n, extra = {}) => ({
  slug: `produto-${n}`,
  nome: `Produto ${n} Bluetooth`,
  preco: 100 + n,
  categoria: ['eletronicos', 'beleza', 'pet', 'fitness', 'automotivo'][n - 1],
  imagens: [`https://cf.shopee.com.br/file/${n}`],
  urlPublica: `https://shopee.com.br/product/9/${1000 + n}`,
  itemId: String(1000 + n),
  loja: 'Loja X',
  vendas: '1mil+',
  atualizadoEm: '2026-12-07',
  ...extra,
})

const PRODUTOS = [1, 2, 3, 4, 5].map((n) => produto(n))
const CANDIDATOS = PRODUTOS.map((p, i) => ({ produto: p, comissaoPct: 10, comissaoReais: p.preco / 10, pontos: 100 - i }))

/** API falsa: link curto por canal e conferência de preço configurável. */
function apiFalsa({ precos = {}, fora = [], transitorio = [] } = {}) {
  let n = 0
  return async (payload) => {
    const query = JSON.parse(payload).query
    if (query.startsWith('mutation')) {
      const origem = query.match(/originUrl: "([^"]+)"/)[1]
      const { itemId } = idsDoProduto(origem)
      return { tipo: 'ok', corpo: { data: { generateShortLink: { shortLink: `https://s.shopee.com.br/L${++n}`, longLink: `https://shopee.com.br/universal-link/product/9/${itemId}?x=1` } } } }
    }
    const itemId = query.match(/itemId: (\d+)/)[1]
    if (transitorio.includes(itemId)) return { tipo: 'transitorio' }
    if (fora.includes(itemId)) return { tipo: 'ok', corpo: { data: { productOfferV2: { nodes: [] } } } }
    const p = PRODUTOS.find((x) => x.itemId === itemId)
    const preco = String(precos[itemId] ?? p.preco)
    return { tipo: 'ok', corpo: { data: { productOfferV2: { nodes: [{ itemId: Number(itemId), priceMin: preco, priceMax: preco }] } } } }
  }
}

/** Telegram falso que registra tudo em `eventos`. */
function telegramFalso(eventos, atualizacoes = [], { falharCanal = false } = {}) {
  let id = 100
  return {
    atualizacoes: async () => {
      eventos.push({ tipo: 'ler' })
      return atualizacoes
    },
    confirmar: async (offset) => eventos.push({ tipo: 'confirmar', offset }),
    texto: async (chat, texto) => {
      eventos.push({ tipo: 'texto', chat: String(chat), texto })
      return ++id
    },
    foto: async (chat, url, legenda) => {
      if (falharCanal && String(chat) === CANAL) throw new Error('Telegram sendPhoto: chat not found')
      eventos.push({ tipo: 'foto', chat: String(chat), url, legenda })
      return ++id
    },
  }
}

function ctxBase(eventos, extra = {}) {
  return {
    data: HOJE,
    agora: AGORA,
    historico: [],
    produtos: PRODUTOS,
    candidatos: CANDIDATOS,
    consultar: apiFalsa(),
    telegram: telegramFalso(eventos),
    donoId: DONO,
    canalId: CANAL,
    persistir: async (h, motivo) => eventos.push({ tipo: 'persistir', motivo, estados: h.map((l) => `${l.id}:${l.canal}:${l.estado}`) }),
    log: () => {},
    ...extra,
  }
}

const doDono = (update_id, text, iso = '2026-12-22T14:00:00Z') => ({
  update_id,
  message: { from: { id: Number(DONO) }, chat: { id: Number(DONO), type: 'private' }, date: Date.parse(iso) / 1000, text },
})

async function rascunhosDeHoje() {
  const eventos = []
  const r = await executarRascunhar(ctxBase(eventos))
  return { historico: r.historico, eventos }
}

const noCanal = (eventos) => eventos.filter((e) => e.chat === CANAL)
const estadoDe = (h, id, canal = 'telegram') => h.find((l) => l.id === id && l.canal === canal)?.estado

describe('rascunhar (R6)', () => {
  it('grava antes de mandar e manda 3 rascunhos numerados ao Gabriel, com foto, texto e comissão', async () => {
    const { historico, eventos } = await rascunhosDeHoje()

    expect(historico).toHaveLength(9)
    expect(new Set(historico.map((l) => l.estado))).toEqual(new Set(['rascunho']))
    expect(eventos[0].tipo).toBe('persistir')

    const fotos = eventos.filter((e) => e.tipo === 'foto')
    expect(fotos).toHaveLength(3)
    expect(fotos.every((f) => f.chat === DONO)).toBe(true)
    expect(fotos[0].url).toBe(PRODUTOS[0].imagens[0])
    expect(fotos[0].legenda).toMatch(/^Rascunho 1 · comissão ≈ R\$ 10,10 por venda \(10%\)\n\n🛒 Produto 1 Bluetooth/)
    expect(fotos[0].legenda).toContain('Publicidade · link de afiliado')
    expect(eventos.at(-1)).toMatchObject({ tipo: 'texto', chat: DONO, texto: AJUDA })
    expect(noCanal(eventos)).toEqual([])
  })

  it('cada canal tem seu link e o rascunho usa o do Telegram', async () => {
    const { historico, eventos } = await rascunhosDeHoje()
    const oferta1 = historico.filter((l) => l.id === `${HOJE}-1`)
    expect(new Set(oferta1.map((l) => l.link)).size).toBe(3)
    const tg = oferta1.find((l) => l.canal === 'telegram')
    expect(eventos.find((e) => e.tipo === 'foto').legenda).toContain(tg.link)
  })

  it('rodar duas vezes no mesmo dia não cria nem manda uma segunda rodada', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    const r = await executarRascunhar(ctxBase(eventos, { historico }))
    expect(r.historico).toEqual(historico)
    expect(eventos.filter((e) => e.tipo === 'foto')).toEqual([])
  })

  it('expira os rascunhos de ontem antes de escolher', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    const r = await executarRascunhar(ctxBase(eventos, { historico, data: '2026-12-23' }))
    expect(estadoDe(r.historico, `${HOJE}-1`)).toBe('expirado')
    // Rascunho expirado não foi visto pelo público nem recusado: o item pode voltar.
    expect(r.enviados).toBe(3)
    expect(r.historico.filter((l) => l.data === '2026-12-23' && l.canal === 'telegram').map((l) => l.slug)).toEqual([
      'produto-1',
      'produto-2',
      'produto-3',
    ])
  })
})

describe('publicar (R7 a R10)', () => {
  it('sem resposta, nada é publicado', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    const r = await executarPublicar(ctxBase(eventos, { historico }))
    expect(noCanal(eventos)).toEqual([])
    expect(r.historico).toEqual(historico)
  })

  it('mensagem de outro usuário é ignorada', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    const estranho = { update_id: 1, message: { from: { id: 999 }, chat: { id: 999, type: 'private' }, date: Date.parse('2026-12-22T14:00:00Z') / 1000, text: 'aprovar todos' } }
    const r = await executarPublicar(ctxBase(eventos, { historico, telegram: telegramFalso(eventos, [estranho]) }))
    expect(noCanal(eventos)).toEqual([])
    expect(r.historico).toEqual(historico)
    expect(eventos.find((e) => e.tipo === 'confirmar').offset).toBe(2)
  })

  it('aprovar 1 3 publica as duas no canal, com o texto e a foto do rascunho', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    const r = await executarPublicar(ctxBase(eventos, { historico, telegram: telegramFalso(eventos, [doDono(10, 'aprovar 1 3')]) }))

    const posts = noCanal(eventos)
    expect(posts).toHaveLength(2)
    expect(posts[0].url).toBe(PRODUTOS[0].imagens[0])
    expect(posts[0].legenda).toMatch(/^🛒 Produto 1 Bluetooth\n\nR\$ 101,00 na Shopee/)
    expect(posts[0].legenda).not.toContain('Rascunho')
    expect(posts[0].legenda).not.toContain('comissão')
    expect(r.publicados).toEqual([1, 3])
    expect(estadoDe(r.historico, `${HOJE}-1`)).toBe('publicado')
    expect(estadoDe(r.historico, `${HOJE}-2`)).toBe('rascunho')
    expect(r.historico.find((l) => l.id === `${HOJE}-1` && l.canal === 'telegram').mensagemId).toBeTruthy()
  })

  it('grava a decisão antes de confirmar a leitura, e "enviando" antes de cada envio', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    await executarPublicar(ctxBase(eventos, { historico, telegram: telegramFalso(eventos, [doDono(10, 'aprovar 1')]) }))

    const i = (pred) => eventos.findIndex(pred)
    const decisao = i((e) => e.tipo === 'persistir' && e.estados.includes(`${HOJE}-1:telegram:aprovado`))
    const confirmar = i((e) => e.tipo === 'confirmar')
    const enviando = i((e) => e.tipo === 'persistir' && e.estados.includes(`${HOJE}-1:telegram:enviando`))
    const post = i((e) => e.chat === CANAL)
    const publicado = i((e) => e.tipo === 'persistir' && e.estados.includes(`${HOJE}-1:telegram:publicado`))

    expect(decisao).toBeGreaterThanOrEqual(0)
    expect(decisao).toBeLessThan(confirmar)
    expect(confirmar).toBeLessThan(enviando)
    expect(enviando).toBeLessThan(post)
    expect(post).toBeLessThan(publicado)
    expect(eventos[confirmar].offset).toBe(11)
  })

  it('rodar duas vezes não duplica a publicação (R9)', async () => {
    const { historico } = await rascunhosDeHoje()
    const atualizacoes = [doDono(10, 'aprovar 1')]
    const e1 = []
    const r1 = await executarPublicar(ctxBase(e1, { historico, telegram: telegramFalso(e1, atualizacoes) }))
    // Mesmo se o Telegram devolver a mensagem de novo (confirmação perdida).
    const e2 = []
    const r2 = await executarPublicar(ctxBase(e2, { historico: r1.historico, telegram: telegramFalso(e2, atualizacoes) }))

    expect(noCanal(e1)).toHaveLength(1)
    expect(noCanal(e2)).toHaveLength(0)
    expect(r2.publicados).toEqual([])
  })

  it('oferta presa em "enviando" não é reenviada: vira falhou e avisa', async () => {
    const { historico } = await rascunhosDeHoje()
    const preso = historico.map((l) => (l.id === `${HOJE}-1` && l.canal === 'telegram' ? { ...l, estado: 'enviando' } : l))
    const eventos = []
    const r = await executarPublicar(ctxBase(eventos, { historico: preso }))
    expect(noCanal(eventos)).toEqual([])
    expect(estadoDe(r.historico, `${HOJE}-1`)).toBe('falhou')
    expect(eventos.some((e) => e.chat === DONO && /presa em "enviando"/.test(e.texto))).toBe(true)
  })

  it('não publica item recusado (pular)', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    const r = await executarPublicar(
      ctxBase(eventos, { historico, telegram: telegramFalso(eventos, [doDono(10, 'pular'), doDono(11, 'aprovar 1')]) })
    )
    expect(noCanal(eventos)).toEqual([])
    expect(estadoDe(r.historico, `${HOJE}-1`)).toBe('recusado')
  })

  it('trocar 2 manda uma substituta numerada, de categoria livre', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    const r = await executarPublicar(ctxBase(eventos, { historico, telegram: telegramFalso(eventos, [doDono(10, 'trocar 2')]) }))
    expect(estadoDe(r.historico, `${HOJE}-2`)).toBe('recusado')
    expect(estadoDe(r.historico, `${HOJE}-4`)).toBe('rascunho')
    expect(r.historico.find((l) => l.id === `${HOJE}-4`).slug).toBe('produto-4')
    const foto = eventos.find((e) => e.tipo === 'foto' && e.chat === DONO)
    expect(foto.legenda).toMatch(/^No lugar da 2:\nRascunho 4 ·/)
  })

  it('aprovar ontem não publica o rascunho de hoje', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    await executarPublicar(ctxBase(eventos, { historico, telegram: telegramFalso(eventos, [doDono(10, 'aprovar 1', '2026-12-21T23:00:00Z')]) }))
    expect(noCanal(eventos)).toEqual([])
  })

  it('texto que não é comando recebe a ajuda', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    await executarPublicar(ctxBase(eventos, { historico, telegram: telegramFalso(eventos, [doDono(10, 'oi')]) }))
    expect(eventos.some((e) => e.chat === DONO && e.texto?.startsWith('Não entendi.'))).toBe(true)
  })

  describe('reconferência antes de publicar (R8)', () => {
    it('preço mudou: não publica e avisa', async () => {
      const { historico } = await rascunhosDeHoje()
      const eventos = []
      const r = await executarPublicar(
        ctxBase(eventos, { historico, consultar: apiFalsa({ precos: { 1001: 95 } }), telegram: telegramFalso(eventos, [doDono(10, 'aprovar 1')]) })
      )
      expect(noCanal(eventos)).toEqual([])
      expect(estadoDe(r.historico, `${HOJE}-1`)).toBe('falhou')
      expect(eventos.some((e) => e.chat === DONO && /o preço mudou de R\$ 101,00 para R\$ 95,00/.test(e.texto))).toBe(true)
    })

    it('oferta saiu: não publica e avisa', async () => {
      const { historico } = await rascunhosDeHoje()
      const eventos = []
      await executarPublicar(
        ctxBase(eventos, { historico, consultar: apiFalsa({ fora: ['1001'] }), telegram: telegramFalso(eventos, [doDono(10, 'aprovar 1')]) })
      )
      expect(noCanal(eventos)).toEqual([])
      expect(eventos.some((e) => e.chat === DONO && /saiu do programa/.test(e.texto))).toBe(true)
    })

    it('API fora do ar: fica aprovada para a próxima execução', async () => {
      const { historico } = await rascunhosDeHoje()
      const eventos = []
      const r = await executarPublicar(
        ctxBase(eventos, { historico, consultar: apiFalsa({ transitorio: ['1001'] }), telegram: telegramFalso(eventos, [doDono(10, 'aprovar 1')]) })
      )
      expect(noCanal(eventos)).toEqual([])
      expect(estadoDe(r.historico, `${HOJE}-1`)).toBe('aprovado')
    })

    it('produto mudou no catálogo desde o rascunho: não publica', async () => {
      const { historico } = await rascunhosDeHoje()
      const eventos = []
      const produtos = PRODUTOS.map((p) => (p.itemId === '1001' ? { ...p, preco: 120 } : p))
      await executarPublicar(ctxBase(eventos, { historico, produtos, telegram: telegramFalso(eventos, [doDono(10, 'aprovar 1')]) }))
      expect(noCanal(eventos)).toEqual([])
    })

    it('reconferir compara com tolerância de centavo', async () => {
      expect(await reconferir('1001', 101, { consultar: apiFalsa() })).toEqual({ ok: true })
      expect((await reconferir('1001', 101.5, { consultar: apiFalsa() })).erro).toMatch(/mudou/)
    })
  })

  it('falha no envio ao canal marca falhou e avisa', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    const r = await executarPublicar(
      ctxBase(eventos, { historico, telegram: telegramFalso(eventos, [doDono(10, 'aprovar 1')], { falharCanal: true }) })
    )
    expect(estadoDe(r.historico, `${HOJE}-1`)).toBe('falhou')
    expect(eventos.some((e) => e.chat === DONO && /chat not found/.test(e.texto))).toBe(true)
  })

  it('devolve WhatsApp, Pinterest e roteiro em mensagens separadas, uma vez (R10)', async () => {
    const { historico } = await rascunhosDeHoje()
    const eventos = []
    const r = await executarPublicar(ctxBase(eventos, { historico, telegram: telegramFalso(eventos, [doDono(10, 'aprovar 1')]) }))

    const textos = eventos.filter((e) => e.tipo === 'texto' && e.chat === DONO).map((e) => e.texto)
    const wa = historico.find((l) => l.id === `${HOJE}-1` && l.canal === 'whatsapp').link
    const pin = historico.find((l) => l.id === `${HOJE}-1` && l.canal === 'pinterest').link
    expect(textos[0]).toBe('Oferta 1 publicada no canal. Textos para copiar:')
    expect(textos[1]).toMatch(/^\*Produto 1 Bluetooth\*/)
    expect(textos[1]).toContain(wa)
    expect(textos[2]).toContain(pin)
    expect(textos[2]).toContain('Publicidade · link de afiliado')
    expect(textos[3]).toMatch(/^Roteiro de vídeo/)

    expect(r.historico.find((l) => l.id === `${HOJE}-1` && l.canal === 'whatsapp').mensagemId).toBeTruthy()
    const e2 = []
    await executarPublicar(ctxBase(e2, { historico: r.historico }))
    expect(e2.filter((e) => e.tipo === 'texto')).toEqual([])
  })
})

describe('criarTelegram', () => {
  const TOKEN = '123:segredo'

  it('erro nunca carrega a URL nem o token', async () => {
    const fetchImpl = async () => {
      throw new Error(`falha em https://api.telegram.org/bot${TOKEN}/sendMessage`)
    }
    const tg = criarTelegram(TOKEN, { fetchImpl, tentativas: 1 })
    const erro = await tg.texto(1, 'x').catch((e) => e)
    expect(erro).toBeInstanceOf(ErroTelegram)
    expect(erro.message).not.toContain(TOKEN)
    expect(erro.message).not.toContain('api.telegram.org')
  })

  it('envia texto puro, sem parse_mode, e devolve o message_id', async () => {
    const pedidos = []
    const fetchImpl = async (url, init) => {
      pedidos.push({ metodo: url.split('/').at(-1), corpo: JSON.parse(init.body) })
      return { json: async () => ({ ok: true, result: { message_id: 42 } }) }
    }
    const tg = criarTelegram(TOKEN, { fetchImpl })
    expect(await tg.texto(1, '*nome* com _marcação_')).toBe(42)
    expect(pedidos[0].metodo).toBe('sendMessage')
    expect(pedidos[0].corpo.parse_mode).toBeUndefined()
  })

  it('foto que o Telegram não baixa vira texto em vez de não sair', async () => {
    const metodos = []
    const fetchImpl = async (url) => {
      const metodo = url.split('/').at(-1)
      metodos.push(metodo)
      if (metodo === 'sendPhoto') return { json: async () => ({ ok: false, error_code: 400, description: 'Bad Request: wrong file identifier' }) }
      return { json: async () => ({ ok: true, result: { message_id: 7 } }) }
    }
    expect(await criarTelegram(TOKEN, { fetchImpl }).foto(1, 'https://x', 'legenda')).toBe(7)
    expect(metodos).toEqual(['sendPhoto', 'sendMessage'])
  })

  it('confirmar manda o offset', async () => {
    const corpos = []
    const fetchImpl = async (_url, init) => {
      corpos.push(JSON.parse(init.body))
      return { json: async () => ({ ok: true, result: [] }) }
    }
    await criarTelegram(TOKEN, { fetchImpl }).confirmar(11)
    expect(corpos[0].offset).toBe(11)
  })
})
