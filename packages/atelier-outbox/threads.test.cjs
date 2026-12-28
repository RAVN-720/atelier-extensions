const {test}=require('node:test')
const assert=require('node:assert/strict')
const {locate,fromOutbox,fromCore,coreEdit,groupThreads,isEarlierReply,groupRows,orders,slackRef,slackText}=require('./threads.cjs')

test('replies to the same conversation share one thread key',()=>{
  const parent='https://sample-team.slack.com/archives/C0SAMPLE1/p1766200000000100'
  const reply='https://sample-team.slack.com/archives/C0SAMPLE1/p1766200009000200?thread_ts=1766200000.000100&cid=C0SAMPLE1'
  assert.equal(locate('slack',parent).key,locate('slack',reply).key)
  assert.notEqual(locate('slack',parent).key,locate('slack','https://sample-team.slack.com/archives/C0SAMPLE1').key)
  assert.equal(locate('github','https://github.com/Sample-Org/App/pull/7').key,locate('github','https://github.com/sample-org/app/pull/7').key)
  assert.notEqual(locate('github','https://github.com/sample-org/app/pull/7#discussion_r5').key,locate('github','https://github.com/sample-org/app/pull/7').key)
  assert.equal(locate('asana','https://app.asana.com/0/1/2').key,locate('asana','https://app.asana.com/1/9/project/1/task/2').key)
  const page='a'.repeat(32), discussion='b'.repeat(32)
  const comment=locate('notion','https://app.notion.com/p/'+page+'?d='+discussion)
  assert.equal(comment.key,locate('notion','https://www.notion.so/team/Plan-'+page+'?d='+discussion).key)
  assert.notEqual(comment.key,locate('notion','https://app.notion.com/p/'+page).key)
  assert.equal(comment.thread,true)
  assert.equal(locate('other','Case 1').key,'other:Case 1')
})

