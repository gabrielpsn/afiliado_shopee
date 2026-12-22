import { describe, it, expect } from 'vitest'

import {
  interpretarComando,
  mensagensDoDono,
  proximoOffset,
  dataEmBrasilia,
  expirarRascunhos,
  aplicarComando,
  aPublicar,
  aEntregar,
  mudarOferta,
  marcarEntregue,
  podeMudar,
  numeroDaOferta,
  linhasDaOferta,
} from '../../src/engine/aprovacao.js'
import { CANAIS } from '../../src/data/marketing.js'

const AGORA = '2026-12-22T15:00:00.000Z'
const DONO = 111

const linha = (id, canal, estado = 'rascunho', extra = {}) => ({
  id,
  data: id.slice(0, 10),
  itemId: '1',
  slug: 's',
  canal,
  subId: '',
  link: 'https://s.shopee.com.br/x',
  preco: '10',
  estado,
  mensagemId: '',
  atualizadoEm: '',
  ...extra,
})

/** Três ofertas de um dia, cada uma com os três canais. */
const dia = (data, estado = 'rascunho') =>
  [1, 2, 3].flatMap((n) => CANAIS.map((c) => linha(`${data}-${n}`, c.id, estado)))

const estados = (h, id) => [...new Set(h.filter((l) => l.id === id).map((l) => l.estado))]

describe('interpretarComando (R7)', () => {
  it.each([
    ['aprovar 1 3', { acao: 'aprovar', todos: false, numeros: [1, 3] }],
    ['Aprovar 3,1', { acao: 'aprovar', todos: false, numeros: [1, 3] }],
    ['  APROVAR   2  2 ', { acao: 'aprovar', todos: false, numeros: [2] }],
    ['aprovar todos', { acao: 'aprovar', todos: true, numeros: [] }],
    ['trocar 2', { acao: 'trocar', todos: false, numeros: [2] }],
    ['pular', { acao: 'pular' }],
    ['Pular', { acao: 'pular' }],
  ])('"%s"', (texto, esperado) => {
    expect(interpretarComando(texto)).toEqual(esperado)
  })

  it.each(['aprovar', 'aprovar um', 'aprovar 0', 'aprovar 1.5', 'trocar todos', 'pular 2', 'oi', '', '/start'])(
    'não adivinha: "%s"',
    (texto) => {
      expect(interpretarComando(texto)).toEqual({ acao: 'desconhecido' })
    }
  )
})

describe('mensagensDoDono (R7)', () => {
  const segundos = (iso) => Date.parse(iso) / 1000
  const msg = (update_id, from, chat, text, date = segundos('2026-12-22T15:00:00Z')) => ({
    update_id,
    message: { from: { id: from }, chat, text, date },
  })

  it('ignora outra pessoa, grupo, canal e mensagem sem texto', () => {
    const atualizacoes = [
      msg(5, DONO, { id: DONO, type: 'private' }, 'aprovar 1'),
      msg(6, 999, { id: 999, type: 'private' }, 'aprovar 2'),
      msg(7, DONO, { id: -100, type: 'group' }, 'aprovar 3'),
      { update_id: 8, channel_post: { chat: { id: -100, type: 'channel' }, text: 'aprovar 1' } },
      { update_id: 9, message: { from: { id: DONO }, chat: { id: DONO, type: 'private' }, date: segundos('2026-12-22T15:00:00Z'), photo: [] } },
    ]
    expect(mensagensDoDono(atualizacoes, DONO).map((m) => m.texto)).toEqual(['aprovar 1'])
  })

  it('sem dono configurado, ninguém aprova', () => {
    expect(mensagensDoDono([msg(1, DONO, { id: DONO, type: 'private' }, 'aprovar 1')], '')).toEqual([])
  })

  it('devolve na ordem de chegada e com a data de Brasília', () => {
    const r = mensagensDoDono(
      [
        msg(2, DONO, { id: DONO, type: 'private' }, 'b', segundos('2026-12-23T02:00:00Z')),
        msg(1, DONO, { id: DONO, type: 'private' }, 'a', segundos('2026-12-23T02:00:00Z')),
      ],
      DONO
    )
    expect(r.map((m) => m.texto)).toEqual(['a', 'b'])
    // 23/12 02h UTC = 22/12 23h em Brasília
    expect(r[0].data).toBe('2026-12-22')
  })

  it('proximoOffset confirma até a última atualização, de qualquer remetente', () => {
    expect(proximoOffset([{ update_id: 4 }, { update_id: 9 }, { update_id: 7 }])).toBe(10)
    expect(proximoOffset([])).toBeNull()
  })

  it('dataEmBrasilia', () => {
    expect(dataEmBrasilia(Date.parse('2027-01-01T02:00:00Z') / 1000)).toBe('2026-12-31')
  })
})

describe('transições', () => {
  it('estado final não volta', () => {
    expect(podeMudar('publicado', 'aprovado')).toBe(false)
    expect(podeMudar('recusado', 'aprovado')).toBe(false)
    expect(podeMudar('rascunho', 'publicado')).toBe(false)
    expect(podeMudar('aprovado', 'enviando')).toBe(true)
  })

  it('expira só rascunho de dia anterior', () => {
    const h = [...dia('2026-12-21'), ...dia('2026-12-22'), linha('2026-12-20-1', 'telegram', 'publicado')]
    const r = expirarRascunhos(h, '2026-12-22', AGORA)
    expect(estados(r, '2026-12-21-1')).toEqual(['expirado'])
    expect(estados(r, '2026-12-22-1')).toEqual(['rascunho'])
    expect(estados(r, '2026-12-20-1')).toEqual(['publicado'])
  })
})

