import test from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import CalculatorGuide from '../src/components/CalculatorGuide.js'

test('calculator guide adapts to one through seven sections without filler cards', () => {
  for (let count = 1; count <= 7; count += 1) {
    const sections = Array.from({ length: count }, (_, index) => ({
      title: `Topic ${index + 1}`,
      summary: `Short summary ${index + 1}.`,
      content: `Full explanation ${index + 1}, including its assumptions.`,
      icon: 'calculator',
    }))
    const markup = renderToStaticMarkup(createElement(CalculatorGuide, {
      title: 'Guide title',
      subtitle: 'Guide subtitle',
      sections,
    }))
    assert.match(markup, new RegExp(`data-count="${count}"`))
    if (count === 7) assert.match(markup, /data-tail-layout="single"/)
    assert.equal((markup.match(/class="page-guide-card"/g) || []).length, count)
    for (const section of sections) {
      assert.ok(markup.includes(section.title))
      assert.ok(markup.includes(section.summary))
      assert.ok(markup.includes(section.content))
    }
    assert.equal((markup.match(/aria-expanded="false"/g) || []).length, count)
  }
})

test('calculator guide accepts optional single or multiple disclaimers', () => {
  const render = disclaimer => renderToStaticMarkup(createElement(CalculatorGuide, {
    title: 'Guide title', subtitle: 'Guide subtitle',
    sections: [{ title: 'Topic', summary: 'Summary.', content: 'Full explanation.' }],
    disclaimer,
  }))
  assert.doesNotMatch(render(undefined), /page-guide-disclaimer/)
  assert.match(render('Estimate only.'), /Estimate only\./)
  const multi = render(['Assumption A.', 'Assumption B.'])
  assert.match(multi, /Assumption A\./)
  assert.match(multi, /Assumption B\./)
})
