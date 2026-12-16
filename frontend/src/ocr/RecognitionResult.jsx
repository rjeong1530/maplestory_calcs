import EquipmentIcon from '../components/EquipmentIcon'
import { equipmentIssue } from './reviewEquipment'
import { batchFieldLabels, batchFieldValue, batchFlameTotals } from './batchReview'
import './recognition-result.css'

export default function RecognitionResult({ candidate, equipmentClass, selectedFields, onSelect, flameOptions }) {
  const identity = candidate.fields.equipment
  const match = identity.value
  if (!match) return <div className="ocr-equipment-result" role="status">
    <strong>{identity.status === 'rejected' ? 'Equipment not supported' : 'Choose the equipment to continue'}</strong>
    <p>{equipmentIssue(identity.reason, equipmentClass)}</p>
    <p className="mw-help">Use a compatible equipment screenshot. If the name was read incorrectly, correct the equipment selection above.</p>
  </div>
  return <div className="ocr-recognition-result">
    <div className="ocr-equipment-result ocr-equipment-match">
      <EquipmentIcon item={match.item} />
      <div><strong>{match.item.name}</strong><p>{match.slot}</p></div>
    </div>
    <div className="ocr-recognized-stats" aria-label="Recognized equipment stats">
      {Object.entries(batchFieldLabels).map(([key, label]) => {
        const field = candidate.fields[key]
        const supported = field.status !== 'unsupported'
        const totals = key === 'flames' ? batchFlameTotals(field, flameOptions) : null
        return <div className="ocr-recognized-stat" key={key}>
          <div className="ocr-stat-heading"><strong>{label}</strong><span>{field.reason === 'enhancement-not-applicable' ? 'Not applicable' : !supported ? 'Excluded' : field.status === 'accepted' ? 'Ready' : 'Check screenshot'}</span></div>
          <p>{batchFieldValue(key, field)}</p>
          {totals && <p><strong>Flame totals: {totals}</strong>{field.status === 'partial' && ' (recognized lines only)'}</p>}
          {supported && field.confidence !== null && field.confidence < 60 && <p className="mw-help">Verify against the screenshot.</p>}
          {supported && <label><input type="checkbox" checked={selectedFields.includes(key)} onChange={event => onSelect(key, event.target.checked)} /><span>Import {label}</span></label>}
        </div>
      })}
    </div>
  </div>
}