describe('aplicarComando (R7)', () => {
  const h = dia('2026-12-22')

  it('aprovar 1 3 aprova as duas ofertas nos três canais e deixa a 2', () => {
    const r = aplicarComando(h, interpretarComando('aprovar 1 3'), '2026-12-22', AGORA)
    expect(r.aprovados).toEqual([1, 3])
    expect(estados(r.historico, '2026-12-22-1')).toEqual(['aprovado'])
    expect(estados(r.historico, '2026-12-22-2')).toEqual(['rascunho'])
    expect(estados(r.historico, '2026-12-22-3')).toEqual(['aprovado'])
    expect(r.historico.find((l) => l.id === '2026-12-22-1').atualizadoEm).toBe(AGORA)
  })

  it('pular recusa tudo que está em rascunho', () => {
    const r = aplicarComando(h, interpretarComando('pular'), '2026-12-22', AGORA)
    expect(r.recusados).toEqual([1, 2, 3])
    expect(new Set(r.historico.map((l) => l.estado))).toEqual(new Set(['recusado']))
  })

  it('trocar recusa a oferta e pede substituta', () => {
    const r = aplicarComando(h, interpretarComando('trocar 2'), '2026-12-22', AGORA)
    expect(r.trocar).toEqual([2])
    expect(estados(r.historico, '2026-12-22-2')).toEqual(['recusado'])
  })

  it('aprovar de novo o que já saiu não muda nada e avisa', () => {
    const publicado = mudarOferta(h, '2026-12-22-1', 'aprovado', AGORA)
    const r = aplicarComando(publicado, interpretarComando('aprovar 1 9'), '2026-12-22', AGORA)
    expect(r.aprovados).toEqual([])
    expect(r.avisos).toEqual(['oferta 1 não está mais em rascunho', 'oferta 9 não existe'])
    expect(r.historico).toEqual(publicado)
  })

  it('usa os rascunhos do dia da mensagem, não os de hoje', () => {
    const doisDias = [...expirarRascunhos(dia('2026-12-21'), '2026-12-22', AGORA), ...dia('2026-12-22')]
    const r = aplicarComando(doisDias, interpretarComando('aprovar 1'), '2026-12-21', AGORA)
    expect(r.aprovados).toEqual([])
    expect(estados(r.historico, '2026-12-22-1')).toEqual(['rascunho'])
  })

  it('dia sem rascunho avisa', () => {
    expect(aplicarComando(h, interpretarComando('aprovar 1'), '2026-12-25', AGORA).avisos).toEqual(['não há rascunhos de 2026-12-25'])
  })
})

describe('aPublicar e aEntregar (R9, R10)', () => {
  it('só aprovado no telegram entra na fila; publicado e enviando não voltam', () => {
    let h = mudarOferta(dia('2026-12-22'), '2026-12-22-1', 'aprovado', AGORA)
    h = mudarOferta(h, '2026-12-22-2', 'aprovado', AGORA)
    expect(aPublicar(h)).toEqual(['2026-12-22-1', '2026-12-22-2'])

    h = mudarOferta(h, '2026-12-22-1', 'enviando', AGORA, { canal: 'telegram' })
    h = mudarOferta(h, '2026-12-22-2', 'enviando', AGORA, { canal: 'telegram' })
    h = mudarOferta(h, '2026-12-22-2', 'publicado', AGORA, { canal: 'telegram', extra: { mensagemId: '50' } })
    expect(aPublicar(h)).toEqual([])
    expect(h.find((l) => l.id === '2026-12-22-2' && l.canal === 'telegram').mensagemId).toBe('50')
  })

  it('textos manuais só depois de publicado, e uma vez', () => {
    let h = mudarOferta(dia('2026-12-22'), '2026-12-22-1', 'aprovado', AGORA)
    expect(aEntregar(h)).toEqual([])
    h = mudarOferta(h, '2026-12-22-1', 'enviando', AGORA, { canal: 'telegram' })
    h = mudarOferta(h, '2026-12-22-1', 'publicado', AGORA, { canal: 'telegram' })
    expect(aEntregar(h)).toEqual(['2026-12-22-1'])
    h = marcarEntregue(h, '2026-12-22-1', 'whatsapp', 7, AGORA)
    h = marcarEntregue(h, '2026-12-22-1', 'pinterest', 8, AGORA)
    expect(aEntregar(h)).toEqual([])
  })
})

describe('linhasDaOferta', () => {
  it('uma linha por canal, com subId e link do canal', () => {
    const linhas = linhasDaOferta({
      data: '2026-12-22',
      numero: 2,
      produto: { itemId: 5, slug: 'p', preco: 44.31 },
      links: { telegram: 'https://s.shopee.com.br/t', whatsapp: 'https://s.shopee.com.br/w', pinterest: 'https://s.shopee.com.br/p' },
      subIds: { telegram: 'tg20261222', whatsapp: 'wa20261222', pinterest: 'pin20261222' },
      canais: CANAIS,
      agora: AGORA,
    })
    expect(linhas.map((l) => [l.id, l.canal, l.subId, l.estado])).toEqual([
      ['2026-12-22-2', 'telegram', 'tg20261222', 'rascunho'],
      ['2026-12-22-2', 'whatsapp', 'wa20261222', 'rascunho'],
      ['2026-12-22-2', 'pinterest', 'pin20261222', 'rascunho'],
    ])
    expect(numeroDaOferta(linhas[0].id)).toBe(2)
    expect(linhas[0].preco).toBe('44.31')
  })
})
