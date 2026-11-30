import { createElement as h, useId, useState } from 'react'
import { motion } from 'framer-motion'
import { useWorkshopMotion } from '../ui/motion.js'

const ICON_PATHS = {
  info: 'M12 17v-5m0-4h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  compass: 'm16.2 7.8-2.8 6.4-5.6 2 2-5.6 6.4-2.8ZM21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z',
  compare: 'M4 19V5m0 14h16M8 15l3-4 3 2 5-7',
  book: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 0 4 22V5.5Zm0 0V22',
  calculator: 'M5 3h14v18H5zM8 7h8M8 11h2m4 0h2m-8 4h2m4 0h2m-8 4h2m4 0h2',
  chart: 'M4 19V5m0 14h16M8 16v-4m4 4V8m4 8v-6',
  shield: 'M12 22s8-4 8-11V5l-8-3-8 3v6c0 7 8 11 8 11Z',
  coin: 'M12 3c-4.4 0-8 1.6-8 3.5S7.6 10 12 10s8-1.6 8-3.5S16.4 3 12 3Zm-8 7v4c0 1.9 3.6 3.5 8 3.5s8-1.6 8-3.5v-4M4 14v4c0 1.9 3.6 3.5 8 3.5s8-1.6 8-3.5v-4',
  flame: 'M12 22a7 7 0 0 0 7-7c0-3-2-5-4-7 0 3-2 4-2 4 0-5-3-8-5-10 0 5-3 8-3 13a7 7 0 0 0 7 7Z',
  target: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm0-5a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0-5h.01',
  cube: 'm12 2 9 5-9 5-9-5 9-5Zm-9 5v10l9 5 9-5V7m-9 5v10',
  globe: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Zm-10-10h20M12 2a15 15 0 0 1 0 20m0-20a15 15 0 0 0 0 20',
  list: 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01',
  refresh: 'M20 7v5h-5M4 17v-5h5m-4-3a8 8 0 0 1 13.7-2.3L20 12M4 12l1.3 5.3A8 8 0 0 0 19 15',
  copy: 'M8 8V4h12v12h-4M4 8h12v12H4z',
  transfer: 'M4 7h15m0 0-4-4m4 4-4 4M20 17H5m0 0 4-4m-4 4 4 4',
  sword: 'm14.5 6.5 3-3a2.1 2.1 0 0 1 3 3l-3 3m-3-3L5 16m7-7 3 3m-5 5-3 3-3-3 3-3m9-7 3 3',
}

function GuideIcon({ name }) {
  if (name && typeof name !== 'string') return name
  return h('svg', { 'aria-hidden': true, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round' },
  h('path', { d: ICON_PATHS[name] || ICON_PATHS.info }))
}

function firstSentence(content) {
  if (typeof content !== 'string') return ''
  return content.match(/^.*?[.!?](?=\s|$)/)?.[0] || content
}

function normalizeSection(section) {
  if (!Array.isArray(section)) return section
  const [title, content, id, icon, summary] = section
  return { title, content, id, icon, summary: summary || firstSentence(content) }
}

export default function CalculatorGuide({ title, subtitle, sections = [], disclaimer }) {
  const reactId = useId().replace(/:/g, '')
  const [expandedIndex, setExpandedIndex] = useState(-1)
  const { reduced, transition } = useWorkshopMotion()
  const guideSections = sections.map(normalizeSection)
  const disclaimerItems = disclaimer == null ? [] : Array.isArray(disclaimer) ? disclaimer : [disclaimer]
  const tailLayout = guideSections.length >= 7
    ? guideSections.length % 3 === 1 ? 'single' : guideSections.length % 3 === 2 ? 'double' : undefined
    : undefined

  return h('section', { className: 'page-guide-content' },
    h('header', { className: 'page-guide-heading' },
      h('span', { className: 'eyebrow font-mono text-[11px] font-bold tracking-[0.08em] text-accent' }, 'CALCULATOR GUIDE'),
      h('h2', null, title),
      h('p', null, subtitle)),
    h('div', { className: 'page-guide-sections', 'data-count': guideSections.length, 'data-tail-layout': tailLayout },
      ...guideSections.map((section, index) => {
        const buttonId = `guide-button-${reactId}-${index}`
        const panelId = `guide-panel-${reactId}-${index}`
        const expanded = expandedIndex === index
        return h(motion.article, { key: section.id || section.title, id: section.id, className: 'page-guide-card',
          whileHover: reduced ? undefined : { y: -2 }, transition },
          h('h3', null,
            h('button', { id: buttonId, type: 'button', className: 'page-guide-card-toggle',
              'aria-expanded': expanded, 'aria-controls': panelId,
              onClick: () => setExpandedIndex(current => current === index ? -1 : index) },
            h('span', { className: 'page-guide-card-icon' }, h(GuideIcon, { name: section.icon })),
            h('span', { className: 'page-guide-card-title' }, section.title),
            h('svg', { className: 'page-guide-chevron', 'aria-hidden': true, viewBox: '0 0 20 20',
              fill: 'none', stroke: 'currentColor', strokeWidth: 1.8 },
            h('path', { d: 'm5 7 5 5 5-5' })))),
          h('p', { className: 'page-guide-card-summary' }, section.summary || firstSentence(section.content)),
          h('div', { id: panelId, className: 'page-guide-detail', 'data-expanded': expanded,
            'aria-hidden': !expanded, inert: !expanded, role: 'region', 'aria-labelledby': buttonId },
          h('div', { className: 'page-guide-detail-inner' },
            h('p', null, section.content))))
      })),
    disclaimerItems.length > 0 && h('aside', { className: 'page-guide-disclaimer', 'aria-label': 'Important information' },
      ...disclaimerItems.map((item, index) => h('p', { key: index }, item))))
}
