// Resumo semanal de vendas e comissão por canal (R11).
//
// Funções puras. Os valores só saem daqui para a mensagem privada do Gabriel:
// nunca para log, commit ou artefato do Actions (o repositório é público).

import { CANAIS } from '../data/marketing.js'
import { formatNumero } from './format.js'

const DIA = 86400

/**
 * Semana anterior completa, de segunda a domingo, no horário de Brasília.
 *
 * Brasília é UTC−3 o ano todo desde 2019 (sem horário de verão), então o
 * deslocamento fixo é exato. `hoje` é AAAA-MM-DD em Brasília.
 */
export function semanaAnterior(hoje) {
  const [ano, mes, dia] = String(hoje).split('-').map(Number)
  const meiaNoiteUtc = Date.UTC(ano, mes - 1, dia) / 1000
  const diaDaSemana = new Date(meiaNoiteUtc * 1000).getUTCDay() // 0 = domingo
  const desdeSegunda = (diaDaSemana + 6) % 7
  const segundaPassada = meiaNoiteUtc - (desdeSegunda + 7) * DIA
  const iso = (s) => new Date(s * 1000).toISOString().slice(0, 10)
  return {
    de: iso(segundaPassada),
    ate: iso(segundaPassada + 6 * DIA),
    // 00:00 de segunda a 23:59:59 de domingo em Brasília (UTC−3).
    inicio: segundaPassada + 3 * 3600,
    fim: segundaPassada + 7 * DIA + 3 * 3600 - 1,
  }
}

/**
 * Canal de uma conversão pelo `utmContent`.
 *
 * Procura um pedaço no formato `tg20261222` com prefixo de canal conhecido.
 * Venda sem subId do agente (link do site, link antigo do catálogo) cai em
 * `outros` — ela existe e entra no total, só não é de um canal do agente.
 */
export function canalDoUtm(utmContent, canais = CANAIS) {
  const pedacos = String(utmContent ?? '').split(/[^A-Za-z0-9]+/).filter(Boolean)
  for (const p of pedacos) {
    const m = p.match(/^([a-z]+)\d{8}$/)
    const canal = m && canais.find((c) => c.prefixoSubId === m[1])
    if (canal) return canal.id
  }
  return 'outros'
}

/** "12.3456" → 1235 centavos. Soma em centavos para não acumular erro de ponto flutuante. */
function centavos(valor) {
  const n = Number(valor)
  return Number.isFinite(n) ? Math.round(n * 100) : 0
}

/** Conversão em que todo pedido foi cancelado: fica fora da soma, mas é contada. */
export function cancelada(conversao) {
  const pedidos = conversao?.orders ?? []
  return pedidos.length > 0 && pedidos.every((o) => o.orderStatus === 'CANCELLED')
}

/**
 * Soma por canal. Devolve uma linha por canal configurado (mesmo zerada, para o
 * Gabriel ver que o canal não vendeu) mais `outros` quando houver.
 *
 * `comissao` usa `netCommission`: o que fica para o afiliado depois de taxa de
 * agência. Sem agência, é igual a `totalCommission`.
 */
export function resumirPorCanal(conversoes, canais = CANAIS) {
  const linhas = new Map([...canais.map((c) => [c.id, c.nome]), ['outros', 'Site e outros']].map(([id, nome]) => [id, { id, nome, pedidos: 0, itens: 0, comissao: 0, cancelados: 0 }]))

  for (const c of conversoes ?? []) {
    const linha = linhas.get(canalDoUtm(c.utmContent, canais))
    if (cancelada(c)) {
      linha.cancelados += 1
      continue
    }
    const vivos = (c.orders ?? []).filter((o) => o.orderStatus !== 'CANCELLED')
    linha.pedidos += vivos.length
    linha.itens += vivos.reduce((s, o) => s + (o.items ?? []).reduce((t, i) => t + (Number(i.qty) || 0), 0), 0)
    linha.comissao += centavos(c.netCommission ?? c.totalCommission)
  }

  return [...linhas.values()].filter((l) => l.id !== 'outros' || l.pedidos || l.cancelados)
}

function reais(centavosTotal) {
  return `R$ ${formatNumero(centavosTotal / 100, 2)}`
}

function dataCurta(iso) {
  const [, mes, dia] = iso.split('-')
  return `${dia}/${mes}`
}

/** Texto da mensagem privada. `publicadas` é quantas ofertas saíram no canal na semana. */
export function textoResumo(periodo, linhas, { publicadas = null } = {}) {
  const total = linhas.reduce((s, l) => ({ pedidos: s.pedidos + l.pedidos, itens: s.itens + l.itens, comissao: s.comissao + l.comissao, cancelados: s.cancelados + l.cancelados }), { pedidos: 0, itens: 0, comissao: 0, cancelados: 0 })
  const plural = (n, um, varios) => `${n} ${n === 1 ? um : varios}`

  const partes = [`Resumo da semana ${dataCurta(periodo.de)} a ${dataCurta(periodo.ate)}`, '']
  for (const l of linhas) {
    partes.push(`${l.nome}: ${plural(l.pedidos, 'pedido', 'pedidos')} · ${plural(l.itens, 'item', 'itens')} · ${reais(l.comissao)}`)
  }
  partes.push('', `Total: ${plural(total.pedidos, 'pedido', 'pedidos')} · ${reais(total.comissao)}`)
  if (total.cancelados) partes.push(`Cancelados: ${total.cancelados} (fora da soma)`)
  if (publicadas !== null) partes.push(`Ofertas publicadas no canal: ${publicadas}`)
  partes.push('', 'Comissão estimada por data de compra; muda até o pedido ser concluído.')
  return partes.join('\n')
}

/** Ofertas que foram ao canal na semana, pelo histórico. */
export function publicadasNoPeriodo(historico, periodo) {
  return new Set(historico.filter((l) => l.canal === 'telegram' && l.estado === 'publicado' && l.data >= periodo.de && l.data <= periodo.ate).map((l) => l.id)).size
}
