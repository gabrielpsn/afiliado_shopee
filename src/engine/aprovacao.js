// Aprovação dos rascunhos e estado do histórico de publicações (R7, R9).
//
// Funções puras: recebem o histórico (linhas de `data/marketing/publicacoes.csv`
// já lidas) e as mensagens do Telegram já baixadas, e devolvem o histórico novo.
// Quem envia, grava e faz commit é `scripts/marketing.js`.
//
// Uma linha por oferta e canal. O `id` (`2026-12-22-1`) é o mesmo nos três
// canais da oferta: é o número que o Gabriel usa em `aprovar 1 3`.

export const COLUNAS_HISTORICO = [
  'id',
  'data',
  'itemId',
  'slug',
  'canal',
  'subId',
  'link',
  'preco',
  'estado',
  'mensagemId',
  'atualizadoEm',
]

/**
 * Transições permitidas. Qualquer outra é ignorada: uma mensagem antiga
 * reprocessada ("aprovar 1" depois de publicado) não pode voltar o estado.
 *
 * `aprovado` com `mensagemId` nos canais manuais (WhatsApp, Pinterest) quer
 * dizer "texto entregue ao Gabriel para postar"; o agente não publica lá.
 */
const TRANSICOES = {
  rascunho: ['aprovado', 'recusado', 'expirado'],
  aprovado: ['enviando', 'falhou'],
  enviando: ['publicado', 'falhou'],
  publicado: [],
  recusado: [],
  expirado: [],
  falhou: [],
}

export function podeMudar(de, para) {
  return (TRANSICOES[de] ?? []).includes(para)
}

/** Data AAAA-MM-DD em Brasília a partir de segundos Unix (o `date` do Telegram). */
export function dataEmBrasilia(segundos) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date(segundos * 1000))
}

export function idDaOferta(data, numero) {
  return `${data}-${numero}`
}

/** Número da oferta dentro do dia: `2026-12-22-3` → 3. */
export function numeroDaOferta(id) {
  const m = String(id ?? '').match(/-(\d+)$/)
  return m ? Number(m[1]) : null
}

/**
 * Lê uma resposta do Gabriel.
 *
 *   aprovar 1 3   aprovar 1,3   aprovar todos
 *   trocar 2
 *   pular
 *
 * Caixa e acento não importam ("Aprovar", "PULAR"). Texto que não é comando
 * volta como `desconhecido`, para o agente responder com a ajuda em vez de
 * adivinhar.
 */
