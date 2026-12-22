// Agente de marketing: escolhe as ofertas do dia, pede aprovação e publica.
//
//   npm run marketing -- rascunhar              # 7h: expira, seleciona, manda rascunhos ao Gabriel
//   npm run marketing -- publicar               # 12h e 19h: lê as respostas e publica os aprovados
//   npm run marketing -- resumo                 # segunda 10h: vendas e comissão da semana, por canal
//   npm run marketing -- rascunhar --simular    # tudo no terminal; não envia nem grava nada (R12)
//   npm run marketing -- publicar --simular
//   npm run marketing -- rascunhar --simular --data 2027-01-05
//
// Nada vai ao canal sem um "aprovar" do Gabriel, vindo da conversa privada com o
// bot (TELEGRAM_DONO_ID). Mensagem de qualquer outra pessoa é ignorada.
//
// Ordem de gravação (o histórico é o único estado, e mora no git):
//   - a decisão do Gabriel é gravada e commitada ANTES de confirmar a leitura ao
//     Telegram; confirmar antes e cair no meio perderia o "aprovar";
//   - a oferta vai para `enviando`, com commit, ANTES do envio ao canal. Se a
//     execução cair aí, a próxima não reenvia: marca `falhou` e avisa.
// O commit só acontece com MARKETING_COMMIT=1 (o workflow liga); localmente o
// script só grava o CSV.
//
// O agente nunca escreve em `data/produtos.csv` nem em `src/data/products.js`.

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { parseCsv, formatarLinhaCsv } from './from-csv.js'
import { getActiveProducts, getCategoria } from '../src/engine/catalog.js'
import { prepararCandidatos, selecionarDoDia } from '../src/engine/selecao.js'
import { montarAnuncios, roteiroTexto, textoTelegram } from '../src/engine/anuncio.js'
import { buildAffiliateLink, isValidAffiliateLink } from '../src/engine/links.js'
import { formatNumero } from '../src/engine/format.js'
import {
  subIdDoCanal,
  urlDeOrigem,
  corpoShortLink,
  extrairShortLink,
  corpoOfertaPorItem,
  extrairOfertas,
  precoDaOferta,
  corpoConversoes,
  extrairConversoes,
} from '../src/engine/shopee-api.js'
import { semanaAnterior, resumirPorCanal, textoResumo, publicadasNoPeriodo } from '../src/engine/resumo.js'
import {
  COLUNAS_HISTORICO,
  expirarRascunhos,
  interpretarComando,
  mensagensDoDono,
  proximoOffset,
  aplicarComando,
  aPublicar,
  aEntregar,
  presasEnviando,
  mudarOferta,
  marcarEntregue,
  linhasDaOferta,
  numeroDaOferta,
} from '../src/engine/aprovacao.js'
import { consultarApi, CredencialInvalida } from './shopee-cliente.js'
import { criarTelegram } from './telegram-cliente.js'
import { MARKETING, CANAIS } from '../src/data/marketing.js'

const RAIZ = dirname(dirname(fileURLToPath(import.meta.url)))
const CSV_PRECOS = join(RAIZ, 'data/precos-shopee.csv')
const CSV_HISTORICO = join(RAIZ, 'data/marketing/publicacoes.csv')

const TAREFAS = ['rascunhar', 'publicar', 'resumo']

export const AJUDA = 'Responda com:\n• aprovar 1 3 (ou aprovar todos)\n• trocar 2\n• pular\n\nSem resposta, nada é publicado e os rascunhos expiram amanhã às 7h.'

export function lerArgumentos(argv) {
  const opcoes = { tarefa: null, simular: false, data: null, erro: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (TAREFAS.includes(a)) opcoes.tarefa = a
    else if (a === '--simular') opcoes.simular = true
    else if (a === '--data') opcoes.data = argv[++i] ?? ''
    else opcoes.erro = `argumento desconhecido: ${a}`
  }
  if (!opcoes.tarefa && !opcoes.erro) opcoes.erro = `informe a tarefa: ${TAREFAS.join(', ')}`
  if (opcoes.data !== null && !/^\d{4}-\d{2}-\d{2}$/.test(opcoes.data)) {
    opcoes.erro = '--data precisa ser AAAA-MM-DD'
  }
  return opcoes
}

