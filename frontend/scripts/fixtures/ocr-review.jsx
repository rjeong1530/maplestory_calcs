import { StrictMode, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import useEquipmentPlanner from '../../src/hooks/useEquipmentPlanner'
import EquipmentWindow from '../../src/components/EquipmentWindow'
import { equipmentChoices } from '../../src/data/flameEquipment'
import { serializeEquipment } from '../../src/data/equipmentSave'
import { EQUIPMENT_STORAGE_KEY } from '../../src/data/equipmentStorage'
import flame from '../../tests/fixtures/flameItemOptions.json'
import potential from '../../tests/fixtures/potentialItemOptions.json'
import '../../src/index.css'
import '../../src/ui/theme.css'

const hat = equipmentChoices('hat', 'Hero').find(item => item.config.equipment_level === 200)
const gloves = equipmentChoices('gloves', 'Hero')[0]
localStorage.setItem(EQUIPMENT_STORAGE_KEY, JSON.stringify({ equipment_class: 'Hero', equipment: serializeEquipment({
  hat: { ...hat, currentStarForce: 17, maxStarForce: 22, starForceModes: { 17: 2 }, currentPotential: [{ effect: 'STR_PCT', value: 13 }] }, gloves,
}) }))
window.reviewLines = [hat.name, '(Legendary Item)', 'REQ JOB : Warrior', 'REQ LEV : 200', 'Equipment Type: Hat',
  'Star Force : 25 Star (Max 30-Star)', 'Expanded Bonus Stats', 'STR +44 (Tier 4)', 'DEX +999 (Tier 4)',
  'Potential (Legendary)', 'STR +13%', 'Unsupported +13%', 'Cooldown reduction -2 sec', 'Bonus Potential', 'STR +99%']
window.reviewRecognitions = 0
window.reviewRequests = []
window.fetch = async (url, options) => {
  window.reviewRequests.push({ url: String(url), method: options?.method ?? 'GET' })
  return new Response(JSON.stringify({ ...flame.armor.data, ...potential.hat200.data }), { headers: { 'Content-Type': 'application/json' } })
}
export default function Probe() {
  const planner = useEquipmentPlanner()
  const [active, setActive] = useState(true)
  useEffect(() => { window.reviewPlanner = planner; window.setReviewActive = setActive }, [planner])
  return <div className="mw-theme" hidden={!active}><EquipmentWindow active={active} equipmentClass={planner.setupClass} mapleClasses={['Hero']}
    equipment={planner.setupEquipment} activeSlot={planner.activeSlot ?? 'hat'} onActivate={planner.setActiveSlot}
    onSelect={planner.selectEquipment} onRemove={planner.removeEquipment} onMapleClassChange={planner.updateEquipmentClass}
    onExport={planner.exportEquipmentJson} onImport={text => { window.reviewApplications = (window.reviewApplications ?? 0) + 1; planner.importEquipmentJson(text) }} onOpenStats={() => {}}
    dirty={planner.setupDirty} onSave={planner.saveEquipmentSetup} onDiscard={planner.discardEquipmentSetup}
    saveError={planner.saveError} saveConfirmed={planner.saveConfirmed} /></div>
}
createRoot(document.getElementById('root')).render(<StrictMode><Probe /></StrictMode>)
