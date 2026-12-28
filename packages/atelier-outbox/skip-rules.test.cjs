'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {skipRules} = require('./skip-rules.cjs')

test('routes by verified proof or core platform and never accepts the source supplied by the view', async () => {
  const base = { projectId:'p', taskId:'t', createdAt:42, state:'pending', revision:1 }
  const items = ['Discord','Notion','Google Slides','Asana','GitHub'].map((service,i) =>
    ({ ...base, service, id:String(i), target:'example/'+i }))
  const core = ['github.reply','asana.comment','calendar.invite'].map((action,i) =>
    ({ ...base, action, id:String(i), target:'core/'+i }))
  const providers = ['atelier-discord','atelier-notion-sync','atelier-slides-sync','atelier-asana-sync','atelier-github-pr']
  const proof = id => Number(id) < 3 ? { packageId:providers[id], key:'event'+id, target:'example/'+id } : null
  const writes = []
  const api = {skipProviders:()=>providers,skipRules:async(provider, request)=>{
    if (request.op==='options') return request.sources.map(s=>[{kind:'scope',subject:s.target,label:provider}])
    writes.push([provider,request])
    return {created:true,id:'rule'}
  }}
  const rules=skipRules(api,{proof,list:()=>({items}),dismiss:()=>true},{list:()=>core,decide:()=>{throw Error('stale')}})
  await rules.decorate(items,core)
  assert.deepEqual(items.map(i=>i.skipOptions[0].label),providers)
  assert.deepEqual(core.map(i=>i.skipOptions?.[0].label),[providers[4],providers[3],undefined])
  const chosen={...items[1],skipRule:items[1].skipOptions[0],projectId:'wrong',key:'fake',target:'wrong'}
  await rules.dismiss(chosen)
  assert.deepEqual(writes[0], [providers[1],{op:'add',kind:'scope',subject:'example/1',
    source:{projectId:'p',taskId:'t',createdAt:42,key:'event1',target:'example/1'}}])
  await assert.rejects(rules.dismiss({...core[0],skipRule:core[0].skipOptions[0]},true), /stale/)
  assert.deepEqual(writes.at(-1), [providers[4],{op:'remove',id:'rule'}])
})