/**
 * Data de hoje em Brasília. O Actions roda em UTC: às 22h de Brasília já é o
 * dia seguinte lá, e a regra dos 30 dias contaria um dia a mais.
 */
export function hojeEmBrasilia(agora = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(agora)
}

async function lerCsvOuVazio(caminho) {
  try {
    return parseCsv(await readFile(caminho, 'utf8')).linhas
  } catch (erro) {
    if (erro.code === 'ENOENT') return []
    throw erro
  }
}

function moeda(valor) {
  return `R$ ${formatNumero(valor, 2)}`
}

function titulo(texto) {
  return `\n── ${texto} ${'─'.repeat(Math.max(0, 66 - texto.length))}`
}

/**
 * Um link rastreado por canal (R4). Devolve `{ links, subIds }` ou `{ erro }`.
 *
 * `consultar` é injetável para o teste rodar sem rede. Falha em qualquer canal
 * descarta a oferta inteira: anunciar com dois canais rastreados e um não
 * deixaria o resumo semanal mentindo sobre o terceiro.
 */
export async function gerarLinks(produto, data, { consultar }) {
  const origem = urlDeOrigem(produto.urlPublica)
  if (!origem) return { erro: `urlPublica fora do formato: "${produto.urlPublica}"` }

  const links = {}
  const subIds = {}
  for (const canal of CANAIS) {
    const subId = subIdDoCanal(canal.prefixoSubId, data)
    const r = await consultar(corpoShortLink(origem, [subId]))
    if (r.tipo !== 'ok') return { erro: `${canal.nome}: API respondeu ${r.tipo}${r.codigo ? ` ${r.codigo}` : ''}` }

    const { link, erro } = extrairShortLink(r.corpo, produto.itemId)
    if (erro) return { erro: `${canal.nome}: ${erro}` }
    if (!isValidAffiliateLink(link).valido) return { erro: `${canal.nome}: link reprovado (${link})` }

    links[canal.id] = link
    subIds[canal.id] = subId
  }
  return { links, subIds }
}

/**
 * R8. Confere na Shopee, na hora de publicar, se a oferta segue no ar com o
 * mesmo preço do rascunho aprovado.
 *
 * `{ ok: true }`, `{ erro }` (não publica e avisa) ou `{ transitorio: true }`
 * (API não respondeu: a oferta fica aprovada e a próxima execução tenta de novo).
 */
export async function reconferir(itemId, precoAprovado, { consultar }) {
  const r = await consultar(corpoOfertaPorItem(itemId))
  if (r.tipo === 'transitorio') return { transitorio: true }
  if (r.tipo !== 'ok') return { erro: `API respondeu erro ${r.codigo ?? ''}`.trim() }

  const oferta = extrairOfertas(r.corpo).ofertas.find((o) => String(o.itemId) === String(itemId))
  if (!oferta) return { erro: 'a oferta saiu do programa de afiliados' }
  const preco = precoDaOferta(oferta)
  if (!preco) return { erro: 'a Shopee não informou o preço' }
  if (Math.abs(preco.preco - precoAprovado) >= 0.01) {
    return { erro: `o preço mudou de ${moeda(precoAprovado)} para ${moeda(preco.preco)}` }
  }
  return { ok: true }
}

/** Link do catálogo nos três canais, só para o modo de teste sem credencial. */
function linksDoCatalogo(produto) {
  const link = buildAffiliateLink(produto)
  return Object.fromEntries(CANAIS.map((c) => [c.id, link]))
}

