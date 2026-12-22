import { describe, it, expect } from 'vitest'

import {
  nomeCurto,
  precoTexto,
  dataTexto,
  textoTelegram,
  textoWhatsapp,
  pinPinterest,
  roteiroVideo,
  vendasFaladas,
  montarAnuncios,
} from '../../src/engine/anuncio.js'
import { lerArgumentos, hojeEmBrasilia } from '../../scripts/marketing.js'

const LINK = 'https://s.shopee.com.br/abc123'

const produto = (extra = {}) => ({
  slug: 'kit-5-cuecas',
  nome: 'Kit 5 Cuecas Boxer  microfibra Masculino Adulto Homem Ciclismo Cueca De Qualidade Lisa',
  preco: 44.31,
  categoria: 'moda-masculina',
  imagens: ['https://cf.shopee.com.br/file/abc'],
  linkAfiliado: LINK,
  loja: 'Compras Friburgo',
  vendas: '100mil+',
  atualizadoEm: '2026-12-07',
  ...extra,
})

describe('nomeCurto', () => {
  it('corta palavras do fim até caber e nunca acrescenta nada', () => {
    const p = produto()
    const curto = nomeCurto(p.nome, 40)
    expect(curto.length).toBeLessThanOrEqual(40)
    expect(p.nome.replace(/\s+/g, ' ').startsWith(curto)).toBe(true)
    expect(curto).not.toMatch(/…|\.\.\./)
  })

  it('tira pontuação solta do fim', () => {
    expect(nomeCurto('Kit Regata Feminina Academia Fitness.', 60)).toBe('Kit Regata Feminina Academia Fitness')
    expect(nomeCurto('Impressora HP 2975, Bivolt, Wifi', 22)).toBe('Impressora HP 2975')
  })

  it('nome longo é cortado no separador antes da lista de especificações', () => {
    const nome = 'MÁQUINA DE GELO TURBO ONISTEK ZB02 – 12 KG/DIA | 1,3 L | GELO EM ATÉ 6 MINUTOS | 110v PRETO CUBOS'
    expect(nomeCurto(nome, 60)).toBe('MÁQUINA DE GELO TURBO ONISTEK ZB02')
  })

  it('nome que cabe fica inteiro, mesmo com separador', () => {
    expect(nomeCurto('Fone Bluetooth Wi-Fi - Preto', 60)).toBe('Fone Bluetooth Wi-Fi - Preto')
  })

  it('hífen e barra dentro da palavra não são separadores', () => {
    expect(nomeCurto('Fone Wi-Fi 12 KG/DIA Bluetooth Sem Fio Com Microfone', 30)).toBe('Fone Wi-Fi 12 KG/DIA Bluetooth')
  })

  it('ignora separador com marca solta antes dele', () => {
    const nome = 'HP | Impressora Multifuncional HP 2975, Bivolt, Wifi, Bluetooth, colorida'
    expect(nomeCurto(nome, 60)).toBe('HP | Impressora Multifuncional HP 2975, Bivolt, Wifi')
  })

  it('não parte a primeira palavra', () => {
    expect(nomeCurto('Supercalifragilistico Fone', 5)).toBe('Supercalifragilistico')
  })
})

describe('formatação', () => {
  it('preço com vírgula e duas casas', () => {
    expect(precoTexto(44.31)).toBe('44,31')
    expect(precoTexto(400)).toBe('400,00')
  })

  it('data dd/mm/aaaa', () => {
    expect(dataTexto('2026-12-07')).toBe('07/12/2026')
  })
})

describe('vendasFaladas', () => {
  it.each([
    ['1mil+', 'mais de mil vendidos'],
    ['10mil+', 'mais de 10 mil vendidos'],
    ['1mi+', 'mais de 1 milhão de vendidos'],
    ['2mi+', 'mais de 2 milhões de vendidos'],
    ['55', '55 vendidos'],
    ['1', '1 vendido'],
    ['', ''],
  ])('%s → %s', (entrada, saida) => {
    expect(vendasFaladas(entrada)).toBe(saida)
  })

  it('formato desconhecido volta como está, sem adivinhar número', () => {
    expect(vendasFaladas('muitos')).toBe('muitos vendidos')
  })
})

