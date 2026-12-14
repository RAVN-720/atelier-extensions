const test = require('node:test')
const assert = require('node:assert/strict')
const {schedule} = require('../schedule.cjs')
test('rolls over years, drops retros and identifies four consecutive projects', () => {
  const projects = ['Sprint 7 1201-1220','🌟Sprint 8 1221-0104','Sprint 9 0105-0118','Sprint 10 0119-0201','Retro Sprint 9 0105-0118','Sprint 11 0202-0215'].map((name,i)=>({gid:String(i),name}))
  const anchor={number:7,year:2025,monthDay:'1201'}
  const rows=schedule(projects,anchor,'2026-01-04')
  assert.deepEqual(rows.map(r=>r.gid),['0','1','2','3'])
  assert.equal(rows[1].end,'2026-01-04')
  assert.deepEqual(schedule(projects,anchor,'2026-01-05').map(r=>r.gid),['1','2','3','5'])
})
test('rejects reads outside own view before touching vault',async()=>{
  let handlers
  require('../index.cjs').register({caller:{fromOwnView:()=>false},errors:{ValidationError:Error},paths:{dataDir:()=>'.'},hooks:{handlers:h=>{handlers=h}}})
  await assert.rejects(handlers['atelier-team-timeline.read'](),/只能/)
})