function imprimirOferta(numero, c, { links, subIds }) {
  const p = c.produto
  const anuncios = montarAnuncios(p, links)
  const categoria = getCategoria(p.categoria)?.nome ?? p.categoria

  console.log(`\n${'═'.repeat(70)}`)
  console.log(`OFERTA ${numero} · ${categoria}`)
  console.log(`  ${p.nome}`)
  console.log(`  itemId ${p.itemId} · comissão ${formatNumero(c.comissaoPct, 0)}% ≈ ${moeda(c.comissaoReais)} por venda · pontuação ${formatNumero(c.pontos, 2)}`)
  console.log(`  foto: ${p.imagens[0]}`)
  if (subIds) {
    console.log(`  links: ${CANAIS.map((canal) => `${canal.nome} ${subIds[canal.id]} ${links[canal.id]}`).join('\n         ')}`)
  } else {
    console.log('  links: do catálogo, SEM subId (falta SHOPEE_APP_ID/SHOPEE_APP_SECRET)')
  }

  console.log(titulo('Telegram'))
  console.log(anuncios.telegram)
  console.log(titulo('WhatsApp'))
  console.log(anuncios.whatsapp)
  console.log(titulo('Pinterest'))
  console.log(`título:    ${anuncios.pinterest.titulo}`)
  console.log(`descrição: ${anuncios.pinterest.descricao}`)
  console.log(`link:      ${anuncios.pinterest.link}`)
  console.log(`imagem:    ${anuncios.pinterest.imagem}`)
  console.log(titulo('Roteiro de vídeo'))
  console.log(roteiroTexto(anuncios.roteiro))
}

/** R6: legenda do rascunho que vai ao Gabriel, com a comissão estimada. */
export function legendaRascunho(numero, candidato, textoAnuncio) {
  const pct = formatNumero(candidato.comissaoPct, 0)
  return `Rascunho ${numero} · comissão ≈ ${moeda(candidato.comissaoReais)} por venda (${pct}%)\n\n${textoAnuncio}`
}

/** Textos dos canais manuais (R10), cada um pronto para copiar. */
export function textosManuais(produto, links) {
  const a = montarAnuncios(produto, links)
  return {
    whatsapp: a.whatsapp,
    pinterest: `${a.pinterest.titulo}\n\n${a.pinterest.descricao}\n\n${a.pinterest.link}`,
    roteiro: `Roteiro de vídeo\n\n${roteiroTexto(a.roteiro)}`,
  }
}

function linksDasLinhas(linhas) {
  return Object.fromEntries(linhas.map((l) => [l.canal, l.link]))
}

// --- rascunhar --------------------------------------------------------------

/**
 * Expira rascunhos antigos, seleciona as ofertas do dia, grava e manda ao
 * Gabriel (R6). Rodar duas vezes no mesmo dia não cria uma segunda rodada.
 *
 * `ctx`: { data, agora, historico, candidatos, consultar, telegram, donoId, persistir, log }
 */
export async function executarRascunhar(ctx) {
  const { data, agora, telegram, donoId, persistir, log } = ctx
  let historico = expirarRascunhos(ctx.historico, data, agora)

  if (historico.some((l) => l.data === data)) {
    log(`rascunhos de ${data} já existem; nada a fazer.`)
    await persistir(historico, `expira rascunhos antigos (${data})`)
    return { historico, enviados: 0 }
  }

  const escolhidos = selecionarDoDia(ctx.candidatos, { historico, data })
  const prontos = []
  for (const c of escolhidos) {
    const r = await gerarLinks(c.produto, data, { consultar: ctx.consultar })
    if (r.erro) {
      log(`item ${c.produto.itemId} fora: link rastreado falhou (${r.erro})`)
      continue
    }
    prontos.push({ candidato: c, ...r })
  }

  prontos.forEach((p, i) => {
    historico = [
      ...historico,
      ...linhasDaOferta({ data, numero: i + 1, produto: p.candidato.produto, links: p.links, subIds: p.subIds, canais: CANAIS, agora }),
    ]
  })
  await persistir(historico, `rascunhos de ${data}`)

  if (!prontos.length) {
    await telegram.texto(donoId, `Nenhuma oferta elegível em ${data}.`)
    return { historico, enviados: 0 }
  }

  for (const [i, p] of prontos.entries()) {
    const produto = p.candidato.produto
    const legenda = legendaRascunho(i + 1, p.candidato, textoTelegram(produto, p.links.telegram))
    await telegram.foto(donoId, produto.imagens[0], legenda)
  }
  await telegram.texto(donoId, AJUDA)
  log(`${prontos.length} rascunho(s) enviados: ${prontos.map((p, i) => `${data}-${i + 1} (item ${p.candidato.produto.itemId})`).join(', ')}`)
  return { historico, enviados: prontos.length }
}