describe('textoTelegram (R5)', () => {
  it('segue o modelo da spec', () => {
    expect(textoTelegram(produto(), LINK)).toBe(
      [
        '🛒 Kit 5 Cuecas Boxer microfibra Masculino Adulto Homem',
        '',
        'R$ 44,31 na Shopee',
        '100mil+ vendidos · loja Compras Friburgo',
        '',
        `👉 ${LINK}`,
        '',
        'Publicidade · link de afiliado. Preço conferido em 07/12/2026, sujeito a alteração.',
      ].join('\n')
    )
  })

  it('remove só a metade que falta da linha de vendas e loja', () => {
    expect(textoTelegram(produto({ vendas: '' }), LINK)).toContain('R$ 44,31 na Shopee\nloja Compras Friburgo\n')
    expect(textoTelegram(produto({ loja: null }), LINK)).toContain('\n100mil+ vendidos\n')
  })

  it('remove a linha inteira quando não há vendas nem loja', () => {
    const texto = textoTelegram(produto({ vendas: '', loja: '' }), LINK)
    expect(texto).toContain('R$ 44,31 na Shopee\n\n👉')
    expect(texto).not.toMatch(/\n{3}/)
  })

  it('recusa montar anúncio sem preço, sem data ou sem link', () => {
    expect(() => textoTelegram(produto({ preco: null }), LINK)).toThrow(/preco/)
    expect(() => textoTelegram(produto({ atualizadoEm: '' }), LINK)).toThrow(/atualizadoEm/)
    expect(() => textoTelegram(produto(), '')).toThrow(/link/)
  })
})

describe('todos os canais (R5)', () => {
  const p = produto()
  const a = montarAnuncios(p, { telegram: LINK, whatsapp: LINK, pinterest: LINK })
  const textos = [
    a.telegram,
    a.whatsapp,
    `${a.pinterest.titulo}\n${a.pinterest.descricao}`,
    a.roteiro.map((c) => `${c.tela}\n${c.fala}`).join('\n'),
  ]

  it('preço e loja são idênticos aos do produto em todo canal', () => {
    for (const t of textos) {
      expect(t).toContain('R$ 44,31')
      expect(t).toContain(p.loja)
    }
  })

  it('aviso de publicidade em todo canal', () => {
    for (const t of textos) expect(t).toContain('Publicidade · link de afiliado')
  })

  it('nenhum texto promete o que o catálogo não sustenta', () => {
    const proibido = /menor preço|últimas unidades|desconto|promoção|eu testei|eu uso|oficial|grátis/i
    for (const t of textos) expect(t).not.toMatch(proibido)
  })

  it('WhatsApp usa a marcação do WhatsApp', () => {
    expect(a.whatsapp.startsWith('*Kit 5 Cuecas')).toBe(true)
    expect(a.whatsapp.endsWith('alteração._')).toBe(true)
  })

  it('pin respeita os limites do Pinterest e leva a foto', () => {
    const longo = pinPinterest(produto({ nome: 'palavra '.repeat(40) }), LINK)
    expect(longo.titulo.length).toBeLessThanOrEqual(100)
    expect(a.pinterest.descricao.length).toBeLessThanOrEqual(500)
    expect(a.pinterest.imagem).toBe(p.imagens[0])
    expect(a.pinterest.link).toBe(LINK)
  })

  it('a fala do roteiro é escrita para ser lida em voz alta', () => {
    const cena = roteiroVideo(produto({ vendas: '1mil+' }))[2]
    expect(cena.tela).toBe('1mil+ vendidos · loja Compras Friburgo')
    expect(cena.fala).toBe('Mais de mil vendidos na loja Compras Friburgo.')
    expect(roteiroVideo(produto({ vendas: '' }))[2].fala).toBe('Da loja Compras Friburgo.')
    expect(roteiroVideo(produto({ loja: '' }))[2].fala).toBe('Mais de 100 mil vendidos.')
  })

  it('roteiro sem vendas nem loja pula a cena de prova social', () => {
    const cenas = roteiroVideo(produto({ vendas: '', loja: '' }))
    expect(cenas).toHaveLength(3)
    expect(cenas.at(-1).tela).toBe('Publicidade · link de afiliado')
  })
})

describe('scripts/marketing.js (R12)', () => {
  it('lê tarefa, --simular e --data', () => {
    expect(lerArgumentos(['rascunhar', '--simular', '--data', '2027-01-05'])).toEqual({
      tarefa: 'rascunhar',
      simular: true,
      data: '2027-01-05',
      erro: null,
    })
  })

  it('recusa data malformada e argumento desconhecido', () => {
    expect(lerArgumentos(['rascunhar', '--data', '5/1/2027']).erro).toMatch(/AAAA-MM-DD/)
    expect(lerArgumentos(['rascunhar', '--enviar']).erro).toMatch(/desconhecido/)
    expect(lerArgumentos([]).erro).toMatch(/tarefa/)
  })

  it('usa a data de Brasília, não a de UTC', () => {
    // 02h UTC de 1º/jan ainda é 31/dez em Brasília (UTC−3).
    expect(hojeEmBrasilia(new Date('2027-01-01T02:00:00Z'))).toBe('2026-12-31')
  })
})
