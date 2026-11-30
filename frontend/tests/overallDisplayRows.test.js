import test from 'node:test'
import assert from 'node:assert/strict'
import { overallDisplayRows } from '../src/data/overallDisplayRows.js'

const star = (start, step, extra = {}) => ({category:'starforce',name:'Endless Terror',slot:'ring-1',
  start_star:start,next_star:start+1,step,action_cost_mesos:100,expected_score_gain:2,
  expected_booms:.1,gain_per_meso:.02,cumulative_cost_mesos:step*100,...extra})

test('Overall preserves Star Force range boundaries when a roll ranks between them', () => {
  const input = [star(1,1,{next_star:10,action_cost_mesos:1000,expected_score_gain:20,cumulative_cost_mesos:1000}),
    {category:'potential',name:'Endless Terror',slot:'ring-1',step:2,action_cost_mesos:50,cumulative_cost_mesos:1050},
    star(10,3,{next_star:15,action_cost_mesos:500,expected_score_gain:10,cumulative_cost_mesos:1550}),
    {category:'potential',name:'Endless Terror',slot:'ring-1',step:4,action_cost_mesos:25,cumulative_cost_mesos:1575},
    star(15,5,{next_star:16,action_cost_mesos:200,expected_score_gain:4,cumulative_cost_mesos:1775})]
  const before = structuredClone(input)
  const rows = overallDisplayRows(input)
  assert.deepEqual(rows,input)
  assert.deepEqual(rows.map(row => row.category),['starforce','potential','starforce','potential','starforce'])
  assert.deepEqual(rows.filter(row => row.category === 'starforce').map(row => [row.start_star,row.next_star]),
    [[1,10],[10,15],[15,16]])
  assert.deepEqual(input,before,'response is not mutated')
})

test('Overall combines adjacent sequential Star Force ranges and preserves their total values', () => {
  const input = [star(1,1,{next_star:10,action_cost_mesos:900,expected_score_gain:9,cumulative_cost_mesos:900}),
    star(10,2,{next_star:15,action_cost_mesos:600,expected_score_gain:3,cumulative_cost_mesos:1500})]
  const rows = overallDisplayRows(input)
  assert.equal(rows.length,1)
  assert.equal(rows[0].start_star,1)
  assert.equal(rows[0].next_star,15)
  assert.equal(rows[0].step,1)
  assert.equal(rows[0].action_cost_mesos,1500)
  assert.equal(rows[0].expected_score_gain,12)
  assert.equal(rows[0].expected_booms,.2)
  assert.equal(rows[0].gain_per_meso,12/1500)
  assert.equal(rows[0].cumulative_cost_mesos,1500)
})

test('Overall grouped efficiency uses total gain / total cost, not an average of ratios', () => {
  const [row] = overallDisplayRows([star(0,1),star(1,2,{action_cost_mesos:300,expected_score_gain:3,gain_per_meso:.01})])
  assert.equal(row.action_cost_mesos,400)
  assert.equal(row.expected_score_gain,5)
  assert.equal(row.gain_per_meso,5/400)
  assert.equal(overallDisplayRows([star(0,1,{action_cost_mesos:0}),star(1,2,{action_cost_mesos:0})])[0].gain_per_meso,null)
})

test('Overall preserves item, copy, gap, laddering and transfer boundaries', () => {
  for (const extra of [{slot:'ring-2'},{name:'Other ring'},{copy_label:'Spare'},
    {start_star:3},{category:'flames'},{laddering:true},{transfer_route:'trace_only'},{transfer_options:[]}]) {
    assert.equal(overallDisplayRows([star(0,1),star(1,2,extra)]).length,2,JSON.stringify(extra))
  }
  assert.equal(overallDisplayRows([star(0,1,{laddering:true}),star(1,2)]).length,2)
  assert.equal(overallDisplayRows([star(0,1),star(1,2),star(2,3,{laddering:true}),star(3,4)]).length,3)
  const unchanged = star(0,1,{cumulative_cost_mesos:250})
  assert.deepEqual(overallDisplayRows([unchanged]),[unchanged])
  assert.deepEqual(overallDisplayRows([]),[])
})