// --- publicar ---------------------------------------------------------------

/**
 * Substituta para "trocar N": a melhor candidata que ainda respeita os 30 dias
 * e não repete categoria das ofertas vivas do dia.
 */
function escolherSubstituta(candidatos, historico, data, porSlug) {
  const vivas = new Set(['rascunho', 'aprovado', 'enviando', 'publicado'])
  const ocupadas = new Set(
    historico
      .filter((l) => l.data === data && l.canal === 'telegram' && vivas.has(l.estado))
      .map((l) => porSlug.get(l.slug)?.categoria)
      .filter(Boolean)
  )
  const livres = candidatos.filter((c) => !ocupadas.has(c.produto.categoria))
  return selecionarDoDia(livres, { historico, data, config: { ...MARKETING, ofertasPorDia: 1 } })[0] ?? null
}

/**
 * Lê as respostas, aplica as decisões e publica os aprovados (R7 a R10).
 *
 * `ctx`: { data, agora, historico, candidatos, produtos, consultar, telegram,
 *          donoId, canalId, persistir, log }
 */
export async function executarPublicar(ctx) {
  const { data, agora, telegram, donoId, canalId, persistir, log } = ctx
  const porSlug = new Map(ctx.produtos.map((p) => [p.slug, p]))
  let historico = ctx.historico
  const avisos = []
  const publicados = []

  for (const l of presasEnviando(historico)) {
    avisos.push(`A oferta ${numeroDaOferta(l.id)} de ${l.data} ficou presa em "enviando" (a execução caiu durante o envio). Não reenviei: confira o canal.`)
    historico = mudarOferta(historico, l.id, 'falhou', agora, { canal: l.canal })
  }

  // 1. Decisões do Gabriel.
  const atualizacoes = await telegram.atualizacoes()
  const substitutas = []
  let pediuAjuda = false
  for (const m of mensagensDoDono(atualizacoes, donoId)) {
    const comando = interpretarComando(m.texto)
    if (comando.acao === 'desconhecido') {
      pediuAjuda = true
      continue
    }
    const r = aplicarComando(historico, comando, m.data, agora)
    historico = r.historico
    avisos.push(...r.avisos.map((a) => `"${m.texto.trim()}": ${a}.`))
    if (r.recusados.length) log(`recusadas: ${r.recusados.join(', ')} (${m.data})`)
    if (r.aprovados.length) log(`aprovadas: ${r.aprovados.join(', ')} (${m.data})`)

    for (const n of r.trocar) {
      if (m.data !== data) {
        avisos.push(`"trocar ${n}" chegou para os rascunhos de ${m.data}; só troco rascunho do dia.`)
        continue
      }
      const nova = escolherSubstituta(ctx.candidatos, historico, data, porSlug)
      if (!nova) {
        avisos.push(`Não há outra oferta elegível para trocar a ${n}.`)
        continue
      }
      const links = await gerarLinks(nova.produto, data, { consultar: ctx.consultar })
      if (links.erro) {
        avisos.push(`A troca da ${n} falhou ao gerar o link: ${links.erro}.`)
        continue
      }
      const numero = Math.max(0, ...historico.filter((l) => l.data === data).map((l) => numeroDaOferta(l.id))) + 1
      historico = [
        ...historico,
        ...linhasDaOferta({ data, numero, produto: nova.produto, links: links.links, subIds: links.subIds, canais: CANAIS, agora }),
      ]
      substitutas.push({ numero, candidato: nova, links: links.links, no: n })
      log(`trocada: ${n} → ${numero} (item ${nova.produto.itemId})`)
    }
  }

  await persistir(historico, `decisões de aprovação (${data})`)
  await telegram.confirmar(proximoOffset(atualizacoes))

  for (const s of substitutas) {
    const legenda = legendaRascunho(s.numero, s.candidato, textoTelegram(s.candidato.produto, s.links.telegram))
    await telegram.foto(donoId, s.candidato.produto.imagens[0], `No lugar da ${s.no}:\n${legenda}`)
  }

  // 2. Publicação dos aprovados (R8, R9).
  for (const id of aPublicar(historico)) {
    const linhas = historico.filter((l) => l.id === id)
    const tg = linhas.find((l) => l.canal === 'telegram')
    const n = numeroDaOferta(id)
    const produto = porSlug.get(tg.slug)

    // O texto é remontado do catálogo; se o catálogo mudou desde o rascunho, o
    // anúncio não seria o mesmo que o Gabriel aprovou.
    if (!produto || Math.abs(produto.preco - Number(tg.preco)) >= 0.01) {
      historico = mudarOferta(historico, id, 'falhou', agora)
      avisos.push(`Oferta ${n} não publicada: o produto mudou no catálogo desde o rascunho.`)
      continue
    }

    const conferencia = await reconferir(produto.itemId, Number(tg.preco), { consultar: ctx.consultar })
    if (conferencia.transitorio) {
      avisos.push(`Oferta ${n}: a Shopee não respondeu na conferência do preço. Tento de novo na próxima execução.`)
      continue
    }
    if (conferencia.erro) {
      historico = mudarOferta(historico, id, 'falhou', agora)
      avisos.push(`Oferta ${n} não publicada: ${conferencia.erro}.`)
      continue
    }

    historico = mudarOferta(historico, id, 'enviando', agora, { canal: 'telegram' })
    await persistir(historico, `enviando ${id}`)

    let mensagemId
    try {
      mensagemId = await telegram.foto(canalId, produto.imagens[0], textoTelegram(produto, tg.link))
    } catch (erro) {
      historico = mudarOferta(historico, id, 'falhou', agora)
      await persistir(historico, `falhou ${id}`)
      avisos.push(`Oferta ${n} não publicada: ${erro.message}.`)
      continue
    }
    historico = mudarOferta(historico, id, 'publicado', agora, { canal: 'telegram', extra: { mensagemId: String(mensagemId) } })
    await persistir(historico, `publicado ${id}`)
    publicados.push(n)
    log(`publicada no canal: ${id}`)
  }

  // 3. Textos dos canais manuais (R10). Separado da publicação para que uma
  //    falha aqui seja refeita na próxima execução sem repostar no canal.
  for (const id of aEntregar(historico)) {
    const linhas = historico.filter((l) => l.id === id)
    const produto = porSlug.get(linhas[0].slug)
    if (!produto) continue
    const textos = textosManuais(produto, linksDasLinhas(linhas))
    await telegram.texto(donoId, `Oferta ${numeroDaOferta(id)} publicada no canal. Textos para copiar:`)
    historico = marcarEntregue(historico, id, 'whatsapp', await telegram.texto(donoId, textos.whatsapp), agora)
    historico = marcarEntregue(historico, id, 'pinterest', await telegram.texto(donoId, textos.pinterest), agora)
    await telegram.texto(donoId, textos.roteiro)
    await persistir(historico, `textos entregues ${id}`)
  }

  if (avisos.length) await telegram.texto(donoId, avisos.join('\n\n'))
  if (pediuAjuda) await telegram.texto(donoId, `Não entendi. ${AJUDA}`)
  log(`publicadas nesta execução: ${publicados.length}; avisos: ${avisos.length}`)
  return { historico, publicados, avisos }
}

