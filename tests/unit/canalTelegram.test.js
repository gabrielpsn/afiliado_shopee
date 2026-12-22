import { describe, it, expect } from 'vitest'
import { mount } from '@vue/test-utils'

import CanalTelegram from '../../src/components/CanalTelegram.vue'
import SiteFooter from '../../src/components/SiteFooter.vue'
import { SITE } from '../../src/data/site.js'

describe('CanalTelegram', () => {
  it('o canal configurado é um t.me', () => {
    expect(SITE.redes.telegram).toMatch(/^https:\/\/t\.me\/[A-Za-z0-9_]{5,}$/)
  })

  it('aponta para o canal, em nova aba, sem marca de patrocínio', () => {
    // O link é do próprio canal, não de afiliado: `sponsored` diria ao Google
    // que é publicidade paga, e não é.
    const a = mount(CanalTelegram).find('a')
    expect(a.attributes('href')).toBe(SITE.redes.telegram)
    expect(a.attributes('target')).toBe('_blank')
    expect(a.attributes('rel')).toBe('noopener')
    expect(a.attributes('rel')).not.toContain('sponsored')
  })

  it('a versão compacta tem nome acessível e alvo de toque de 44px', () => {
    const a = mount(CanalTelegram, { props: { compacto: true } }).find('a')
    expect(a.attributes('aria-label')).toBe('Canal de ofertas no Telegram')
    expect(a.classes()).toEqual(expect.arrayContaining(['min-h-11', 'min-w-11']))
  })

  it('a versão compacta some no celular para não espremer a busca do header', () => {
    expect(mount(CanalTelegram, { props: { compacto: true } }).find('a').classes()).toEqual(expect.arrayContaining(['hidden', 'sm:flex']))
  })

  it('a versão em bloco diz o que a pessoa ganha e aceita texto próprio', () => {
    expect(mount(CanalTelegram).text()).toContain('Receba os achadinhos do dia no Telegram')
    expect(mount(CanalTelegram, { props: { texto: 'Outro convite' } }).text()).toContain('Outro convite')
  })

  it('o rodapé tem o convite', () => {
    expect(mount(SiteFooter).find('[data-testid="canal-telegram"]').attributes('href')).toBe(SITE.redes.telegram)
  })
})