test('pending message bodies can be edited and round trip without changing unrelated formats',()=>{
  for (const action of ['asana.comment','asana.description','github.reply','github.comment','github.description','slack.post']) {
    const asana=action.startsWith('asana.')
    const d=fromCore({action,state:'pending',body:'<body>One &amp; two</body>'})
    assert.equal(d.editable,true)
    assert.equal(d.body,asana?'One & two':d.item.body)
    assert.deepEqual(coreEdit(d),{})
    assert.deepEqual(coreEdit({...d,body:'New <three> & four'}),{body:asana?'<body>New &lt;three&gt; &amp; four</body>':'New <three> & four'})
    for (const state of ['scheduled','sent','sending','attention']) {
      const closed=fromCore({...d.item,state})
      assert.equal(closed.editable,false)
      assert.deepEqual(coreEdit({...closed,body:'new'}),{})
    }
  }
  for (const action of ['asana.complete','asana.assign']) {
    assert.equal(fromCore({action,state:'pending',body:null}).editable,false)
  }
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
  assert.equal(html.editable,true)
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

const message=(id,tasks,extra={})=>({id,projectId:'p',project:'Shop',workspace:'acme.slack.com',author:'U0000000002',text:'Can <@U0000000001> check?',postedAt:Number(id)*1000,
  url:'https://acme.slack.com/archives/C0000000001/p'+id+'000100?thread_ts=1766200000.000100&cid=C0000000001',tasks,...extra})
const doing=(id,state)=>({id,title:'Task '+id,state,step:'Development',detail:null})

test('a message a task is handling is one conversation, and drafts to decide come first',()=>{
  const {groupThreads,messageRef}=require('./threads.cjs')
  const messages=[message('1766200300',[doing('a','queued'),doing('b','replying')]),message('1766200200',[doing('a','queued')])]
  const [only,...rest]=groupThreads([],messages)
  assert.equal(rest.length,0)
  assert.equal(only.state,'working')
  assert.deepEqual(only.messages.map(m=>m.id),['1766200200','1766200300'])
  assert.deepEqual(only.tasks.map(t=>t.id),['b','a'])
  assert.deepEqual([only.project,only.latest,only.pending],['Shop',1766200300000,0])
  assert.deepEqual(messageRef(messages[0]).ids,['U0000000002','C0000000001','U0000000001'])
  const draft=state=>({key:'c:1',id:'1',origin:'core',projectId:'p',project:'Shop',source:'slack',thread:'slack:acme:C0000000001:1766200000.000100',state,createdAt:1,sentAt:null})
  const states=state=>groupThreads([draft(state)],messages).map(t=>[t.state,t.tasks.length])
  assert.deepEqual(states('pending'),[['pending',2]])
  assert.deepEqual(states('scheduled'),[['scheduled',2]])
  assert.deepEqual(states('sent'),[['working',2]])
  assert.deepEqual(groupThreads([draft('sent')]).map(t=>t.state),['sent'])
})

test('a calendar invite joins the thread of the message it answers',()=>{
  const { fromCore, fromOutbox, groupThreads } = require('./threads.cjs')
  const dm='https://sample-team.slack.com/archives/D0SAMPLE1/p1766200000000100'
  const invite={id:'c1',revision:'r',taskId:'t',task:'DM',projectId:'p',project:'P',action:'calendar.invite',target:'https://calendar.google.com/calendar/r',
    body:'',state:'pending',createdAt:2,conversation:dm,invite:{title:'1-1',when:'2027/1/13（三）14:00–15:00',timeZone:'Asia/Taipei',
      attendees:['kai@example.org'],repeat:[],location:null,meet:true,note:null}}
  const reply={id:'1',revision:1,projectId:'p',project:'P',task:'DM',taskId:'t',service:'Slack',target:dm,title:'Reply',body:'OK',state:'pending',createdAt:1}
  const d=fromCore(invite)
  assert.deepEqual([d.source,d.title,d.editable,d.target],['slack','日曆邀請',false,dm])
  assert.equal(d.body,'1-1\n2027/1/13（三）14:00–15:00 Asia/Taipei\n邀請 kai@example.org\nGoogle Meet')
  const [thread]=groupThreads([fromOutbox(reply),d])
  assert.deepEqual([thread.drafts.length,thread.title,thread.pending],[2,'Reply',2])
  // Without a conversation it stands alone.
  assert.equal(fromCore({...invite,conversation:null}).thread,'calendar:c1')
})

test('Slack mrkdwn reads as text with names, links and the basic styles; snake_case and an open fence stay text', () => {
  const { slackMarkup, peopleTitle } = require('./threads.cjs')
  assert.deepEqual(slackMarkup('hi <@U1> in <#C1|team>: *bold* _it_ ~old~ `x` <https://example.org/a?b=1&amp;c=2|doc> &lt;ok&gt;', { U1: 'Miya' }), [
    { text: 'hi ' }, { text: '@Miya', mention: true }, { text: ' in ' }, { text: '#team', mention: true }, { text: ': ' },
    { text: 'bold', bold: true }, { text: ' ' }, { text: 'it', italic: true }, { text: ' ' }, { text: 'old', strike: true }, { text: ' ' },
    { text: 'x', code: true }, { text: ' ' }, { text: 'doc', href: 'https://example.org/a?b=1&c=2' }, { text: ' <ok>' }])
  assert.deepEqual(slackMarkup('snake_case_name 2*3*4 :pray:'), [{ text: 'snake_case_name 2*3*4 :pray:' }])
  assert.deepEqual(slackMarkup('run\n```npm test```\n```open'), [{ text: 'run\n' }, { text: 'npm test', pre: true }, { text: '\n' }, { text: '```open' }])
  assert.equal(slackMarkup('<@U9>')[0].text, '@U9')
  assert.equal(peopleTitle(['Miya']), 'Miya')
  assert.equal(peopleTitle(['A', undefined, 'B', 'C', 'D']), 'A、B、C 等 4 人')
  assert.equal(peopleTitle([undefined]), '')
})

test('synced messages share their own project and conversation with each queue',()=>{
  const {messageRef}=require('./threads.cjs')
  for (const [service,source,url,target] of [
    ['Slack','slack',message('1766200300',[]).url,message('1766200000',[]).url],
    ['Asana','asana','https://app.asana.com/1/4/project/1/task/7','https://app.asana.com/0/1/7'],
    ['GitHub','github','https://github.com/Sample-Org/App/pull/7#discussion_r5','https://github.com/sample-org/app/pull/7#discussion_r5'],
    ['Google Slides','slides','https://docs.google.com/presentation/d/Deck/edit?disco=abc','https://docs.google.com/presentation/d/Deck?disco=abc'],
    ['Notion','notion','https://app.notion.com/p/'+'a'.repeat(32)+'?d='+'b'.repeat(32),'https://www.notion.so/team/Plan-'+'a'.repeat(32)+'?d='+'b'.repeat(32)]
  ]) {
    const m=message('1766200300',[doing('a','queued')],{url,service,author:'Casey'})
    if (source !== 'slack') assert.equal(messageRef(m),null)
    const sent=fromOutbox({id:'s',projectId:m.projectId,service,target,state:'sent',body:'Answered',createdAt:1,sentAt:m.postedAt+1})
    const state=(drafts,rows=[m])=>groupThreads(drafts,rows)[0].state
    assert.equal(state([sent]),'sent')
    assert.equal(state([sent],[m,{...m,postedAt:m.postedAt+2}]),'working')
    assert.equal(state([sent,{...sent,sentAt:m.postedAt+3}],[{...m,postedAt:m.postedAt+2}]),'sent')
    assert.equal(state([{...sent,body:'',actions:[{}]}]),'working')
    assert.equal(state([sent,{...sent,state:'pending'}]),source==='slack'?'sent':'pending')
    assert.equal(state([sent,{...sent,state:'pending',target:url}]),'pending')
    const action={slack:'slack.post',github:'github.reply',asana:'asana.comment'}[source]
    if(action) {
      const core=fromCore({...sent.item,action})
      assert.equal(state([core]),'sent')
      assert.equal(state([{...core,item:{action:'calendar.invite'}}]),'working')
    }
    const [row]=groupThreads([],[m])
    assert.deepEqual([row.source,row.state,row.title,row.target],[source,'working','Casey',url])
    const draft=fromOutbox({id:'d',projectId:m.projectId,service,target:source==='slack'?url:target,state:'pending'})
    for(const state of ['pending','scheduled','sending','attention']) {
      const list=groupThreads([{...draft,state}],[m])
      assert.deepEqual(list.map(t=>[t.source,t.state,t.tasks.length]),[[source,state,1]])
    }
    assert.equal(groupThreads([draft],[{...m,projectId:'another'}]).length,2)
    const done={...m,completed:true}
    assert.equal(groupThreads([],[done])[0].state,'sent')
    assert.equal(groupThreads([draft],[done])[0].state,'pending')
    assert.equal(groupThreads([draft],[done,m])[0].tasks[0].state,'queued')
    assert.equal(groupThreads([draft],[m,done])[0].tasks[0].state,'queued')
  }
})

test('scheduled Slack replies use the delivered post within the thread, not the scheduling attempt',()=>{
  const m=message('1766200300',[doing('a','idle')])
  const d=fromCore({action:'slack.post',projectId:m.projectId,target:m.url,state:'sent',sentAt:1,
    url:message('1766200301',[]).url,createdAt:1})
  assert.equal(groupThreads([d],[m])[0].state,'sent')
  assert.equal(groupThreads([d],[m,message('1766200302',m.tasks)])[0].state,'working')
})

test('a DM reply covers previous top-level messages of its task but not a follow-up or explicit thread',()=>{
  const dm = 'https://sample-team.slack.com/archives/D0SAMPLE1/p'
  const row = n => message(String(1766200000+n),[doing('a','idle')],{url:dm+(1766200000+n)+'000100'})
  const first=row(1), second=row(5), next=row(12)
  const draft = (m,state) => fromOutbox({id:m.id,taskId:'a',projectId:'p',service:'Slack',target:m.url,
    state,body:'Reply',createdAt:m.postedAt+1,sentAt:second.postedAt+1000})
  const drafts=[draft(first,'superseded'),draft(second,'sent')]
  const states = rows => groupThreads(drafts,rows).map(t=>t.state)
  assert.deepEqual(states([first,second]),['sent'])
  assert.deepEqual(states([first,second,next]),['working'])
  assert.equal(groupThreads(drafts,[first,second,next])[0].target,next.url)
  assert.deepEqual(states([{...next,completed:true}]),['sent'])
  assert.deepEqual(states([{...next,attention:true}]),['attention'])
  assert.deepEqual(states([{...first,tasks:[doing('b','queued')]}]),['sent','working'])
  assert.deepEqual(states([{...first,url:first.url+'?thread_ts=1766200000.000100'}]),['sent','working'])
  assert.deepEqual(states([{...first,url:first.url.replace('sample-team','other')}]),['sent','working'])
  assert.equal(groupThreads([],[first,second]).length,1)
  assert.equal(groupThreads([],[{...first,attention:true}])[0].state,'attention')
  assert.equal(groupThreads([],[{...first,completed:true},{...second,completed:true}])[0].state,'sent')
})

test('a Slack follow-up owns the row and review actions while earlier drafts stay in history',()=>{
  const first=message('1766200200',[doing('old','replying')],{author:'Lena',completed:true})
  const next=message('1766200300',[doing('current','working')],{author:'Mina',place:'#design',text:'Can we change it?'})
  const earlier=fromOutbox({id:'a',service:'Slack',projectId:'p',title:'Prior topic',taskId:'old',
    target:first.url,state:'pending',body:'Prior draft',createdAt:next.postedAt+300})
  const [active,...others]=groupThreads([earlier],[next,first])
  assert.deepEqual(others,[])
  assert.deepEqual([active.title,active.place,active.target,active.taskId],['Mina','#design',next.url,'current'])
  assert.deepEqual([active.state,active.pending,active.currentMessageId,active.currentDraftKey],['working',0,next.id,null])
  assert.equal(active.tasks[0].state,'working')
  assert.equal(isEarlierReply(active,earlier),true)
  assert.deepEqual(active.drafts,[earlier])
  assert.equal(groupThreads([earlier],[{...next,attention:true}])[0].state,'attention')
  const current=fromCore({id:'b',projectId:'p',taskId:'current',action:'slack.post',
    target:next.url,state:'pending',body:'New draft',createdAt:next.postedAt+100})
  for(const rows of [[next,first],[first],[]]){
    const [review]=groupThreads([current,earlier],rows)
    assert.equal(review.id,active.id)
    assert.deepEqual([review.state,review.pending,review.currentDraftKey,review.target],['pending',1,current.key,next.url])
    assert.equal(review.currentMessageId,rows.includes(next)?next.id:null)
    assert.equal(isEarlierReply(review,earlier),true)
    assert.equal(isEarlierReply(review,current),false)
    assert.deepEqual(review.drafts.map(d=>d.key),[current.key,earlier.key])
  }
  const sent = {...current,state:'sent',sentAt:next.postedAt+500}
  for(const rows of [[],[first]]){
    const [delivered]=groupThreads([earlier,sent],rows)
    assert.deepEqual([delivered.state,delivered.pending,delivered.target,delivered.currentMessageId],['sent',0,next.url,null])
    assert.equal(isEarlierReply(delivered,earlier),true)
  }
  const [done]=groupThreads([earlier],[first,{...next,completed:true}])
  assert.deepEqual([done.state,done.pending,done.title,done.currentDraftKey],['sent',0,'Mina',null])
  assert.deepEqual(done.drafts,[earlier])
})

test('only older pending Slack channel replies with an exact permalink become history',()=>{
  const first=message('1766200200',[doing('t','working')])
  const next={...first,id:'next',url:first.url.replace('000100?','000101?')}
  const draft=fromOutbox({id:'a',service:'Slack',projectId:'p',target:first.url,state:'pending'})
  const [thread]=groupThreads([draft],[next,first])
  assert.equal(thread.currentMessageId,next.id)
  assert.equal(isEarlierReply(thread,draft),true)
  for(const change of [{target:next.url},{target:''},{source:'github'},{state:'scheduled'},{state:'attention'},
    {state:'sent'},{state:'sending'},{invite:{}},{target:first.url.replace('/C0','/D0')}]){
    assert.equal(isEarlierReply(thread,{...draft,...change}),false)
  }
})