export function interpretarComando(texto) {
  const limpo = String(texto ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
  const [verbo, ...resto] = limpo.split(/[\s,;]+/).filter(Boolean)

  if (verbo === 'pular' && resto.length === 0) return { acao: 'pular' }

  if (verbo === 'aprovar' || verbo === 'trocar') {
    if (verbo === 'aprovar' && resto.length === 1 && ['todos', 'todas', 'tudo'].includes(resto[0])) {
      return { acao: 'aprovar', todos: true, numeros: [] }
    }
    const numeros = resto.map(Number)
    if (numeros.length && numeros.every((n) => Number.isInteger(n) && n > 0)) {
      return { acao: verbo, todos: false, numeros: [...new Set(numeros)].sort((a, b) => a - b) }
    }
  }

  return { acao: 'desconhecido' }
}

/**
 * Mensagens de texto do Gabriel, em conversa privada, na ordem em que chegaram.
 *
 * Mensagem de qualquer outra pessoa, de grupo ou de canal é descartada aqui:
 * o bot é público no Telegram e qualquer um pode escrever "aprovar 1" para ele.
 */
export function mensagensDoDono(atualizacoes, donoId) {
  const dono = String(donoId ?? '')
  if (!dono) return []

  return (atualizacoes ?? [])
    .filter((u) => {
      const m = u?.message
      return m && m.chat?.type === 'private' && String(m.from?.id) === dono && String(m.chat?.id) === dono && typeof m.text === 'string'
    })
    .sort((a, b) => a.update_id - b.update_id)
    .map((u) => ({ updateId: u.update_id, data: dataEmBrasilia(u.message.date), texto: u.message.text }))
}

/** Maior `update_id` + 1: o offset que confirma a leitura ao Telegram. */
export function proximoOffset(atualizacoes) {
  const ids = (atualizacoes ?? []).map((u) => u?.update_id).filter(Number.isInteger)
  return ids.length ? Math.max(...ids) + 1 : null
}

function mudar(linha, estado, agora, extra = {}) {
  return { ...linha, ...extra, estado, atualizadoEm: agora }
}

/** Rascunho de dia anterior vira `expirado`: sem resposta, nada é publicado. */
export function expirarRascunhos(historico, hoje, agora) {
  return historico.map((l) => (l.estado === 'rascunho' && l.data < hoje ? mudar(l, 'expirado', agora) : l))
}

/** Números das ofertas do dia, em ordem. */
export function ofertasDoDia(historico, data) {
  const ids = new Set(historico.filter((l) => l.data === data).map((l) => l.id))
  return [...ids].sort((a, b) => numeroDaOferta(a) - numeroDaOferta(b))
}

/**
 * Aplica um comando aos rascunhos do dia em que a mensagem foi enviada.
 *
 * O dia vem da mensagem, não do relógio: "aprovar 1" mandado às 23h de ontem e
 * lido às 12h de hoje fala do rascunho 1 de ontem (já expirado), não do de hoje.
 *
 * Devolve `{ historico, aprovados, recusados, trocar, avisos }`, com números de
 * oferta. `trocar` só marca a oferta como recusada; quem escolhe a substituta
 * é o script, porque isso precisa da seleção e da API.
 */
export function aplicarComando(historico, comando, data, agora) {
  const resultado = { historico, aprovados: [], recusados: [], trocar: [], avisos: [] }
  const doDia = historico.filter((l) => l.data === data)
  if (!doDia.length) {
    resultado.avisos.push(`não há rascunhos de ${data}`)
    return resultado
  }

  const emRascunho = new Set(doDia.filter((l) => l.estado === 'rascunho').map((l) => numeroDaOferta(l.id)))
  let alvo
  if (comando.acao === 'pular' || comando.todos) alvo = [...emRascunho].sort((a, b) => a - b)
  else alvo = comando.numeros

  const novoEstado = comando.acao === 'aprovar' ? 'aprovado' : 'recusado'
  const mudaram = new Set()
  for (const n of alvo) {
    if (!emRascunho.has(n)) {
      const existe = doDia.some((l) => numeroDaOferta(l.id) === n)
      resultado.avisos.push(existe ? `oferta ${n} não está mais em rascunho` : `oferta ${n} não existe`)
      continue
    }
    mudaram.add(idDaOferta(data, n))
    if (comando.acao === 'aprovar') resultado.aprovados.push(n)
    else if (comando.acao === 'trocar') resultado.trocar.push(n)
    else resultado.recusados.push(n)
  }

  resultado.historico = historico.map((l) =>
    mudaram.has(l.id) && podeMudar(l.estado, novoEstado) ? mudar(l, novoEstado, agora) : l
  )
  return resultado
}

/**
 * Ofertas aprovadas cujo anúncio no Telegram ainda não saiu (R9).
 *
 * É a lista que `publicar` percorre. Uma oferta já `publicado` ou presa em
 * `enviando` não volta aqui, então rodar duas vezes não duplica o post.
 */
export function aPublicar(historico) {
  return [...new Set(historico.filter((l) => l.canal === 'telegram' && l.estado === 'aprovado').map((l) => l.id))]
}

/**
 * Ofertas já publicadas no Telegram cujos textos de WhatsApp e Pinterest ainda
 * não foram entregues ao Gabriel (R10). O `mensagemId` na linha do canal manual
 * é a marca de entrega; sem ele, a próxima execução tenta de novo.
 */
export function aEntregar(historico) {
  const publicadas = new Set(historico.filter((l) => l.canal === 'telegram' && l.estado === 'publicado').map((l) => l.id))
  return [
    ...new Set(
      historico
        .filter((l) => publicadas.has(l.id) && l.canal !== 'telegram' && l.estado === 'aprovado' && !l.mensagemId)
        .map((l) => l.id)
    ),
  ]
}

/** Linhas presas em `enviando`: a execução caiu entre o commit e o envio. */
export function presasEnviando(historico) {
  return historico.filter((l) => l.estado === 'enviando')
}

/** Muda o estado das linhas da oferta, só onde a transição é válida. */
export function mudarOferta(historico, id, estado, agora, { canal = null, extra = {} } = {}) {
  return historico.map((l) =>
    l.id === id && (!canal || l.canal === canal) && podeMudar(l.estado, estado) ? mudar(l, estado, agora, extra) : l
  )
}

/** Grava `mensagemId` sem mudar estado (texto do canal manual entregue ao Gabriel). */
export function marcarEntregue(historico, id, canal, mensagemId, agora) {
  return historico.map((l) =>
    l.id === id && l.canal === canal ? { ...l, mensagemId: String(mensagemId), atualizadoEm: agora } : l
  )
}

/** Linhas novas de uma oferta, uma por canal, todas em `rascunho`. */
export function linhasDaOferta({ data, numero, produto, links, subIds, canais, agora }) {
  return canais.map((c) => ({
    id: idDaOferta(data, numero),
    data,
    itemId: String(produto.itemId),
    slug: produto.slug,
    canal: c.id,
    subId: subIds?.[c.id] ?? '',
    link: links[c.id],
    preco: String(produto.preco),
    estado: 'rascunho',
    mensagemId: '',
    atualizadoEm: agora,
  }))
}
