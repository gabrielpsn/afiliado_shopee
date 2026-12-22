// Agente de marketing: escolhe as ofertas do dia e escreve os anúncios.
//
//   npm run marketing -- rascunhar --simular                 # ofertas de hoje no terminal
//   npm run marketing -- rascunhar --simular --data 2027-01-05
//
// Só existe o modo de teste. `--simular` mostra tudo no terminal e não envia
// nem grava nada (R12). Aprovação, publicação e resumo entram nas etapas 3 e 4,
// junto com o Telegram.
//
// Cada canal ganha o próprio link, com `subId` (`tg20261222`), pela mutation
// `generateShortLink` (R4). Gerar o link não publica nada: só cria um
// `s.shopee.com.br` na conta de afiliado. Sem SHOPEE_APP_ID/SECRET, o modo de
// teste cai no link do catálogo e avisa — o resumo por canal não funcionaria
// com ele, então as etapas seguintes não terão esse recuo.
//
// O agente nunca escreve em `data/produtos.csv` nem em `src/data/products.js`:
// lê o catálogo gerado, as comissões de `data/precos-shopee.csv` e, se existir,
// o histórico de `data/marketing/publicacoes.csv`.

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

import { parseCsv } from './from-csv.js'
import { getActiveProducts, getCategoria } from '../src/engine/catalog.js'
import { prepararCandidatos, selecionarDoDia } from '../src/engine/selecao.js'
import { montarAnuncios, roteiroTexto } from '../src/engine/anuncio.js'
import { buildAffiliateLink, isValidAffiliateLink } from '../src/engine/links.js'
import { formatNumero } from '../src/engine/format.js'
import { subIdDoCanal, urlDeOrigem, corpoShortLink, extrairShortLink } from '../src/engine/shopee-api.js'
import { consultarApi, CredencialInvalida } from './shopee-cliente.js'
import { MARKETING, CANAIS } from '../src/data/marketing.js'

const RAIZ = dirname(dirname(fileURLToPath(import.meta.url)))
const CSV_PRECOS = join(RAIZ, 'data/precos-shopee.csv')
const CSV_HISTORICO = join(RAIZ, 'data/marketing/publicacoes.csv')

const TAREFAS = ['rascunhar', 'publicar', 'resumo']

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

async function rascunhar(opcoes) {
  const data = opcoes.data ?? hojeEmBrasilia()
  const produtos = getActiveProducts()
  const conferencias = new Map(
    (await lerCsvOuVazio(CSV_PRECOS))
      .filter((l) => String(l.itemId ?? '').trim())
      .map((l) => [String(l.itemId).trim(), l])
  )
  const historico = await lerCsvOuVazio(CSV_HISTORICO)

  const { candidatos, excluidos } = prepararCandidatos(produtos, conferencias, { data })
  const escolhidos = selecionarDoDia(candidatos, { historico, data })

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

  const appId = process.env.SHOPEE_APP_ID
  const segredo = process.env.SHOPEE_APP_SECRET
  const consultar = appId && segredo ? (payload) => consultarApi({ appId, segredo, payload }) : null
  if (!consultar) console.log('\nAVISO: sem credencial da Shopee, os links saem do catálogo, sem subId por canal.')

  const prontos = []
  for (const c of escolhidos) {
    const r = consultar ? await gerarLinks(c.produto, data, { consultar }) : { links: linksDoCatalogo(c.produto) }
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

export async function main(argv = process.argv.slice(2)) {
  const opcoes = lerArgumentos(argv)
  if (opcoes.erro) {
    console.error(opcoes.erro)
    return 1
  }
  if (opcoes.tarefa !== 'rascunhar') {
    console.error(`"${opcoes.tarefa}" ainda não existe: entra com a aprovação pelo Telegram (etapas 3 e 4).`)
    return 1
  }
  if (!opcoes.simular) {
    // Sem Telegram, rodar "de verdade" não teria para onde enviar. Exigir o
    // modo explícito evita alguém achar que os rascunhos foram mandados.
    console.error('Nesta etapa só existe o modo de teste: use `rascunhar --simular`.')
    return 1
  }
  try {
    return await rascunhar(opcoes)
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