// --- resumo -----------------------------------------------------------------

/** Teto de páginas do relatório: 50 × 500 conversões numa semana é folga de sobra. */
const PAGINAS_RELATORIO = 50

/**
 * Todas as conversões do período. Devolve `null` se a API falhar no meio:
 * resumo com metade das vendas mentiria para baixo sem avisar.
 */
export async function buscarConversoes(periodo, { consultar }) {
  const todas = []
  let scrollId = null
  for (let pagina = 0; pagina < PAGINAS_RELATORIO; pagina++) {
    const r = await consultar(corpoConversoes({ inicio: periodo.inicio, fim: periodo.fim, scrollId }))
    if (r.tipo !== 'ok') return null
    const lido = extrairConversoes(r.corpo)
    todas.push(...lido.conversoes)
    scrollId = lido.scrollId
    if (!scrollId) return todas
  }
  return null
}

/**
 * R11. Manda ao Gabriel vendas e comissão da semana anterior, por canal.
 *
 * O log diz só se o resumo foi enviado: valor de venda e comissão nunca vai para
 * o log do Actions, que é público como o repositório.
 *
 * `ctx`: { data, historico, consultar, telegram, donoId, log }
 */
export async function executarResumo(ctx) {
  const periodo = semanaAnterior(ctx.data)
  const conversoes = await buscarConversoes(periodo, { consultar: ctx.consultar })
  if (!conversoes) {
    await ctx.telegram.texto(ctx.donoId, `Não consegui ler o relatório de ${periodo.de} a ${periodo.ate} na Shopee. Tento de novo na próxima segunda; o painel de afiliado tem os mesmos números.`)
    ctx.log('resumo: relatório indisponível; aviso enviado')
    return { enviado: false }
  }
  const texto = textoResumo(periodo, resumirPorCanal(conversoes), { publicadas: publicadasNoPeriodo(ctx.historico, periodo) })
  await ctx.telegram.texto(ctx.donoId, texto)
  ctx.log(`resumo de ${periodo.de} a ${periodo.ate} enviado`)
  return { enviado: true, texto }
}

