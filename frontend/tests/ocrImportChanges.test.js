import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { equipmentChoices } from '../src/data/flameEquipment.js'
import { importEquipment, exportEquipment } from '../src/data/equipmentSave.js'
import { defaultStarForceForEquipment } from '../src/data/starforce.js'
import { diffEquipment, importReviewEntry, createImportReview, previewImportChanges, applyImportChanges, refreshImportReview } from '../src/ocr/importChanges.js'

const hat = equipmentChoices('hat', 'Hero').find(item => item.config.equipment_level === 200)
const gloves = equipmentChoices('gloves', 'Hero')[0]
const current = { ...hat, currentStarForce: 17, maxStarForce: 22, replacementCost: 123,
  currentFlames: [{ option: 'STR', stage: 4 }, { option: 'DEX', stage: 4 }],
  currentPotential: [{ effect: 'STR_PCT', value: 13 }, { effect: 'STR_PCT', value: 13 }, { effect: 'COOLDOWN_SEC', value: -2 }] }
const profile = exportEquipment({ hat: current, gloves }, 'Hero')
const fields = { equipment: { value: { id: hat.id, slot: 'hat' } },
  starForce: { status: 'accepted' }, flames: { status: 'unresolved', reason: 'unreadable-flames' }, potential: { status: 'unsupported', reason: 'non-legendary' } }
const entry = (id, item, slot, updates, candidate = { fields }) => importReviewEntry(id, { equipment: { id: item.id, slot }, updates }, candidate)

test('empty slots and same-ID changes use the actual final imported draft without mutating it', () => {
  const empty = exportEquipment({}, 'Hero')
  const addition = createImportReview(empty, [entry('hat', hat, 'hat', { currentStarForce: 17 })])
  assert.equal(previewImportChanges(addition, ['hat']).counts.added, 1)
  const review = createImportReview(profile, [entry('hat', hat, 'hat', { currentStarForce: 21 })])
  const preview = previewImportChanges(review, ['hat'])
  assert.equal(preview.rows[0].kind, 'updated')
  assert.equal(preview.rows[0].stars.before, 17)
  assert.equal(preview.rows[0].stars.after, 21)
  assert.equal(preview.counts.excluded, 2)
  assert.match(preview.rows[0].fields[1].disposition, /preserved/)
  const result = importEquipment(applyImportChanges(review, profile, ['hat']))
  assert.deepEqual(result.equipment.hat, { ...importEquipment(profile).equipment.hat, currentStarForce: 21 })
  assert.deepEqual(result.equipment.gloves, importEquipment(profile).equipment.gloves)
  assert.equal(importEquipment(profile).equipment.hat.currentStarForce, 17)
})

test('replacement summary shows fresh defaults and requires explicit approval', () => {
  const other = equipmentChoices('hat', 'Hero').find(item => item.id !== hat.id)
  const review = createImportReview(profile, [entry('new', other, 'hat', { currentStarForce: 10 })])
  const preview = previewImportChanges(review, ['new'])
  assert.equal(preview.rows[0].kind, 'replaced')
  assert.deepEqual(preview.rows[0].after.currentFlames, [])
  assert.deepEqual(preview.rows[0].after.currentPotential, [])
  assert.match(preview.rows[0].fields[1].disposition, /default/)
  assert.equal(preview.canApply, false)
  assert.throws(() => applyImportChanges(review, profile, ['new']), /Confirm replacement/)
  assert.equal(importEquipment(applyImportChanges(review, profile, ['new'], { replacements: ['new'] })).equipment.hat.id, other.id)
})

test('flames compare options independently of order and preserve tier additions/removals/modifications', () => {
  const reordered = { ...current, currentFlames: [...current.currentFlames].reverse() }
  assert.equal(diffEquipment({ hat: current }, { hat: reordered })[0].kind, 'unchanged')
  const changed = { ...current, currentFlames: [{ option: 'STR', stage: 5 }, { option: 'LUK', stage: 4 }] }
  const rows = diffEquipment({ hat: current }, { hat: changed })[0].flames
  assert.deepEqual(rows.map(row => [row.option, row.status]), [['DEX', 'removed'], ['LUK', 'added'], ['STR', 'modified']])
})

test('potential order and duplicate effects are preserved; unchanged items are not applicable changes', () => {
  const reordered = { ...current, currentPotential: [current.currentPotential[2], ...current.currentPotential.slice(0, 2)] }
  const rows = diffEquipment({ hat: current }, { hat: reordered })[0].potentials
  assert.deepEqual(rows.map(row => row.status), ['modified', 'unchanged', 'modified'])
  const review = createImportReview(profile, [entry('hat', hat, 'hat', { currentStarForce: 17 })])
  assert.equal(previewImportChanges(review, ['hat']).counts.unchanged, 1)
  assert.equal(previewImportChanges(review, ['hat']).canApply, false)
})

