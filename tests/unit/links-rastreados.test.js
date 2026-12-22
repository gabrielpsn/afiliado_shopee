import { describe, it, expect } from 'vitest'

import {
  MAX_SUBIDS,
  subIdDoCanal,
  idsDoProduto,
  urlDeOrigem,
  corpoShortLink,
  extrairShortLink,
} from '../../src/engine/shopee-api.js'
import { isValidAffiliateLink } from '../../src/engine/links.js'
import { CANAIS } from '../../src/data/marketing.js'
import { gerarLinks } from '../../scripts/marketing.js'

const ORIGEM = 'https://shopee.com.br/product/413596010/3188171465'

// Formato real devolvido pela API em 22/12/2026 (assinatura do longLink encurtada).
const resposta = (shortLink, longLink = 'https://shopee.com.br/universal-link/product/413596010/3188171465?gads_t_sig=abc') => ({
  data: { generateShortLink: { shortLink, longLink } },
})

describe('subIdDoCanal', () => {
  it('junta prefixo do canal e data sem traço', () => {
    expect(subIdDoCanal('tg', '2027-01-05')).toBe('tg20270105')
  })

  it('todo canal configurado gera subId aceito pela API', () => {
    for (const c of CANAIS) expect(subIdDoCanal(c.prefixoSubId, '2026-12-22')).toMatch(/^[A-Za-z0-9]+$/)
  })

  it('recusa prefixo com caractere que a API devolve como erro 11001', () => {
    expect(() => subIdDoCanal('tg_', '2027-01-05')).toThrow(/só letra e número/)
    expect(() => subIdDoCanal('tg', '05/01/2027')).toThrow(/data inválida/)
  })
})

describe('idsDoProduto e urlDeOrigem', () => {
  it.each([
    ['https://shopee.com.br/product/413596010/3188171465', '413596010', '3188171465'],
    ['https://shopee.com.br/opaanlp/1603816379/22898911318', '1603816379', '22898911318'],
    ['https://shopee.com.br/universal-link/product/413596010/3188171465', '413596010', '3188171465'],
  ])('%s', (url, shopId, itemId) => {
    expect(idsDoProduto(url)).toEqual({ shopId, itemId })
    expect(urlDeOrigem(url)).toBe(`https://shopee.com.br/product/${shopId}/${itemId}`)
  })

  it.each([
    'https://evil.com/product/1/2',
    'https://shopee.com.br.evil.com/product/1/2',
    'https://s.shopee.com.br/abc',
    'https://shopee.com.br/a/b/1/2',
    'lixo',
    null,
  ])('recusa %s', (url) => {
    expect(urlDeOrigem(url)).toBeNull()
  })
})

describe('corpoShortLink', () => {
  it('monta a mutation conferida na API', () => {
    expect(JSON.parse(corpoShortLink(ORIGEM, ['tg20261222'])).query).toBe(
      `mutation { generateShortLink(input: { originUrl: "${ORIGEM}", subIds: ["tg20261222"] }) { shortLink longLink } }`
    )
  })

  it('recusa o link curto do catálogo como origem', () => {
    expect(() => corpoShortLink('https://s.shopee.com.br/abc', [])).toThrow(/originUrl/)
  })

  it(`recusa mais de ${MAX_SUBIDS} subIds em vez de deixar a API descartar o excedente`, () => {
    const seis = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6']
    expect(() => corpoShortLink(ORIGEM, seis)).toThrow(/no máximo 5/)
    expect(() => corpoShortLink(ORIGEM, seis.slice(0, 5))).not.toThrow()
  })

  it('recusa subId que injetaria GraphQL', () => {
    expect(() => corpoShortLink(ORIGEM, ['a"] }) { x } #'])).toThrow(/subId inválido/)
  })
})

describe('extrairShortLink (R4)', () => {
  it('aceita link curto que abre o item pedido', () => {
    expect(extrairShortLink(resposta('https://s.shopee.com.br/gScQlUm4C'), '3188171465')).toEqual({
      link: 'https://s.shopee.com.br/gScQlUm4C',
    })
  })

  it('recusa link que abre outro produto', () => {
    expect(extrairShortLink(resposta('https://s.shopee.com.br/x1'), '999').erro).toMatch(/item 3188171465, não o 999/)
  })

  it('recusa link com parâmetro colado ou fora do domínio', () => {
    expect(extrairShortLink(resposta('https://s.shopee.com.br/x1?sub_id=tg'), '3188171465').erro).toMatch(/formato/)
    expect(extrairShortLink(resposta('https://evil.com/x1'), '3188171465').erro).toMatch(/formato/)
  })

  it('resposta sem dado vira erro, não exceção', () => {
    expect(extrairShortLink({ data: {} }, '1').erro).toBeTruthy()
    expect(extrairShortLink(null, '1').erro).toBeTruthy()
  })
})

describe('gerarLinks (scripts/marketing.js)', () => {
  const produto = { itemId: '3188171465', urlPublica: 'https://shopee.com.br/opaanlp/413596010/3188171465' }

  it('um link por canal, com o subId do canal, a partir da URL canônica', async () => {
    const pedidos = []
    let n = 0
    const consultar = async (payload) => {
      pedidos.push(JSON.parse(payload).query)
      return { tipo: 'ok', corpo: resposta(`https://s.shopee.com.br/L${++n}`) }
    }

    const r = await gerarLinks(produto, '2026-12-22', { consultar })

    expect(r.subIds).toEqual({ telegram: 'tg20261222', whatsapp: 'wa20261222', pinterest: 'pin20261222' })
    expect(new Set(Object.values(r.links)).size).toBe(CANAIS.length)
    for (const link of Object.values(r.links)) {
      expect(isValidAffiliateLink(link).valido).toBe(true)
      expect(link).not.toContain('?')
    }
    for (const q of pedidos) expect(q).toContain(`originUrl: "${ORIGEM}"`)
  })

  it('falha em um canal descarta a oferta inteira', async () => {
    let n = 0
    const consultar = async () => (++n === 2 ? { tipo: 'erro', codigo: 11001 } : { tipo: 'ok', corpo: resposta('https://s.shopee.com.br/ok') })
    const r = await gerarLinks(produto, '2026-12-22', { consultar })
    expect(r.links).toBeUndefined()
    expect(r.erro).toMatch(/WhatsApp: API respondeu erro 11001/)
  })

  it('link que abre outro produto descarta a oferta', async () => {
    const consultar = async () => ({ tipo: 'ok', corpo: resposta('https://s.shopee.com.br/x', 'https://shopee.com.br/product/1/2') })
    expect((await gerarLinks(produto, '2026-12-22', { consultar })).erro).toMatch(/abre o item 2/)
  })
})
