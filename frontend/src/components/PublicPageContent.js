import { createElement as h } from 'react'
import { PAGE_CONTENT, pageMetadata } from '../data/pageContent.js'
import { PAGE_PATHS } from '../data/routes.js'
import CalculatorGuide from './CalculatorGuide.js'

const RELATED_LABELS = {
  home: 'All Calculators',
  starforce: 'Star Force Calculator',
  flame: 'Flame Calculator',
  potential: 'Potential and Cube Calculator',
  soul: 'Soul Amplification Calculator',
  soulpotential: 'Soul Potential Calculator',
  equipment: 'Equipment Upgrade Planner',
}

// Shared by the static build and interactive app so searchable content stays identical.
export function PageHeader({ page }) {
  const content = pageMetadata(page)
  return h('header', { className: "page-header mw-page-header" },
    h('span', { className: "eyebrow font-mono text-[11px] font-bold tracking-[0.08em] text-accent" }, 'MAPLE WORKSHOP · UPGRADE PLANNING'),
    h('div', { className: "page-title mw-page-title" },
      h('img', { className: "size-12 shrink-0", src: '/maplecalculator48.png',
        alt: 'Maple Workshop logo', width: 48, height: 48 }),
      h('h1', null, content.heading)),
    h('p', null, content.description))
}

export function PageGuide({ page, onNavigate }) {
  const content = PAGE_CONTENT[page]
  if (!content?.sections.length) return null
  const soulPage = page === 'soul' || page === 'soulpotential'
  return h('section', { className: 'page-guide', 'aria-label': 'Calculator guide' },
    h(CalculatorGuide, { title: content.guideHeading, subtitle: content.guideSubtitle,
      sections: content.sections, disclaimer: content.disclaimer }),
    h('aside', { className: 'page-guide-sources', 'aria-label': 'Model scope and data sources' },
    h('h2', null, 'Model scope and data sources'),
    h('p', null, 'These calculators use the app’s bundled rules and tables, not live game data. ',
      soulPage ? 'Soul calculators use the bundled KMS Soul configuration without GMS or normal/Bonus Potential conversions. ' : 'Potential uses KMS Legendary probabilities with GMS line-value adjustments; equipment comes from a GMS catalog. Flame and Star Force estimates follow the implemented model and selected settings. ',
      'Do not assume every regional patch or event is represented.'),
    h('div', { className: 'page-guide-source-links' },
      h('a', { href: soulPage ? 'https://maplestory.nexon.com/Guide/OtherProbability/cube/Soulpotential' : 'https://maplestory.nexon.com/Guide/OtherProbability/cube/black' }, soulPage ? 'Nexon Soul probability disclosures' : 'Nexon cube probability disclosures'),
      h('a', { href: soulPage ? 'https://maplestory.nexon.com/Guide/N23GameInformation/Articles/416' : 'https://maplestory.io/' }, soulPage ? 'Nexon Soul guide' : 'MapleStory.io equipment data'),
      h('a', { href: PAGE_PATHS.bugs, onClick: event => onNavigate?.('bugs', event) }, 'Report an incorrect result'))),
    h('footer', { className: 'page-guide-footer' },
    h('span', { className: "eyebrow font-mono text-[11px] font-bold tracking-[0.08em] text-accent" }, 'EXPLORE OTHER TOOLS'),
    h('nav', { className: 'page-guide-related', 'aria-label': 'Related calculators' },
      ...Object.keys(RELATED_LABELS).filter(key => key !== page).map(key =>
        h('a', { key, href: PAGE_PATHS[key], onClick: event => onNavigate?.(key, event) },
          RELATED_LABELS[key], h('span', { 'aria-hidden': true }, '→'))))))
}
