const {test}=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
const {JSDOM}=require('jsdom')

async function waitFor(read){
  for(let i=0; i<120; i++){
    const result=read()
    if(result)return result
    await new Promise(resolve=>setTimeout(resolve,15))
  }
  assert.fail('Expected UI did not appear')
}

test('scope checks to group, keep inline changes, confirm exact revisions and schedule',async t=>{
  const dom=new JSDOM('<div id="root"></div>',{runScripts:'outside-only',pretendToBeVisual:true})
  const w=dom.window
  t.after(()=>w.close())
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true}
  const $=selector=>w.document.querySelector(selector)
  const all=selector=>[...w.document.querySelectorAll(selector)]
  const items=['Cloud','Cloud','Leaf'].map((project,id)=>({
    projectId:project,project,id:String(id),task:'Sample',taskId:'task'+id,
    revision:1,service:'Desk',recipient:'Example',target:'Case '+id,title:'Review '+id,
    body:'Hello',attachments:[],mode:id===1?'direct':'agent',state:'pending'
  }))
  const decisions=[]
  w.atelierView={
    onState(cb){cb({active:true});return ()=>{}},
    async call(path,input){
      if(path==='atelier-outbox.list')return {items:structuredClone(items),timeZone:'Asia/Taipei'}
      if(path==='atelier-outbox.save') {
        const row=items[input.id]
        assert.equal(row.revision,input.revision)
        row.revision++
        row.body=input.body
        return {...row}
      }
      if(path==='atelier-outbox.decide'){
        decisions.push(JSON.parse(JSON.stringify(input)))
        return {items:[]}
      }
      if(path==='atelier-outbox.connections') return {projects:[{id:'a',name:'Cloud',github:true,asana:false}]}
      assert.fail('Unexpected procedure')
    }
  }
  w.eval(readFileSync(__dirname+'/dist/view.js','utf8'))
  await waitFor(()=>$('textarea'))
  assert.equal(all('.group-title').length,2)
  const box=$('textarea')
  Object.getOwnPropertyDescriptor(w.HTMLTextAreaElement.prototype,'value').set.call(box,'Changed')
  box.dispatchEvent(new w.Event('input',{bubbles:true}))
  box.dispatchEvent(new w.FocusEvent('focusout',{bubbles:true}))
  await waitFor(()=>items[0].revision===2)
  $('.group-title input').click()
  await waitFor(()=>all('.row input:checked').length===2)
  all('.modes button')[1].click()
  await waitFor(()=>all('.group-title').length===3)
  assert.equal(all('.row input:checked').length,2)
  all('.row button')[1].click()
  await waitFor(()=>$('textarea').value==='Hello')
  assert.equal($('input[type=file]'),null)
  $('.actions .primary').click()
  await waitFor(()=>$('dialog'))
  assert.equal(decisions.length,0)
  assert.ok($('dialog').textContent.includes('Changed'))
  $('dialog footer .primary').click()
  await waitFor(()=>decisions.length)
  assert.equal(decisions[0].action,'schedule')
  assert.ok(decisions[0].sendAt>Date.now())
  assert.deepEqual(decisions[0].items,[{id:'0',revision:2},{id:'1',revision:1}])
  await waitFor(()=>!$('dialog'))
  $('.top .icon-btn').click()
  await waitFor(()=>$('input[type=password]'))
  assert.equal($('input[type=password]').value,'')
  $('.connections button').click()
  await waitFor(()=>$('.connections button.danger'))
})
