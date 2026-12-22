import { describe, it, expect } from 'vitest'

import {
  comissaoEmReais,
  motivoExclusao,
  pontuar,
  prepararCandidatos,
  diasEntre,
  itensBloqueados,
  selecionarDoDia,
} from '../../src/engine/selecao.js'
import { MARKETING } from '../../src/data/marketing.js'

const produto = (extra = {}) => ({
  slug: `p-${extra.itemId ?? '1'}`,
  nome: 'Fone Bluetooth Sem Fio',
  preco: 100,
  categoria: 'eletronicos',
  imagens: ['https://cf.shopee.com.br/file/abc'],
  linkAfiliado: 'https://s.shopee.com.br/abc',
  itemId: '1',
  loja: 'Loja X',
  vendas: '1mil+',
  semFoto: false,
  ativo: true,
  pendente: false,
  atualizadoEm: '2026-12-07',
  ...extra,
})

const conferencia = (extra = {}) => ({ itemId: '1', comissaoPct: '10', situacao: 'ok', ...extra })

describe('motivoExclusao (R1)', () => {
  it('aceita produto que cumpre todas as regras', () => {
    expect(motivoExclusao(produto(), conferencia())).toBeNull()
  })

  it.each([
    ['inativo', { ativo: false }, {}, 'inativo ou pendente'],
    ['pendente', { pendente: true }, {}, 'inativo ou pendente'],
    ['sem foto', { semFoto: true }, {}, 'sem foto'],
    ['lista de imagens vazia', { imagens: [] }, {}, 'sem foto'],
    ['categoria saude', { categoria: 'saude' }, {}, 'categoria excluída'],
    ['categoria outros', { categoria: 'outros' }, {}, 'categoria excluída'],
    ['sem data de conferência', { atualizadoEm: '' }, {}, 'sem data de conferência'],
    ['fora da oferta', {}, { situacao: 'fora-da-oferta' }, 'fora da oferta'],
    ['comissão vazia', {}, { comissaoPct: '' }, 'sem comissão conferida'],
    ['comissão abaixo de 8%', {}, { comissaoPct: '7' }, 'comissão % baixa'],
    ['menos de R$ 5 por venda', { preco: 40 }, { comissaoPct: '10' }, 'comissão R$ baixa'],
  ])('recusa %s', (_, p, c, motivo) => {
    expect(motivoExclusao(produto(p), conferencia(c))).toBe(motivo)
  })

  it('recusa produto sem conferência de comissão', () => {
    expect(motivoExclusao(produto(), undefined)).toBe('sem comissão conferida')
  })

  it('aceita exatamente nos limites: 8% e R$ 5,00', () => {
    expect(motivoExclusao(produto({ preco: 62.5 }), conferencia({ comissaoPct: '8' }))).toBeNull()
  })
})

describe('pontuar (R2)', () => {
  it('é comissão em R$ × log10(vendas + 10)', () => {
    // 10% de 100 = R$ 10; 1mil+ → 1000 → log10(1010)
    expect(pontuar(produto(), 10)).toBeCloseTo(10 * Math.log10(1010), 10)
  })

  it('produto sem venda informada mantém fator 1, não zera', () => {
    expect(pontuar(produto({ vendas: '' }), 10)).toBeCloseTo(10, 10)
  })

  it('arredonda a comissão ao centavo', () => {
    expect(comissaoEmReais(33.33, 10)).toBe(3.33)
  })
})

describe('prepararCandidatos', () => {
  const lista = [
    produto({ itemId: '3', preco: 100 }),
    produto({ itemId: '1', preco: 200 }),
    produto({ itemId: '2', preco: 100 }), // empata com o 3
    produto({ itemId: '9', categoria: 'saude' }),
  ]
  const conf = new Map(['1', '2', '3', '9'].map((id) => [id, conferencia({ itemId: id })]))

  it('mesma entrada, em qualquer ordem, gera sempre a mesma ordem', () => {
    const ordem = (l) => prepararCandidatos(l, conf).candidatos.map((c) => c.produto.itemId)
    expect(ordem(lista)).toEqual(['1', '2', '3'])
    expect(ordem([...lista].reverse())).toEqual(['1', '2', '3'])
  })

  it('conta os excluídos por motivo', () => {
    expect(prepararCandidatos(lista, conf).excluidos).toEqual({ 'categoria excluída': 1 })
  })
})

describe('diasEntre e itensBloqueados', () => {
  it('conta dias sem depender de fuso', () => {
    expect(diasEntre('2026-12-31', '2027-01-30')).toBe(30)
    expect(diasEntre('2027-02-28', '2027-03-01')).toBe(1)
  })

  it('segura o item por 30 dias e libera no 30º', () => {
    const h = [{ itemId: '1', data: '2027-01-01', estado: 'publicado' }]
    expect(itensBloqueados(h, '2027-01-30').has('1')).toBe(true)
    expect(itensBloqueados(h, '2027-01-31').has('1')).toBe(false)
  })

  it('rascunho expirado não segura o item', () => {
    const h = [{ itemId: '1', data: '2027-01-01', estado: 'expirado' }]
    expect(itensBloqueados(h, '2027-01-02').size).toBe(0)
  })
})

describe('selecionarDoDia (R3)', () => {
  const categorias = ['eletronicos', 'beleza', 'pet', 'moda-feminina', 'casa-e-cozinha', 'fitness']

  // 120 produtos em 6 categorias, com pontuações todas diferentes.
  const catalogo = Array.from({ length: 120 }, (_, i) =>
    produto({ itemId: String(1000 + i), preco: 60 + i, categoria: categorias[i % categorias.length] })
  )
  const conf = new Map(catalogo.map((p) => [p.itemId, conferencia({ itemId: p.itemId })]))
  const { candidatos } = prepararCandidatos(catalogo, conf)

  it('escolhe 3, no máximo 1 por categoria', () => {
    const dia = selecionarDoDia(candidatos, { data: '2027-01-01' })
    expect(dia).toHaveLength(MARKETING.ofertasPorDia)
    expect(new Set(dia.map((c) => c.produto.categoria)).size).toBe(dia.length)
  })

  it('60 dias simulados não violam nenhuma regra', () => {
    const historico = []
    const inicio = Date.UTC(2027, 0, 1)

    for (let d = 0; d < 60; d++) {
      const data = new Date(inicio + d * 86400000).toISOString().slice(0, 10)
      const dia = selecionarDoDia(candidatos, { historico, data })

      expect(dia).toHaveLength(3)
      expect(new Set(dia.map((c) => c.produto.categoria)).size).toBe(3)
      for (const c of dia) {
        const anterior = historico.findLast((h) => h.itemId === c.produto.itemId)
        if (anterior) expect(diasEntre(anterior.data, data)).toBeGreaterThanOrEqual(30)
        historico.push({ itemId: c.produto.itemId, data, estado: 'publicado' })
      }
    }
  })

  it('prefere dia mais curto a repetir categoria', () => {
    const doisDaMesma = candidatos.filter((c) => c.produto.categoria === 'pet').slice(0, 5)
    expect(selecionarDoDia(doisDaMesma, { data: '2027-01-01' })).toHaveLength(1)
  })
})
