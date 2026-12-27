'use strict'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const { JSDOM } = require('jsdom')
const { readFileSync } = require('node:fs')
const view = readFileSync(__dirname + '/dist/view.js','utf8')
async function wait(fn) {
  for (let i=0; i<100; i++) { const result=fn(); if (result) return result; await new Promise(resolve=>setTimeout(resolve,10)) }
  assert.fail('Expected settings not visible')
}
test('settings use a host credential picker and retain confirmed content through a failed refresh',async t=>{
  const w=new JSDOM('<div id="root"></div>',{runScripts:'outside-only',pretendToBeVisual:true}).window
  t.after(()=>w.close())
  const handlers=[]
  const calls=[]
  let connections=[], fail=false
  w.atelierView={
    onState(fn){handlers.push(fn);fn({locale:'zh-TW',active:true})},
    requestHost:async kind=>{ assert.equal(kind,'pick-credential'); return {id:'handle'} },
    call:async(name,input)=>{
      if (name==='atelier-discord.connect') {
        calls.push(input.credential)
        connections=[{id:'10',channel:'11',name:'Demo',routes:[],options:[],project:'Sample'}]
      }
      if(fail)throw Error('temporary')
      return {connections}
    }
  }
  w.eval(view)
  const find=label=>[...w.document.querySelectorAll('button')].find(b=>b.textContent===label)
  ;(await wait(()=>find('新增公告 Webhook'))).click()
  await wait(()=>find('選擇 Discord Bot 權杖'))
  assert.deepEqual(calls,['handle'])
  fail=true
  handlers.forEach(fn=>fn({active:true,locale:'en'}))
  await wait(()=>find('Choose Discord bot token'))
  assert.ok(w.document.body.textContent.includes('#11'))
  assert.equal(w.document.querySelector('[role=alert]'),null)
})
