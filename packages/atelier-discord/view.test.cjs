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

test('restores account rows during a pending refresh, without storing grants or replacing an unchanged row', async t => {
  const w = new JSDOM('<div id="root"></div>',{runScripts:'outside-only',pretendToBeVisual:true}).window
  t.after(() => w.close())
  const cached = { connections: [{id:'10', name:'Demo', project:'Example', routes:[], options:[]}] }
  let refresh, saved, tracked = 0
  w.atelierView = {
    onState(fn){fn({active:true,locale:'zh-TW'});return ()=>{}},
    async readConfirmed(){return cached},
    async saveConfirmed(_, data){saved = data},
    trackRead(read){tracked++;return read},
    call(){return new Promise(done => {refresh = done})}
  }
  w.eval(view)
  const row = await wait(() => w.document.querySelector('[data-part=connection-row]'))
  assert.match(row.textContent,/Demo/)
  assert.equal(tracked,1)
  assert.equal(w.document.querySelector('[aria-busy=true], [role=alert]'), null)
  refresh({connections:[{...cached.connections[0],name:'Updated',credential:{id:'sensitive',name:'Sample'},pending:{url:'sensitive'}}]})
  await wait(() => saved && row.textContent.includes('Updated'))
  assert.equal(w.document.querySelector('[data-part=connection-row]'),row)
  assert.doesNotMatch(JSON.stringify(saved),/sensitive/)
  assert.equal(saved.connections[0].name,'Updated')
})

test('a reconnect link opens the named server from the cached list, then keeps it open through refresh', async t => {
  const w = new JSDOM('<div id="root"></div>', { runScripts:'outside-only', pretendToBeVisual:true }).window
  t.after(() => w.close())
  const cached = { connections: ['10','20'].map(id => ({ id, channel: id+'1', name:'Demo', routes:[], options:[] })) }
  let refresh
  w.atelierView = {
    onState(fn){ fn({ active:true, locale:'zh-TW', params:{ connectionId:'20' } }) },
    readConfirmed:async () => cached,
    call:() => new Promise(done => { refresh = done })
  }
  w.eval(view)
  const heading = await wait(() => w.document.querySelector('[data-part=connection-detail] h1'))
  assert.equal(heading.textContent, 'Demo · 20')
  refresh({ connections: [cached.connections[0], { ...cached.connections[1], name:'Studio' }] })
  await wait(() => heading.textContent === 'Studio · 20')
  assert.equal(heading, w.document.querySelector('[data-part=connection-detail] h1'))
})
