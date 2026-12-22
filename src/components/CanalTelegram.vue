<script setup>
// Convite para o canal do Telegram, onde saem as ofertas aprovadas do dia.
//
// O visitante do site chega por um produto e vai embora; o canal é o jeito de
// ele voltar sem cadastro nem e-mail, o que mantém a Política de Privacidade
// verdadeira. O link é do próprio canal, não de afiliado: por isso `noopener`
// e não `sponsored`.
//
// `compacto` é para o header e só aparece a partir de `sm`: em 375px o botão
// espremia o campo de busca até "Busc", e a busca é o atalho principal no
// mobile. No celular o convite fica no topo da home (`HomeView`).
import { SITE } from '../data/site.js'

defineProps({
  compacto: { type: Boolean, default: false },
  texto: { type: String, default: 'Receba os achadinhos do dia no Telegram' },
})

const url = SITE.redes?.telegram
</script>

<template>
  <a
    v-if="url && compacto"
    :href="url"
    target="_blank"
    rel="noopener"
    class="hidden min-h-11 min-w-11 shrink-0 items-center justify-center gap-1.5 rounded-xl sm:flex border border-sky-500/40 px-3 text-sm font-bold text-sky-300 transition hover:bg-sky-500/10"
    aria-label="Canal de ofertas no Telegram"
    data-testid="canal-telegram"
  >
    <svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18" fill="currentColor">
      <path d="M21.4 3.6 2.9 10.8c-1 .4-1 1.8 0 2.1l4.6 1.5 1.8 5.6c.2.7 1.1.9 1.6.4l2.6-2.5 4.6 3.4c.6.4 1.4.1 1.6-.6l3-15.4c.2-.9-.7-1.6-1.5-1.3Zm-3.6 4-8 7.3-.3 3.3-1.4-4.4 9.3-6.6c.3-.2.6.2.4.4Z" />
    </svg>
    <span>Telegram</span>
  </a>

  <a
    v-else-if="url"
    :href="url"
    target="_blank"
    rel="noopener"
    class="flex min-h-11 items-center gap-3 rounded-xl border border-sky-500/30 bg-sky-500/5 px-4 py-3 text-sm text-sky-200 transition hover:bg-sky-500/10"
    data-testid="canal-telegram"
  >
    <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="currentColor" class="shrink-0 text-sky-400">
      <path d="M21.4 3.6 2.9 10.8c-1 .4-1 1.8 0 2.1l4.6 1.5 1.8 5.6c.2.7 1.1.9 1.6.4l2.6-2.5 4.6 3.4c.6.4 1.4.1 1.6-.6l3-15.4c.2-.9-.7-1.6-1.5-1.3Zm-3.6 4-8 7.3-.3 3.3-1.4-4.4 9.3-6.6c.3-.2.6.2.4.4Z" />
    </svg>
    <span>
      <span class="block font-bold">{{ texto }}</span>
      <span class="block text-xs text-slate-400">Canal Achadinhos J_G · sem cadastro, é só entrar</span>
    </span>
  </a>
</template>