test('partial accepted flames show actual removed lines; excluded/unresolved fields are preserved', () => {
  const review = createImportReview(profile, [entry('hat', hat, 'hat', { currentFlames: [{ option: 'STR', stage: 4 }] },
    { fields: { ...fields, flames: { status: 'partial' } } })])
  const row = previewImportChanges(review, ['hat']).rows[0]
  assert.equal(row.flames.find(line => line.option === 'DEX').status, 'removed')
  assert.match(row.fields[1].disposition, /explicitly accepted/)
  assert.deepEqual(row.after.currentPotential, row.before.currentPotential)
})

test('selective acceptance changes only selected equipment; invalid entries and duplicate slots are blocked', () => {
  const review = createImportReview(profile, [entry('a', hat, 'hat', { currentStarForce: 20 }), entry('b', hat, 'hat', { currentStarForce: 21 }),
    importReviewEntry('bad', null, null)])
  assert.equal(previewImportChanges(review, ['a', 'b']).canApply, false)
  assert.equal(previewImportChanges(review, ['bad']).canApply, false)
  assert.equal(importEquipment(applyImportChanges(review, profile, ['b'])).equipment.hat.currentStarForce, 21)
  assert.throws(() => applyImportChanges(review, profile, []), /Select at least/)
})

test('stale drafts cannot apply until refreshed; unsaved manual fields become the baseline', () => {
  const review = createImportReview(profile, [entry('a', hat, 'hat', { currentStarForce: 21 })])
  const manual = exportEquipment({ hat: { ...current, currentStarForce: 19 }, gloves }, 'Hero')
  assert.throws(() => applyImportChanges(review, manual, ['a']), /draft changed/)
  const refreshed = refreshImportReview(review, manual)
  assert.equal(previewImportChanges(refreshed, ['a']).rows[0].stars.before, 19)
  assert.equal(importEquipment(applyImportChanges(refreshed, manual, ['a'])).equipment.hat.currentStarForce, 21)
  assert.throws(() => refreshImportReview(review, exportEquipment({}, 'Bishop')), /class changed/)
})

test('overall/bottom conflict removals require explicit consent and are recalculated on selection', () => {
  const overall = equipmentChoices('top', 'Hero').find(item => item.overall)
  const bottom = equipmentChoices('bottom', 'Hero')[0]
  const baseline = exportEquipment({ bottom, gloves }, 'Hero')
  const review = createImportReview(baseline, [entry('overall', overall, 'top', { currentStarForce: 10 })])
  const preview = previewImportChanges(review, ['overall'])
  assert.equal(preview.removed[0].slot, 'bottom')
  assert.equal(preview.removed[0].kind, 'removed')
  assert.equal(preview.canApply, false)
  assert.equal(previewImportChanges(review, []).removed.length, 0)
  const after = importEquipment(applyImportChanges(review, baseline, ['overall'], { removals: ['bottom'] }))
  assert.equal(after.equipment.bottom, undefined)
  assert.equal(after.equipment.top.id, overall.id)
  assert.deepEqual(after.equipment.gloves, importEquipment(baseline).equipment.gloves)
  const reverse = createImportReview(exportEquipment({ top: overall }, 'Hero'), [entry('bottom', bottom, 'bottom', {})])
  assert.equal(previewImportChanges(reverse, ['bottom']).removed[0].slot, 'top')
  const conflicting = createImportReview(baseline, [entry('overall', overall, 'top', {}), entry('bottom', bottom, 'bottom', {})])
  assert.match(previewImportChanges(conflicting, ['overall', 'bottom']).errors.join(' '), /cannot both/)
})

test('all 21 reviewed fixture results produce the corrected export and preserve unrelated settings', async () => {
  const directory = new URL('./fixtures/ocr/', import.meta.url)
  const mapping = JSON.parse(await readFile(new URL('mapping.json', directory)))
  const baseline = JSON.parse(await readFile(new URL('benchmark-after.json', directory)))
  const originalText = await readFile(new URL(mapping.export, directory), 'utf8')
  const original = importEquipment(originalText)
  const blank = structuredClone(original.equipment)
  const entries = mapping.fixtures.map((fixture, index) => {
    blank[fixture.slot] = { ...blank[fixture.slot], currentStarForce: defaultStarForceForEquipment(blank[fixture.slot]), currentFlames: [], currentPotential: [] }
    const result = baseline.results.find(row => row.file === fixture.file).actual
    return importReviewEntry(String(index), { equipment: { id: fixture.id, slot: fixture.slot }, updates: result.imported.updates }, { fields: result.fields })
  })
  const text = exportEquipment(blank, original.equipmentClass, original.scoreWeights)
  const review = createImportReview(text, entries), ids = entries.map(entry => entry.id)
  const preview = previewImportChanges(review, ids)
  assert.equal(preview.counts.recognized, 21)
  assert.equal(preview.counts.excluded, 0, 'inapplicable enhancements are not unresolved fields')
  assert.ok(preview.rows.every(row => !row.attention))
  const after = importEquipment(applyImportChanges(review, text, ids))
  assert.ok(diffEquipment(original.equipment, after.equipment).every(row => row.kind === 'unchanged'))
  for (const { slot } of mapping.fixtures) {
    const omitRolls = item => { const { currentStarForce: _s, currentFlames: _f, currentPotential: _p, ...rest } = item; return rest }
    assert.deepEqual(omitRolls(after.equipment[slot]), omitRolls(original.equipment[slot]))
  }
  assert.deepEqual(after.scoreWeights, original.scoreWeights)
})