// --- entrada ----------------------------------------------------------------

async function gravarHistorico(historico) {
  await mkdir(dirname(CSV_HISTORICO), { recursive: true })
  const corpo = [COLUNAS_HISTORICO.join(';'), ...historico.map((l) => formatarLinhaCsv(l, COLUNAS_HISTORICO, ';'))]
  await writeFile(CSV_HISTORICO, corpo.join('\n') + '\n', 'utf8')
}

/**
 * Grava o CSV e, no workflow, faz commit e push. `pull --rebase` antes do push
 * porque o catálogo semanal também grava no `master`.
 */
function criarPersistir() {
  let ultimo = null
  return async (historico, motivo) => {
    const serializado = JSON.stringify(historico)
    if (serializado === ultimo) return
    ultimo = serializado
    await gravarHistorico(historico)
    if (process.env.MARKETING_COMMIT !== '1') return

    const git = (...args) => execFileSync('git', args, { cwd: RAIZ, stdio: 'inherit' })
    git('add', CSV_HISTORICO)
    try {
      execFileSync('git', ['diff', '--cached', '--quiet'], { cwd: RAIZ })
      return
    } catch {
      // há mudança para commitar
    }
    git('-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com', 'commit', '-m', `marketing: ${motivo}`)
    git('pull', '--rebase', '--quiet')
    git('push', '--quiet')
  }
}

/** Telegram de mentira para `--simular`: lê de verdade (se houver token), envia para o terminal. */
function telegramSimulado(real) {
  let id = 0
  const mostrar = (destino, texto) => {
    console.log(`\n[simulado → ${destino}]\n${texto}`)
    return ++id
  }
  return {
    atualizacoes: async () => (real ? real.atualizacoes() : []),
    confirmar: async () => {},
    texto: async (chat, texto) => mostrar(chat, texto),
    foto: async (chat, url, legenda) => mostrar(chat, `(foto ${url})\n${legenda}`),
  }
}

async function contexto(opcoes) {
  const data = opcoes.data ?? hojeEmBrasilia()
  const produtos = getActiveProducts()
  const conferencias = new Map(
    (await lerCsvOuVazio(CSV_PRECOS)).filter((l) => String(l.itemId ?? '').trim()).map((l) => [String(l.itemId).trim(), l])
  )
  const { candidatos, excluidos } = prepararCandidatos(produtos, conferencias, { data })

  const appId = process.env.SHOPEE_APP_ID
  const segredo = process.env.SHOPEE_APP_SECRET
  const consultar = appId && segredo ? (payload) => consultarApi({ appId, segredo, payload }) : null

  const token = process.env.TELEGRAM_BOT_TOKEN
  const real = token ? criarTelegram(token) : null

  return {
    data,
    agora: new Date().toISOString(),
    produtos,
    candidatos,
    excluidos,
    historico: await lerCsvOuVazio(CSV_HISTORICO),
    consultar,
    telegram: opcoes.simular ? telegramSimulado(real) : real,
    donoId: process.env.TELEGRAM_DONO_ID,
    canalId: process.env.TELEGRAM_CANAL_ID,
    persistir: opcoes.simular ? async () => {} : criarPersistir(),
    log: (msg) => console.log(msg),
  }
}

