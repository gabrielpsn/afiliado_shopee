import { describe, it, expect, afterEach } from 'vitest'

import { semanaAnterior, canalDoUtm, cancelada, resumirPorCanal, textoResumo, publicadasNoPeriodo } from '../../src/engine/resumo.js'
import { corpoConversoes, extrairConversoes } from '../../src/engine/shopee-api.js'
import { buscarConversoes, executarResumo, main } from '../../scripts/marketing.js'

const conversao = (utmContent, netCommission, pedidos = [{ orderStatus: 'PENDING', items: [{ qty: 1 }] }]) => ({
  utmContent,
  netCommission: String(netCommission),
  orders: pedidos,
})

describe('semanaAnterior', () => {
  it.each([
    ['2026-12-28', '2026-12-21', '2026-12-27'], // segunda: a semana que acabou ontem
    ['2026-12-22', '2026-12-14', '2026-12-20'], // terça
    ['2026-12-27', '2026-12-14', '2026-12-20'], // domingo ainda é a semana corrente
    ['2027-01-04', '2026-12-28', '2027-01-03'], // vira o ano
  ])('%s → %s a %s', (hoje, de, ate) => {
    expect(semanaAnterior(hoje)).toMatchObject({ de, ate })
  })

  it('vai de 00:00 de segunda a 23:59:59 de domingo em Brasília', () => {
    const p = semanaAnterior('2026-12-28')
    expect(new Date(p.inicio * 1000).toISOString()).toBe('2026-12-21T03:00:00.000Z')
    expect(new Date(p.fim * 1000).toISOString()).toBe('2026-12-28T02:59:59.000Z')
  })
})

describe('canalDoUtm', () => {
  it.each([
    ['tg20261222', 'telegram'],
    ['tg20261222----', 'telegram'],
    ['-wa20261222--', 'whatsapp'],
    ['pin20261222', 'pinterest'],
    ['outra-coisa-tg20270105', 'telegram'],
    ['', 'outros'],
    [null, 'outros'],
    ['tg2026', 'outros'], // sem data completa não é subId do agente
    ['xx20261222', 'outros'], // prefixo desconhecido
  ])('"%s" → %s', (utm, canal) => {
    expect(canalDoUtm(utm)).toBe(canal)
  })
})

describe('resumirPorCanal (R11)', () => {
  it('soma pedidos, itens e comissão por canal, em centavos', () => {
    const linhas = resumirPorCanal([
      conversao('tg20261222', '0.1'),
      conversao('tg20261223', '0.2'),
      conversao('wa20261222', '5.555', [{ orderStatus: 'COMPLETED', items: [{ qty: 2 }, { qty: 1 }] }]),
    ])
    const tg = linhas.find((l) => l.id === 'telegram')
    expect(tg).toMatchObject({ pedidos: 2, itens: 2, comissao: 30 }) // 0,1 + 0,2 sem 0,30000000000000004
    expect(linhas.find((l) => l.id === 'whatsapp')).toMatchObject({ pedidos: 1, itens: 3, comissao: 556 })
    expect(linhas.find((l) => l.id === 'pinterest')).toMatchObject({ pedidos: 0, comissao: 0 })
  })

  it('canal sem venda aparece zerado; "outros" só quando houver', () => {
    expect(resumirPorCanal([]).map((l) => l.id)).toEqual(['telegram', 'whatsapp', 'pinterest'])
    expect(resumirPorCanal([conversao('', '1')]).map((l) => l.id)).toEqual(['telegram', 'whatsapp', 'pinterest', 'outros'])
  })

  it('conversão cancelada fica fora da soma e é contada', () => {
    const c = conversao('tg20261222', '9', [{ orderStatus: 'CANCELLED', items: [{ qty: 1 }] }])
    expect(cancelada(c)).toBe(true)
    expect(resumirPorCanal([c]).find((l) => l.id === 'telegram')).toMatchObject({ pedidos: 0, comissao: 0, cancelados: 1 })
  })

  it('pedido cancelado dentro de conversão viva não conta como pedido nem item', () => {
    const c = conversao('tg20261222', '2', [
      { orderStatus: 'COMPLETED', items: [{ qty: 1 }] },
      { orderStatus: 'CANCELLED', items: [{ qty: 5 }] },
    ])
    expect(resumirPorCanal([c]).find((l) => l.id === 'telegram')).toMatchObject({ pedidos: 1, itens: 1, comissao: 200 })
  })

  it('sem netCommission usa totalCommission', () => {
    const c = { utmContent: 'tg20261222', totalCommission: '1.5', orders: [{ orderStatus: 'PENDING', items: [] }] }
    expect(resumirPorCanal([c])[0].comissao).toBe(150)
  })
})