test('unsupported enhancements do not flag shoulders, emblems, pockets or secondary weapons', () => {
  for (const [slot, unsupported] of [['shoulder', ['flames']], ['emblem', ['starForce', 'flames']],
    ['pocket', ['starForce', 'potential']], ['secondary', ['starForce', 'flames']]]) {
    const item = equipmentChoices(slot, 'Hero').find(item => slot !== 'secondary' || !/^(Astra|Deimos)\b| Talisman$/i.test(item.name))
    assert.ok(item, slot)
    const updates = {}, candidate = { fields: { equipment: { value: { id: item.id, slot, item } } } }
    for (const [name, key, value] of [['starForce', 'currentStarForce', 17], ['flames', 'currentFlames', [{ option: 'STR', stage: 4 }]],
      ['potential', 'currentPotential', [{ effect: 'STR_PCT', value: 12 }]]]) {
      candidate.fields[name] = { status: unsupported.includes(name) ? 'missing' : 'accepted' }
      if (!unsupported.includes(name)) updates[key] = value
    }
    const baseline = exportEquipment({ [slot]: item }, 'Hero')
    const review = createImportReview(baseline, [entry('item', item, slot, updates, candidate)])
    const preview = previewImportChanges(review, ['item'])
    assert.equal(preview.rows[0].attention, false, slot)
    assert.equal(preview.counts.excluded, 0, slot)
    assert.deepEqual(preview.rows[0].fields.filter(field => !field.applicable).map(field => field.name), unsupported)
    // An unreadable supported enhancement must still be flagged.
    const supported = Object.keys(candidate.fields).find(name => name !== 'equipment' && !unsupported.includes(name))
    candidate.fields[supported].status = 'unresolved'
    const incomplete = createImportReview(baseline, [entry('item', item, slot, updates, candidate)])
    assert.equal(previewImportChanges(incomplete, ['item']).rows[0].attention, true, slot)
  }
})


test('deselection reports actual shared-slot state, empty slots and selected exclusion counts', () => {
  const review = createImportReview(profile, [entry('a', hat, 'hat', { currentStarForce: 20 }), entry('b', hat, 'hat', { currentStarForce: 21 })])
  const preview = previewImportChanges(review, ['b'])
  assert.equal(preview.rows[0].stars.after, 21)
  assert.match(preview.rows[0].fields[0].disposition, /not applied/)
  assert.equal(preview.rows[0].fields[0].imported, false)
  assert.equal(preview.counts.updated, 1)
  assert.equal(preview.counts.excluded, 2)
  const none = previewImportChanges(review, [])
  assert.equal(none.counts.excluded, 0)
  assert.ok(none.rows.every(row => !row.attention))
  assert.ok(none.rows.every(row => row.kind === 'unchanged'))
  const empty = createImportReview(exportEquipment({}, 'Hero'), [entry('a', hat, 'hat', { currentStarForce: 20 })])
  assert.equal(previewImportChanges(empty, []).rows[0].kind, 'unchanged')
  const blocked = previewImportChanges(review, ['a', 'b'])
  assert.ok(blocked.rows.every(row => row.fields.every(field => !field.imported)))
  assert.ok(blocked.rows.every(row => row.fields.every(field => /Not applied/.test(field.disposition))))
})

test('previous batch replacement consent is reused only until the summary baseline refreshes', () => {
  const other = equipmentChoices('hat', 'Hero').find(item => item.id !== hat.id)
  const approved = { ...entry('a', other, 'hat', { currentStarForce: 10 }), replacementConfirmed: true }
  const review = createImportReview(profile, [approved])
  assert.equal(previewImportChanges(review, ['a']).canApply, true)
  assert.equal(previewImportChanges(refreshImportReview(review, profile), ['a']).canApply, false)
  assert.equal(applyImportChanges(review, profile, ['a']), previewImportChanges(review, ['a']).text)
})
