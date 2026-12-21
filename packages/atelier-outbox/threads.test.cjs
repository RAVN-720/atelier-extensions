const {test}=require('node:test')
const assert=require('node:assert/strict')
const {locate,fromOutbox,fromCore,groupThreads,groupRows,orders,slackRef,slackText}=require('./threads.cjs')

test('replies to the same conversation share one thread key',()=>{
  const parent='https://sample-team.slack.com/archives/C0SAMPLE1/p1766200000000100'
  const reply='https://sample-team.slack.com/archives/C0SAMPLE1/p1766200009000200?thread_ts=1766200000.000100&cid=C0SAMPLE1'
  assert.equal(locate('slack',parent).key,locate('slack',reply).key)
  assert.notEqual(locate('slack',parent).key,locate('slack','https://sample-team.slack.com/archives/C0SAMPLE1').key)
  assert.equal(locate('github','https://github.com/Sample-Org/App/pull/7').key,locate('github','https://github.com/sample-org/app/pull/7').key)
  assert.notEqual(locate('github','https://github.com/sample-org/app/pull/7#discussion_r5').key,locate('github','https://github.com/sample-org/app/pull/7').key)
  assert.equal(locate('asana','https://app.asana.com/0/1/2').key,locate('asana','https://app.asana.com/1/9/project/1/task/2').key)
  assert.equal(locate('other','Case 1').key,'other:Case 1')
})

test('both queues group by project and conversation; the thread takes its most urgent state',()=>{
  const target='https://sample-team.slack.com/archives/C0SAMPLE1/p1766200000000100'
  const mine=fromOutbox({id:'1',revision:2,projectId:'p',project:'P',task:'Reply',taskId:'t',service:'Slack',recipient:'Example',
    target,title:'Release date',context:'When?',body:'Tuesday',attachments:[],mode:'agent',state:'sent',sendAt:5,createdAt:1})
  const core=fromCore({id:'c',revision:'r',projectId:'p',project:'P',task:'Follow-up',taskId:'t2',action:'slack.post',target,
    body:'Reminder',proposedAt:9,sendAt:null,state:'pending',createdAt:3,sentAt:null,url:null,reason:null,reschedulable:false})
  const elsewhere=fromCore({...core.item,id:'d',projectId:'q',project:'Q'})
  const html=fromCore({...core.item,id:'e',action:'asana.comment',target:'https://app.asana.com/0/1/2',body:'<body>Done &amp; <b>shipped</b></body>'})
  assert.equal(html.body,'Done & shipped')
  assert.equal(html.editable,false)
  assert.equal(core.editable,true)
  const threads=groupThreads([mine,core,elsewhere])
  assert.equal(threads.length,2)
  const shared=threads.find(t=>t.projectId==='p')
  assert.deepEqual(shared.drafts.map(d=>d.key),['x:1','c:c'])
  assert.equal(shared.state,'pending')
  assert.equal(shared.pending,1)
  assert.equal(shared.title,'回覆 Slack 討論串')
  assert.equal(shared.nextSend,9)
  const titled=groupThreads([{...mine,state:'pending'},core])[0]
  assert.equal(titled.title,'Release date')
})

test('group headers keep a stable order and orderings sort threads',()=>{
  const rows=[{source:'github',project:'B',task:'x',latest:1,nextSend:Infinity},{source:'slack',project:'A',task:'y',latest:3,nextSend:20},
    {source:'other',project:'A',task:'z',latest:2,nextSend:10}]
  assert.deepEqual(groupRows(rows,'source').map(([k])=>k),['slack','github','other'])
  assert.deepEqual(groupRows(rows,'project').map(([k])=>k),['A','B'])
  assert.deepEqual(groupRows(rows,'none').map(([k,v])=>[k,v.length]),[['',3]])
  assert.deepEqual([...rows].sort(orders.activity).map(r=>r.latest),[3,2,1])
  assert.deepEqual([...rows].sort(orders.send).map(r=>r.nextSend),[10,20,Infinity])
  assert.deepEqual([...rows].sort(orders.waiting).map(r=>r.latest),[1,2,3])
})

test('Slack text reads with names and always turns back into the same message',()=>{
  const host='sample-team.slack.com'
  const names={[host+'/U0SAMPLE1']:'miya',[host+'/U0SAMPLE2']:'miya.lin',[host+'/U0SAMPLE3']:'安娜',[host+'/U0SAMPLE4']:'miya',[host+'/C0SAMPLE1']:'team-eng','other.slack.com/U0SAMPLE5':'bo'}
  const slack=slackText(names,host)
  const same=text=>{const e=slack.edit(text);assert.equal(e.save(e.text),text);assert.equal(e.parts.map(p=>p.text).join(''),e.text);return e.text}
  assert.equal(same('Hi <@U0SAMPLE1>, <@U0SAMPLE2>請看 <#C0SAMPLE1>'),'Hi @miya, @miya.lin請看 #team-eng')
  assert.equal(same('<@U0SAMPLE3>你好 <@U0SAMPLE1>請付款'),'@安娜你好 @miya請付款')
  // Unknown people, another workspace and a second account with the same name keep their id.
  assert.equal(same('<@U0NOBODY1> <@U0SAMPLE5> <@U0SAMPLE4>'),'<@U0NOBODY1> <@U0SAMPLE5> <@U0SAMPLE4>')
  // Text that names would change stays exactly as it is sent, and is not marked as a mention.
  for(const text of ['write @miya plainly','a<@U0SAMPLE1>','<@U0SAMPLE1>ko']){
    assert.equal(same(text),text)
    assert.ok(!slack.edit(text).parts.some(p=>p.mention))
  }
  const {save,parts}=slack.edit('Hi <@U0SAMPLE1>!')
  assert.deepEqual(parts,[{text:'Hi '},{text:'@miya',mention:true},{text:'!'}])
  assert.equal(save('ask @miya. mail a@miya, @miyako'),'ask <@U0SAMPLE1>. mail a@miya, @miyako')
  assert.equal(slack.channel('C0SAMPLE1'),'#team-eng')
})

test('a draft asks for the people and the channel it shows',()=>{
  const d={source:'slack',projectId:'p',target:'https://sample-team.slack.com/archives/C0SAMPLE1/p1766200000000100',body:'<@U0SAMPLE1> <@U0SAMPLE1>',context:'from <@U0SAMPLE2>'}
  assert.deepEqual(slackRef(d),{projectId:'p',workspace:'sample-team.slack.com',ids:['C0SAMPLE1','U0SAMPLE1','U0SAMPLE2']})
  assert.equal(slackRef({...d,source:'github',target:'https://github.com/a/b/pull/1'}),null)
})