describe('textoResumo', () => {
  it('uma linha por canal, total, cancelados e publicadas', () => {
    const periodo = semanaAnterior('2026-12-28')
    const texto = textoResumo(periodo, resumirPorCanal([conversao('tg20261222', '12.3'), conversao('', '1', [{ orderStatus: 'CANCELLED', items: [] }])]), { publicadas: 4 })
    expect(texto).toBe(
      [
        'Resumo da semana 21/12 a 27/12',
        '',
        'Telegram: 1 pedido · 1 item · R$ 12,30',
        'WhatsApp: 0 pedidos · 0 itens · R$ 0,00',
        'Pinterest: 0 pedidos · 0 itens · R$ 0,00',
        'Site e outros: 0 pedidos · 0 itens · R$ 0,00',
        '',
        'Total: 1 pedido · R$ 12,30',
        'Cancelados: 1 (fora da soma)',
        'Ofertas publicadas no canal: 4',
        '',
        'Comissão estimada por data de compra; muda até o pedido ser concluído.',
      ].join('\n')
    )
  })

  it('publicadasNoPeriodo conta ofertas, não linhas, só dentro da semana', () => {
    const periodo = semanaAnterior('2026-12-28')
    const h = [
      { id: '2026-12-22-1', data: '2026-12-22', canal: 'telegram', estado: 'publicado' },
      { id: '2026-12-22-1', data: '2026-12-22', canal: 'whatsapp', estado: 'aprovado' },
      { id: '2026-12-23-2', data: '2026-12-23', canal: 'telegram', estado: 'recusado' },
      { id: '2026-12-28-1', data: '2026-12-28', canal: 'telegram', estado: 'publicado' },
    ]
    expect(publicadasNoPeriodo(h, periodo)).toBe(1)
  })
})

describe('corpo e leitura do relatório', () => {
  it('monta a consulta por data de compra, com scrollId quando houver', () => {
    const q = JSON.parse(corpoConversoes({ inicio: 100, fim: 200, scrollId: 'abc' })).query
    expect(q).toMatch(/^\{ conversionReport\(purchaseTimeStart: 100, purchaseTimeEnd: 200, limit: 500, scrollId: "abc"\)/)
    expect(q).toContain('utmContent')
    expect(q).toContain('netCommission')
  })

  it('recusa período maior que 90 dias (a API devolve 11001)', () => {
    expect(() => corpoConversoes({ inicio: 0, fim: 91 * 86400 })).toThrow(/90 dias/)
    expect(() => corpoConversoes({ inicio: 0, fim: 90 * 86400 })).not.toThrow()
  })

  it('scrollId só quando há próxima página', () => {
    expect(extrairConversoes({ data: { conversionReport: { nodes: [{}], pageInfo: { hasNextPage: true, scrollId: 's' } } } })).toEqual({ conversoes: [{}], scrollId: 's' })
    expect(extrairConversoes({ data: { conversionReport: { nodes: [], pageInfo: { hasNextPage: false, scrollId: 's' } } } }).scrollId).toBeNull()
    expect(extrairConversoes(null)).toEqual({ conversoes: [], scrollId: null })
  })
})

describe('executarResumo (scripts/marketing.js)', () => {
  const pagina = (nodes, scrollId = null) => ({ tipo: 'ok', corpo: { data: { conversionReport: { nodes, pageInfo: { hasNextPage: !!scrollId, scrollId } } } } })

  it('percorre todas as páginas', async () => {
    const pedidos = []
    const respostas = [pagina([conversao('tg20261222', 1)], 's1'), pagina([conversao('wa20261222', 2)])]
    const consultar = async (payload) => {
      pedidos.push(JSON.parse(payload).query)
      return respostas.shift()
    }
    const r = await buscarConversoes(semanaAnterior('2026-12-28'), { consultar })
    expect(r).toHaveLength(2)
    expect(pedidos[1]).toContain('scrollId: "s1"')
  })

  it('falha no meio devolve null, não um resumo pela metade', async () => {
    const respostas = [pagina([conversao('tg20261222', 1)], 's1'), { tipo: 'transitorio' }]
    expect(await buscarConversoes(semanaAnterior('2026-12-28'), { consultar: async () => respostas.shift() })).toBeNull()
  })

  it('manda o resumo só no privado e o log não leva valor nenhum', async () => {
    const enviados = []
    const logs = []
    const r = await executarResumo({
      data: '2026-12-28',
      historico: [],
      consultar: async () => pagina([conversao('tg20261222', '7.89')]),
      telegram: { texto: async (chat, texto) => enviados.push({ chat, texto }) },
      donoId: '111',
      log: (m) => logs.push(m),
    })
    expect(r.enviado).toBe(true)
    expect(enviados).toHaveLength(1)
    expect(enviados[0].chat).toBe('111')
    expect(enviados[0].texto).toContain('Telegram: 1 pedido · 1 item · R$ 7,89')
    expect(logs.join('\n')).not.toMatch(/R\$|7,89|7\.89|pedido/)
  })

  it('relatório indisponível avisa o Gabriel em vez de mandar zeros', async () => {
    const enviados = []
    const r = await executarResumo({
      data: '2026-12-28',
      historico: [],
      consultar: async () => ({ tipo: 'transitorio' }),
      telegram: { texto: async (_c, texto) => enviados.push(texto) },
      donoId: '111',
      log: () => {},
    })
    expect(r.enviado).toBe(false)
    expect(enviados[0]).toMatch(/^Não consegui ler o relatório de 2026-12-21 a 2026-12-27/)
  })

  describe('resumo --simular no Actions', () => {
    const anterior = process.env.GITHUB_ACTIONS
    afterEach(() => {
      if (anterior === undefined) delete process.env.GITHUB_ACTIONS
      else process.env.GITHUB_ACTIONS = anterior
    })

    it('recusa rodar, porque imprimiria valores no log público', async () => {
      process.env.GITHUB_ACTIONS = 'true'
      expect(await main(['resumo', '--simular'])).toBe(1)
    })
  })
})