/** O modo de teste da etapa 1: funil e todos os textos no terminal. */
async function simularRascunhos(ctx) {
  const { data, produtos, candidatos, excluidos, historico } = ctx
  const escolhidos = selecionarDoDia(candidatos, { historico: expirarRascunhos(historico, data, ctx.agora), data })

  console.log(`Ofertas de ${data} — modo de teste, nada é enviado nem gravado.\n`)
  console.log(`catálogo ativo: ${produtos.length}`)
  console.log(`elegíveis:      ${candidatos.length} (comissão ≥ ${MARKETING.comissaoPctMin}% e ≥ ${moeda(MARKETING.comissaoReaisMin)}, preço de até ${MARKETING.precoMaxDias} dias)`)
  const motivos = Object.entries(excluidos).sort((a, b) => b[1] - a[1])
  for (const [motivo, total] of motivos) console.log(`  fora — ${motivo}: ${total}`)
  console.log(`histórico:      ${historico.length} linha(s)`)

  if (!escolhidos.length) {
    console.log('\nNenhuma oferta elegível hoje.')
    return 0
  }
  if (!ctx.consultar) console.log('\nAVISO: sem credencial da Shopee, os links saem do catálogo, sem subId por canal.')

  const prontos = []
  for (const c of escolhidos) {
    const r = ctx.consultar ? await gerarLinks(c.produto, data, { consultar: ctx.consultar }) : { links: linksDoCatalogo(c.produto) }
    if (r.erro) {
      console.log(`\nFORA — ${c.produto.nome}\n  link rastreado falhou: ${r.erro}`)
      continue
    }
    prontos.push(c)
    imprimirOferta(prontos.length, c, r)
  }

  const total = prontos.reduce((s, c) => s + c.comissaoReais, 0)
  console.log(`\n${'═'.repeat(70)}`)
  console.log(`${prontos.length} oferta(s) · comissão estimada se cada uma vender 1: ${moeda(total)}`)
  console.log('--simular: nada enviado, nada gravado.')
  return 0
}

function faltando(ctx, { telegram = true } = {}) {
  const falta = []
  if (!ctx.consultar) falta.push('SHOPEE_APP_ID/SHOPEE_APP_SECRET')
  if (telegram) {
    if (!ctx.telegram) falta.push('TELEGRAM_BOT_TOKEN')
    if (!ctx.donoId) falta.push('TELEGRAM_DONO_ID')
    if (!ctx.canalId) falta.push('TELEGRAM_CANAL_ID')
  }
  return falta
}

export async function main(argv = process.argv.slice(2)) {
  const opcoes = lerArgumentos(argv)
  if (opcoes.erro) {
    console.error(opcoes.erro)
    return 1
  }
  if (opcoes.tarefa === 'resumo' && opcoes.simular && process.env.GITHUB_ACTIONS === 'true') {
    // O simulado imprime o resumo no terminal; no Actions, o terminal é o log público.
    console.error('resumo --simular não roda no Actions: mostraria vendas e comissão no log público.')
    return 1
  }

  try {
    const ctx = await contexto(opcoes)
    if (opcoes.tarefa === 'rascunhar' && opcoes.simular) return await simularRascunhos(ctx)

    // Publicar simulado lê as respostas (se houver token) e confere preço na
    // Shopee, mas não envia nada; o resto exige tudo configurado.
    const falta = opcoes.simular ? faltando(ctx, { telegram: false }) : faltando(ctx)
    if (falta.length) {
      console.error(`Falta no ambiente: ${falta.join(', ')}. Veja .env.example.`)
      return 1
    }

    if (opcoes.tarefa === 'rascunhar') await executarRascunhar(ctx)
    else if (opcoes.tarefa === 'resumo') await executarResumo(ctx)
    else await executarPublicar(ctx)
    if (opcoes.simular) console.log('\n--simular: nada enviado, nada gravado, leitura não confirmada.')
    return 0
  } catch (erro) {
    if (erro instanceof CredencialInvalida) {
      console.error(`\nAbortado: ${erro.message}`)
      return 1
    }
    throw erro
  }
}

if (process.argv[1] && process.argv[1].endsWith('marketing.js')) {
  process.exit(await main())
}
