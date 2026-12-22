// Textos do anúncio por canal (R5, R10).
//
// Todo texto sai de modelo fixo preenchido só com dado do catálogo. Nenhuma
// palavra descreve o produto além do nome dele: adjetivo, benefício ou
// "menor preço" seriam afirmações que o catálogo não sustenta (CDC, art. 6º III).
// Campo vazio remove a linha inteira, nunca vira texto de preenchimento.

import { AVISO_PUBLICIDADE, MARKETING } from '../data/marketing.js'
import { formatNumero } from './format.js'

/** Pontuação que sobra no fim do nome da Shopee ("Fitness.", "Kit -"). */
const PONTA_SOLTA = /[\s.,;:\-–—/|+&(]+$/

/**
 * Separador entre o nome e a lista de especificações ("MÁQUINA DE GELO ZB02 |
 * 1,3 L | 110v"). Exige espaço dos dois lados: "Wi-Fi" e "12 KG/DIA" não são
 * separadores.
 */
const SEPARADOR = /\s+[|–—-]\s+/

/** Menos que isto antes do separador é marca solta ("HP | Impressora…"), não nome. */
const PALAVRAS_MIN_ANTES_DO_SEPARADOR = 2

/**
 * Encurta o nome cortando do fim.
 *
 * Nome que não cabe é cortado primeiro no separador, se houver: cortar palavra
 * a palavra parava no meio da lista de especificações ("… 12 KG/DIA | 1,3 L").
 * Depois, se ainda não couber, corta palavras do fim.
 *
 * Nunca acrescenta nada — nem reticências: "..." sugere que existe um nome
 * maior escondido, e o nome curto precisa se sustentar sozinho. Se a primeira
 * palavra já passa do limite, ela vai inteira; cortar no meio dela trocaria a
 * palavra por outra.
 */
export function nomeCurto(nome, max = MARKETING.nomeCurtoMax) {
  let limpo = String(nome ?? '').trim().replace(/\s+/g, ' ')
  if (limpo.replace(PONTA_SOLTA, '').length > max) {
    const antes = limpo.split(SEPARADOR)[0]
    if (antes.split(' ').filter(Boolean).length >= PALAVRAS_MIN_ANTES_DO_SEPARADOR) limpo = antes
  }

  const palavras = limpo.split(' ').filter(Boolean)
  if (!palavras.length) return ''

  let texto = palavras.join(' ').replace(PONTA_SOLTA, '')
  let n = palavras.length
  while (texto.length > max && n > 1) {
    n--
    texto = palavras.slice(0, n).join(' ').replace(PONTA_SOLTA, '')
  }
  return texto || palavras[0]
}

/** 64.99 → "64,99". Sem o "R$" do Intl, que vem com espaço inseparável. */
export function precoTexto(preco) {
  return formatNumero(preco, 2)
}

/** "2026-12-07" → "07/12/2026". */
export function dataTexto(iso) {
  const [ano, mes, dia] = String(iso ?? '').split('-')
  if (!ano || !mes || !dia) return ''
  return `${dia}/${mes}/${ano}`
}

/** "10mil+ vendidos · loja X", sem a metade que faltar; vazio se faltar tudo. */
function linhaProvaSocial(produto) {
  const partes = []
  if (String(produto.vendas ?? '').trim()) partes.push(`${String(produto.vendas).trim()} vendidos`)
  if (String(produto.loja ?? '').trim()) partes.push(`loja ${String(produto.loja).trim()}`)
  return partes.join(' · ')
}

/**
 * Vendas para ler em voz alta: "1mil+" → "mais de mil vendidos". Formato que
 * não for o da Shopee ("N", "Nmil+", "Nmi+") volta como está, sem adivinhar.
 */
export function vendasFaladas(vendas) {
  const texto = String(vendas ?? '').trim()
  if (!texto) return ''

  const [, numero, unidade] = texto.match(/^(\d+)(mil|mi)?(\+)?$/i) ?? []
  if (!numero) return `${texto} vendidos`

  const n = Number(numero)
  const u = unidade?.toLowerCase()
  if (u === 'mil') return n === 1 ? 'mais de mil vendidos' : `mais de ${n} mil vendidos`
  if (u === 'mi') return n === 1 ? 'mais de 1 milhão de vendidos' : `mais de ${n} milhões de vendidos`
  return n === 1 ? '1 vendido' : `${n} vendidos`
}

/** "Mais de mil vendidos na loja X." — a frase da cena de prova social. */
function falaProvaSocial(produto) {
  const vendas = vendasFaladas(produto.vendas)
  const loja = String(produto.loja ?? '').trim()
  const frase = vendas && loja ? `${vendas} na loja ${loja}` : vendas || (loja ? `da loja ${loja}` : '')
  return frase ? `${frase[0].toUpperCase()}${frase.slice(1)}.` : ''
}

function rodape(produto) {
  return `${AVISO_PUBLICIDADE}. Preço conferido em ${dataTexto(produto.atualizadoEm)}, sujeito a alteração.`
}

/**
 * Junta as linhas tirando as vazias. Um `null` marca separação de bloco; dois
 * blocos nunca ficam colados nem separados por mais de uma linha em branco.
 */
function montar(blocos) {
  return blocos
    .map((bloco) => bloco.filter((l) => String(l ?? '').trim()).join('\n'))
    .filter(Boolean)
    .join('\n\n')
}

function exigir(produto, link, { semLink = false } = {}) {
  const faltando = ['nome', 'preco', 'atualizadoEm'].filter((c) =>
    c === 'preco' ? !Number.isFinite(produto?.preco) : !String(produto?.[c] ?? '').trim()
  )
  if (!semLink && !link) faltando.push('link')
  if (faltando.length) {
    // Anúncio sem preço ou sem data viola a regra do preço de referência; o
    // erro aparece aqui para não sair um texto com buraco.
    throw new Error(`anúncio sem ${faltando.join(', ')}: ${produto?.slug ?? '?'}`)
  }
}

/** Modelo da spec, linha por linha. */
export function textoTelegram(produto, link) {
  exigir(produto, link)
  return montar([
    [`🛒 ${nomeCurto(produto.nome)}`],
    [`R$ ${precoTexto(produto.preco)} na Shopee`, linhaProvaSocial(produto)],
    [`👉 ${link}`],
    [rodape(produto)],
  ])
}

/** Mesmo conteúdo do Telegram, na marcação do WhatsApp (*negrito*, _itálico_). */
export function textoWhatsapp(produto, link) {
  exigir(produto, link)
  return montar([
    [`*${nomeCurto(produto.nome)}*`],
    [`R$ ${precoTexto(produto.preco)} na Shopee`, linhaProvaSocial(produto)],
    [link],
    [`_${rodape(produto)}_`],
  ])
}

/** Recorta no limite do Pinterest sem partir palavra. */
function caber(texto, max) {
  if (texto.length <= max) return texto
  const corte = texto.slice(0, max)
  const espaco = corte.lastIndexOf(' ')
  return (espaco > 0 ? corte.slice(0, espaco) : corte).replace(PONTA_SOLTA, '')
}

/**
 * Pin: título, descrição, link e imagem. O título é o nome completo — no
 * Pinterest ele é busca, e a palavra-chave da Shopee ajuda a achar o pin.
 * O aviso vai no começo da descrição para não ser o pedaço cortado.
 */
export function pinPinterest(produto, link) {
  exigir(produto, link)
  const prova = linhaProvaSocial(produto)
  const descricao = [
    `${AVISO_PUBLICIDADE}.`,
    `R$ ${precoTexto(produto.preco)} na Shopee${prova ? ` · ${prova}` : ''}.`,
    `Preço conferido em ${dataTexto(produto.atualizadoEm)}, sujeito a alteração.`,
  ].join(' ')

  return {
    titulo: caber(String(produto.nome).trim().replace(/\s+/g, ' '), MARKETING.pinterestTituloMax),
    descricao: caber(descricao, MARKETING.pinterestDescricaoMax),
    link,
    imagem: produto.imagens?.[0] ?? null,
  }
}

/**
 * Roteiro de vídeo curto, cena a cena. Fala só o que o card mostra; não há
 * "eu testei" nem depoimento, porque ninguém testou.
 */
export function roteiroVideo(produto) {
  exigir(produto, null, { semLink: true })
  const nome = nomeCurto(produto.nome)
  const preco = `R$ ${precoTexto(produto.preco)}`
  const prova = linhaProvaSocial(produto)

  const cenas = [
    { tempo: '0–3s', tela: nome, fala: `Na Shopee: ${nome}.` },
    {
      tempo: '3–7s',
      tela: preco,
      fala: `${preco}, preço conferido em ${dataTexto(produto.atualizadoEm)}.`,
    },
  ]
  // A tela repete o card; a fala é escrita para o ouvido, sem "·" nem "1mil+".
  if (prova) cenas.push({ tempo: '7–10s', tela: prova, fala: falaProvaSocial(produto) })
  cenas.push({ tempo: cenas.length === 3 ? '10–13s' : '7–10s', tela: AVISO_PUBLICIDADE, fala: 'Link na descrição.' })

  return cenas
}

export function roteiroTexto(cenas) {
  return cenas.map((c) => `[${c.tempo}] tela: ${c.tela}\n         fala: ${c.fala}`).join('\n')
}

/**
 * Todos os textos de uma oferta. `links` tem um link por canal; até a etapa 2
 * (links com `subIds`) o script passa o `linkAfiliado` do catálogo nos três.
 */
export function montarAnuncios(produto, links) {
  return {
    telegram: textoTelegram(produto, links.telegram),
    whatsapp: textoWhatsapp(produto, links.whatsapp),
    pinterest: pinPinterest(produto, links.pinterest),
    roteiro: roteiroVideo(produto),
  }
}
