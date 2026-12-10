// Test-only bridge: real queue summary -> React review -> planner draft -> Save/export.
import React, { useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import ReviewChanges from '../../src/ocr/ReviewChanges'
import useEquipmentPlanner from '../../src/hooks/useEquipmentPlanner'
import { importEquipment } from '../../src/data/equipmentSave'
import { EQUIPMENT_STORAGE_KEY } from '../../src/data/equipmentStorage'
import '../../src/index.css'
import '../../src/ui/theme.css'

export async function auditSummary(review, expectedText) {
  const host = document.createElement('div')
  host.className = 'mw-theme'
  host.style.cssText = 'width:390px;max-width:100%;padding:12px;box-sizing:border-box'
  document.body.append(host)
  const root = createRoot(host)
  let planner, applications = 0
  const wait = async predicate => {
    for (let i = 0; i < 200; i++) {
      if (predicate()) return
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    throw new Error('Summary audit did not settle')
  }
  function Probe({ show = false }) {
    const state = useEquipmentPlanner()
    useLayoutEffect(() => { planner = state })
    return show && <ReviewChanges review={review} profile={review.baseline}
      onBack={() => {}} onCancel={() => {}}
      onApply={text => { applications++; state.importEquipmentJson(text) }} />
  }
  try {
    root.render(<Probe />)
    await wait(() => planner)
    planner.importEquipmentJson(review.baseline)
    await wait(() => planner.setupDirty)
    planner.saveEquipmentSetup()
    await wait(() => planner.saveConfirmed)
    const saved = localStorage.getItem(EQUIPMENT_STORAGE_KEY)
    const click = label => {
      const button = [...host.querySelectorAll('button')].find(node => node.textContent === label)
      if (!button || button.disabled) throw new Error(`Unavailable summary control: ${label}`)
      button.click()
      return button
    }
    for (const dark of [false, true]) {
      document.documentElement.classList.toggle('dark', dark)
      root.render(<Probe show />)
      await wait(() => host.querySelector('h2'))
      if (host.scrollWidth > host.clientWidth + 1) throw new Error('21-item summary overflows mobile width')
      if (host.querySelectorAll('details').length !== 21) throw new Error('Summary lost equipment cards')
      const first = host.querySelector('input[type=checkbox]')
      first.click()
      await wait(() => !host.querySelector('input[type=checkbox]').checked)
      click('Deselect all')
      await wait(() => [...host.querySelectorAll('button')].find(node => node.textContent === 'Apply Selected Changes').disabled)
      click('Select all eligible changes')
      await wait(() => ![...host.querySelectorAll('button')].find(node => node.textContent === 'Apply Selected Changes').disabled)
      const filter = host.querySelector('select')
      filter.value = 'attention'; filter.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(() => host.querySelectorAll('details').length < 21)
      filter.value = 'all'; filter.dispatchEvent(new Event('change', { bubbles: true }))
      await wait(() => host.querySelectorAll('details').length === 21)
      if (localStorage.getItem(EQUIPMENT_STORAGE_KEY) !== saved) throw new Error('Summary persisted equipment')
    }
    const button = click('Apply Selected Changes'); button.click()
    await wait(() => planner.setupDirty)
    if (applications !== 1) throw new Error('Double application')
    const canonical = text => JSON.stringify(importEquipment(text))
    if (canonical(planner.exportEquipmentJson()) !== canonical(expectedText)) throw new Error('Draft differs from displayed proposal')
    if (localStorage.getItem(EQUIPMENT_STORAGE_KEY) !== saved) throw new Error('Apply persisted before Save')
    planner.saveEquipmentSetup()
    await wait(() => planner.saveConfirmed)
    if (canonical(planner.exportEquipmentJson()) !== canonical(expectedText)) throw new Error('Saved JSON export differs from proposal')
    return { cards: 21, themes: 2, applications, savedExportMatches: true }
  } finally {
    root.unmount(); host.remove(); document.documentElement.classList.remove('dark')
  }
}
