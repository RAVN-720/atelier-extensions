'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const {loadPoints} = require('../points.cjs')

const config = {workspace:'1', teamId:'2', pointsProjectId:'3', anchor:{number:9,year:2026,monthDay:'0115'}}
const periods = [{gid:'11',name:'Sprint 8 1225-0114（new）'}, {gid:'12',name:'Sprint 9 0115-0204'}]
const membership = (gid, name='Done') => ({project:{gid}, section:{name}})
function task(gid, extra={}) {
  return {gid, workspace:{gid:'1'}, completed_at:'2026-01-31T16:00:00Z',
    parent:{gid:'100', parent:{gid:'200', memberships:[membership('3')]}},
    memberships:[membership('11'),membership('12')],
    custom_fields:[{name:'Cost',display_value:'XXS（0.5）'}, {name:'estimate',number_value:5}], ...extra}
}
const page = (data, next_page=null) => ({ok:true,json:async()=>({data,next_page})})

test('counts PM-linked leaf tasks once by local completion date and respects the latest sprint section', async()=>{
  const rows = await loadPoints(config,'key','2026-02-02',async(href,opts)=>{
    const u = new URL(href)
    assert.equal(u.hostname,'app.asana.com')
    assert.equal(opts.method,'GET')
    assert.equal(opts.redirect,'error')
    if (u.pathname.endsWith('/projects')) return page(periods)
    if (u.pathname.endsWith('/11/tasks')) return page([task('101')])
    if (u.searchParams.has('offset')) return page([task('102',{custom_fields:[{name:'estimate',number_value:3}]})])
    return page([
      task('101'), task('103',{completed_at:'2026-02-03T04:00:00Z'}), task('104',{completed_at:null}),
      task('105',{memberships:[membership('11'),membership('12','Canceled')]}),
      task('106',{parent:null}), task('100',{parent:null,memberships:[membership('12'),membership('3')]}),
    ],{offset:'more',uri:'https://invalid.example'})
  })
  assert.deepEqual(rows,[{month:'2026-01',value:0,count:0,missing:0},{month:'2026-02',value:0.5,count:2,missing:1}])
})

test('skips months with incomplete sprint coverage and rejects incomplete reads',async()=>{
  const data = [periods[1]]
  const network = async url => page(url.includes('/teams/')?data:[])
  assert.deepEqual(await loadPoints(config,'key','2026-02-02',network),[{month:'2026-02',value:0,count:0,missing:0}])
  await assert.rejects(loadPoints(config,'key','2026-02-02',async url=>url.includes('/teams/')?page(data):{ok:false}))
  await assert.rejects(loadPoints(config,'key','2026-02-02',async url=>url.includes('/teams/')?page(data):page([task('101',{workspace:{gid:'4'}})])))
})
