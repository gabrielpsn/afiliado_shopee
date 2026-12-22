// Parâmetros do agente de marketing. Editável, sem lógica.
//
// São padrões iniciais, a ajustar com 30 dias de dados do canal. Quem lê é
// `src/engine/selecao.js` e `src/engine/anuncio.js`; nenhum número destes vive
// solto em outro arquivo.

export const MARKETING = {
  /** R1: comissão mínima, em pontos percentuais (8 = 8%). */
  comissaoPctMin: 8,

  /** R1: comissão mínima por venda, em reais, sobre o preço do catálogo. */
  comissaoReaisMin: 5,

  /**
   * Preço conferido há mais que isto fica fora da seleção. A R8 reconfere
   * antes de publicar, mas um rascunho com preço velho faz o Gabriel aprovar
   * um texto que vai ser descartado. Mesmo limite do `isPriceStale()` do site.
   */
  precoMaxDias: 30,

  /** R3: ofertas escolhidas por dia. */
  ofertasPorDia: 3,

  /** R3: teto de ofertas da mesma categoria no mesmo dia. */
  maxPorCategoria: 1,

  /** R3: um item não volta à seleção antes disto. */
  diasSemRepetir: 30,

  /**
   * `saude` pelo risco de o anúncio soar como promessa de efeito; `outros`
   * porque o produto não foi classificado e não dá para garantir variedade.
   */
  categoriasExcluidas: ['saude', 'outros'],

  /**
   * Teto do nome no anúncio. O nome da Shopee costuma ser uma lista de
   * palavras-chave de 100+ caracteres, ilegível na prévia do Telegram.
   */
  nomeCurtoMax: 60,

  /** Pinterest corta o título em 100 e a descrição em 500 caracteres. */
  pinterestTituloMax: 100,
  pinterestDescricaoMax: 500,
}

/**
 * Canais do anúncio. `prefixoSubId` compõe o `subId` da etapa 2
 * (`tg20270105`); `automatico` diz se o agente publica sozinho ou devolve o
 * texto pronto para o Gabriel copiar.
 */
export const CANAIS = [
  { id: 'telegram', nome: 'Telegram', prefixoSubId: 'tg', automatico: true },
  { id: 'whatsapp', nome: 'WhatsApp', prefixoSubId: 'wa', automatico: false },
  { id: 'pinterest', nome: 'Pinterest', prefixoSubId: 'pin', automatico: false },
]

/** Vai em todo anúncio, em qualquer canal (CONAR, Anexo H). */
export const AVISO_PUBLICIDADE = 'Publicidade · link de afiliado'
