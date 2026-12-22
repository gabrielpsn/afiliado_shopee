// Seleção diária de ofertas do agente de marketing (R1 a R3).
//
// Funções puras: recebem catálogo, comissões e histórico já lidos e devolvem a
// escolha. Quem lê arquivo e decide a data é `scripts/marketing.js`.

import { MARKETING } from '../data/marketing.js'
import { vendasNumericas } from './busca.js'

/**
 * Estados do histórico que NÃO seguram o item fora da seleção. `expirado` é
 * rascunho que ninguém respondeu: o item não foi visto pelo público nem
 * recusado, então pode voltar. Recusado segura — sugerir de novo no dia
 * seguinte o que o Gabriel acabou de trocar só gera trabalho.
 */
const ESTADOS_LIVRES = new Set(['expirado'])

function numero(valor) {
  if (valor === null || valor === undefined || String(valor).trim() === '') return NaN
  return Number(String(valor).trim().replace(',', '.'))
}

/** Comissão estimada por venda, em reais, arredondada ao centavo. */
export function comissaoEmReais(preco, comissaoPct) {
  if (!Number.isFinite(preco) || !Number.isFinite(comissaoPct)) return NaN
  return Math.round(preco * comissaoPct) / 100
}

/**
 * R1. Devolve o motivo da exclusão, ou `null` se o produto pode ser anunciado.
 *
 * `conferencia` é a linha de `data/precos-shopee.csv` do item. Produto sem
 * ela não tem comissão conferida e fica de fora: a pontuação depende dela, e
 * deduzir a comissão seria anunciar às cegas.
 *
 * `data` é o dia da seleção (AAAA-MM-DD) e liga o corte de preço velho.
 */
export function motivoExclusao(produto, conferencia, { data, config = MARKETING } = {}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(data ?? ''))) {
    // Sem data o corte de preço velho não teria referência e passaria calado.
    throw new Error('a seleção precisa da data do dia (AAAA-MM-DD)')
  }
  if (!produto?.ativo || produto.pendente) return 'inativo ou pendente'
  if (produto.semFoto || !produto.imagens?.[0]) return 'sem foto'
  if (config.categoriasExcluidas.includes(produto.categoria)) return 'categoria excluída'
  // O anúncio sempre leva a data da conferência; sem ela não há anúncio.
  if (!produto.atualizadoEm) return 'sem data de conferência'
  if (diasEntre(produto.atualizadoEm, data) > config.precoMaxDias) return 'preço velho'
  if (!Number.isFinite(produto.preco) || produto.preco <= 0) return 'sem preço'
  if (!conferencia) return 'sem comissão conferida'
  if (String(conferencia.situacao ?? '').trim() !== 'ok') return 'fora da oferta'

  const pct = numero(conferencia.comissaoPct)
  if (!Number.isFinite(pct)) return 'sem comissão conferida'
  if (pct < config.comissaoPctMin) return 'comissão % baixa'
  if (comissaoEmReais(produto.preco, pct) < config.comissaoReaisMin) return 'comissão R$ baixa'

  return null
}

/**
 * R2. `comissão em R$ × log10(vendas + 10)`.
 *
 * O log achata as vendas: 100 mil vendidos não vale mil vezes 100 vendidos,
 * senão a seleção viraria sempre os mesmos campeões. O `+ 10` mantém o fator
 * em 1 para produto sem venda informada, em vez de zerar a pontuação.
 */
export function pontuar(produto, comissaoPct) {
  const vendas = Math.max(0, vendasNumericas(produto.vendas ?? ''))
  return comissaoEmReais(produto.preco, comissaoPct) * Math.log10(vendas + 10)
}

/** Ordem total: pontuação e, no empate, `itemId` e `slug`. Nunca depende da ordem de entrada. */
function compararCandidatos(a, b) {
  if (b.pontos !== a.pontos) return b.pontos - a.pontos
  const ia = String(a.produto.itemId ?? '')
  const ib = String(b.produto.itemId ?? '')
  if (ia !== ib) return ia < ib ? -1 : 1
  return a.produto.slug < b.produto.slug ? -1 : a.produto.slug > b.produto.slug ? 1 : 0
}

/**
 * Aplica R1 e R2 ao catálogo na data da seleção.
 *
 * `conferencias` é um `Map` itemId → linha de preço. Devolve os candidatos já
 * ordenados e a contagem de excluídos por motivo, para o terminal mostrar por
 * que o funil ficou do tamanho que ficou.
 */
export function prepararCandidatos(produtos, conferencias, { data, config = MARKETING } = {}) {

  const candidatos = []
  const excluidos = {}

  for (const produto of produtos) {
    const conferencia = conferencias.get(String(produto.itemId ?? ''))
    const motivo = motivoExclusao(produto, conferencia, { data, config })
    if (motivo) {
      excluidos[motivo] = (excluidos[motivo] ?? 0) + 1
      continue
    }

    const comissaoPct = numero(conferencia.comissaoPct)
    candidatos.push({
      produto,
      comissaoPct,
      comissaoReais: comissaoEmReais(produto.preco, comissaoPct),
      pontos: pontuar(produto, comissaoPct),
    })
  }

  candidatos.sort(compararCandidatos)
  return { candidatos, excluidos }
}

/** Dias entre duas datas ISO (AAAA-MM-DD), sem depender do fuso da máquina. */
export function diasEntre(isoAntes, isoDepois) {
  const [a, b] = [isoAntes, isoDepois].map((iso) => {
    const [ano, mes, dia] = String(iso).split('-').map(Number)
    return Date.UTC(ano, mes - 1, dia)
  })
  return Math.round((b - a) / 86400000)
}

/** itemIds que o histórico ainda segura fora da seleção na data dada. */
export function itensBloqueados(historico, data, config = MARKETING) {
  const bloqueados = new Set()
  for (const linha of historico) {
    if (ESTADOS_LIVRES.has(String(linha.estado ?? '').trim())) continue
    if (!linha.itemId || !linha.data) continue
    const dias = diasEntre(linha.data, data)
    if (dias >= 0 && dias < config.diasSemRepetir) bloqueados.add(String(linha.itemId))
  }
  return bloqueados
}

/**
 * R3. Escolhe as ofertas do dia a partir dos candidatos ordenados.
 *
 * Guloso de propósito: pega o melhor que ainda cabe. O resultado pode deixar um
 * dia com menos de `ofertasPorDia` se faltar categoria livre — melhor 2 boas
 * ofertas que quebrar a regra de variedade.
 */
export function selecionarDoDia(candidatos, { historico = [], data, config = MARKETING } = {}) {
  const bloqueados = itensBloqueados(historico, data, config)
  const porCategoria = new Map()
  const escolhidos = []

  for (const c of candidatos) {
    if (escolhidos.length >= config.ofertasPorDia) break
    if (bloqueados.has(String(c.produto.itemId))) continue
    const usadas = porCategoria.get(c.produto.categoria) ?? 0
    if (usadas >= config.maxPorCategoria) continue

    porCategoria.set(c.produto.categoria, usadas + 1)
    escolhidos.push(c)
  }

  return escolhidos
}
