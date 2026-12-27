import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { Collection,ChannelType } from 'discord.js';
import { TestLedger } from '../src/store.js';
import { ReviewPosts,reviewPayload,reviewKey } from '../src/review-posts.js';
import { reviewInteraction,canReview } from '../src/review-interactions.js';

const g='1566203164464513104',f='1566205298870325288',r='1566212934449893457';
const link=`https://discord.com/channels/${g}/1566206538563981483/1566255808382238942`;
const input={name:'Ryder',sheet:'https://www.dndbeyond.com/characters/123',stats:link,sample:link,set:2,resources:'gold'};
function transport(){
  const all=new Collection();let creates=0,pings=0;let fail=false;
  const normalize=p=>({...p,embeds:(p.embeds??[]).map(e=>e.toJSON?e.toJSON():e)});
  const channel={id:f,name:'character-submission',guildId:g,type:ChannelType.GuildText,permissionsFor:()=>({has:()=>true}),guild:{roles:{fetch:async()=>({mentionable:true})}}};
  channel.threads={fetchActive:async()=>({threads:all}),fetchArchived:async()=>({threads:new Collection(),hasMore:false}),create:async data=>{
    if(fail)throw new Error('Simulated missing Create Private Threads permission');
    creates++;
    const id=String(1566206000000000000n+BigInt(creates));
    const messages=new Collection();
    const thread={id,name:data.name,type:data.type,parentId:f,ownerId:'bot',archived:false,members:new Set(),first:null,
      setName:async name=>{thread.name=name;return thread;},setArchived:async v=>{thread.archived=v;},
      messages:{fetch:async arg=>typeof arg==='string'?messages.get(arg):messages},
      send:async payload=>{
        const message={id:id+'-'+messages.size,author:{id:'bot'},...normalize(payload)};
        message.edit=async p=>Object.assign(message,normalize(p));
        if(messages.size)pings++;else thread.first=message;
        messages.set(message.id,message);return message;
      }};
    thread.members.add=async user=>{Set.prototype.add.call(thread.members,user);};
    all.set(id,thread);return thread;
  }};
  return {client:{user:{id:'bot'},channels:{fetch:async id=>id===f?channel:all.get(id)}},all,get creates(){return creates;},get pings(){return pings;},set fail(value){fail=value;}};
}
test('public review creates once, mentions only moderators, updates resubmissions and decisions',async()=>{
  const db=new PGlite();
  const pool={query:db.query.bind(db),connect:async()=>({query:db.query.bind(db),release(){}})};
  const ledger=new TestLedger(pool),discord=transport();
  const posts=new ReviewPosts(pool,discord.client,g,f,r);
  try{
    await ledger.init();await ledger.characters.submit(g,'player',input);
    const url=await posts.sync('player','Ryder');assert.match(url,/discord.com\/channels/);assert.equal(discord.creates,1);
    const th=discord.all.first();
    assert.equal(th.name,'Ryder · Pending');assert.equal(th.type,ChannelType.PrivateThread);assert.ok(th.members.has('player'));
    const starter=th.first;
    assert.deepEqual(starter.allowedMentions,{parse:[],roles:[r],users:['player']});assert.match(starter.content,new RegExp(r));assert.match(starter.content,/<@player>, this private thread/);
    assert.match(starter.embeds[0].description,/Pending review/);assert.equal(starter.embeds[0].fields.length,4);
    await posts.sync('player','Ryder');assert.equal(discord.creates,1);assert.equal(discord.pings,0);
    discord.all.first().name='Ryder [legacy-review-id]';
    await db.query('UPDATE ledger_test_review_posts SET presentation_version=0');
    await posts.retryPending();assert.equal(discord.all.first().name,'Ryder · Pending');assert.equal(discord.pings,0);
    await ledger.characters.submit(g,'player',{...input,set:3});
    await posts.sync('player','Ryder');assert.equal(discord.creates,1);assert.equal(discord.pings,1);
    await posts.sync('player','Ryder');assert.equal(discord.pings,1);
    const c=await ledger.characters.review(g,'player','Ryder');
    const decision={guildId:g,playerId:'player',name:'Ryder',moderatorId:'mod',requestId:'approved',decision:'approved',note:'Reviewed all requirements'};
    await assert.rejects(ledger.characters.decide({...decision,expectedRevision:1}),/changed after/);
    await ledger.characters.decide({...decision,expectedRevision:c.revision});
    await posts.sync('player','Ryder');assert.match(starter.embeds[0].description,/Approved/);assert.equal(th.name,'Ryder · Approved');
    assert.deepEqual(starter.allowedMentions,{parse:[]});assert.equal(starter.components[0].toJSON().components[0].disabled,true);
    // Recover a post whose creation succeeded before its mapping was committed.
    await db.query('DELETE FROM ledger_test_review_posts');
    await posts.sync('player','Ryder');assert.equal(discord.creates,1);
    assert.equal((await db.query('SELECT needs_publish FROM ledger_test_characters')).rows[0].needs_publish,false);
    // A review that still points at an old forum post gets a new private thread.
    await db.query("UPDATE ledger_test_review_posts SET thread_id='old-forum-post'");
    discord.all.clear();discord.all.set('old-forum-post',{id:'old-forum-post',parentId:'old-forum',ownerId:'bot'});
    await posts.sync('player','Ryder');assert.equal(discord.creates,2);
    assert.equal((await db.query('SELECT thread_id FROM ledger_test_review_posts')).rows[0].thread_id===`old-forum-post`,false);
  }finally{await db.close();}
});
test('Discord publish failure preserves the saved submission for retry',async()=>{
  const db=new PGlite();const pool={query:db.query.bind(db),connect:async()=>({query:db.query.bind(db),release(){}})};
  const ledger=new TestLedger(pool),discord=transport();const posts=new ReviewPosts(pool,discord.client,g,f,r);
  try{
    await ledger.init();await ledger.characters.submit(g,'player',input);discord.fail=true;
    await assert.rejects(posts.sync('player','Ryder'),/Simulated/);
    assert.equal((await ledger.characters.review(g,'player','Ryder')).needs_publish,true);
    assert.equal((await db.query('SELECT * FROM ledger_test_review_posts')).rows.length,0);
    discord.fail=false;await posts.retryPending();assert.equal(discord.creates,1);
  }finally{await db.close();}
});
test('review payload uses explicit role allowlist and never allows arbitrary mentions',()=>{
  const c={guild_id:g,player_id:'p',name_key:'x',name:'@everyone',status:'pending',revision:1,sheet_url:input.sheet,stats_url:link,sample_url:link,stat_set:1,resources:'equipment'};
  assert.deepEqual(reviewPayload(c,r).allowedMentions,{parse:[],roles:[r],users:[]});
});
test('public review buttons reject nonstaff before any database decision',async()=>{
  let reply;
  const interaction={customId:'char-review:approved:'+'a'.repeat(32)+':1',guildId:g,memberPermissions:{has:()=>false},member:{roles:[]},reply:async data=>{reply=data;}};
  await reviewInteraction(interaction,{},g);assert.match(reply.embeds[0].description,/Only administrators/);
  assert.equal(canReview({memberPermissions:{has:()=>true}}),true);
  const mod='1553523287412449310',asMember=roles=>({memberPermissions:{has:()=>false},member:{roles:{cache:{has:id=>roles.includes(id)}}}});
  assert.equal(canReview(asMember([mod]),[mod]),true,'staff role from settings');
  assert.equal(canReview(asMember([mod]),[]),false,'no staff roles configured: admins only');
  assert.equal(canReview({memberPermissions:{has:()=>false},member:{roles:[mod]}},[mod]),true,'raw interaction member roles array');
});
test('request changes never approves; owner resubmission re-enables staff approval on the same post',async()=>{
  const db=new PGlite();const pool={query:db.query.bind(db),connect:async()=>({query:db.query.bind(db),release(){}})};
  const ledger=new TestLedger(pool),discord=transport();
  ledger.reviewPosts=new ReviewPosts(pool,discord.client,g,f,r);
  ledger.notifications={deliver:async()=> 'sent'};
  let sequence=0;
  const make=(customId,user='moderator',admin=true)=>{
    const interaction={id:String(++sequence),customId,guildId:g,user:{id:user},channel:{parentId:f},memberPermissions:{has:()=>admin},member:{roles:[]},isModalSubmit:()=>true,isButton:()=>false,editReply:async()=>{},reply:async()=>{},fields:{getTextInputValue:key=>key==='confirm'?'APPROVE':'Please fix the chosen stat set.'}};
    interaction.deferReply=async()=>{interaction.deferred=true;};return interaction;
  };
  try{
    await ledger.init();await ledger.characters.submit(g,'player',input);await ledger.reviewPosts.sync('player','Ryder');
    let c=await ledger.characters.review(g,'player','Ryder');const key=reviewKey(c);
    await reviewInteraction(make(`char-decision:rejected:${key}:1`),ledger,g);
    c=await ledger.characters.review(g,'player','Ryder');assert.equal(c.status,'rejected');assert.equal(c.approved_at,null);
    assert.equal((await ledger.characters.slots(g,'player')).approved,0);
    let starter=discord.all.first().first;assert.match(starter.embeds[0].description,/Changes requested/);assert.doesNotMatch(starter.embeds[0].description,/Status: Approved/);
    let buttons=starter.components[0].toJSON().components;assert.equal(buttons[0].disabled,true);assert.equal(buttons[2].disabled,false);
    await reviewInteraction(make(`char-resubmit:${key}:1`,'someone-else',false),ledger,g);
    assert.equal((await ledger.characters.review(g,'player','Ryder')).status,'rejected');
    await reviewInteraction(make(`char-resubmit:${key}:1`,'player',false),ledger,g);
    c=await ledger.characters.review(g,'player','Ryder');assert.equal(c.status,'pending');assert.equal(c.revision,2);
    assert.equal(discord.creates,1);assert.equal(discord.pings,1);
    starter=discord.all.first().first;buttons=starter.components[0].toJSON().components;
    assert.match(starter.embeds[0].description,/Pending review/);assert.equal(buttons[0].disabled,false);assert.equal(buttons[2].disabled,true);
    await reviewInteraction(make(`char-decision:approved:${key}:2`),ledger,g);
    assert.equal((await ledger.characters.review(g,'player','Ryder')).status,'approved');
    assert.equal((await ledger.characters.slots(g,'player')).approved,1);
    // Staff can explicitly reopen a genuinely approved record for corrections.
    await reviewInteraction(make(`char-decision:rejected:${key}:2`),ledger,g);
    assert.equal((await ledger.characters.review(g,'player','Ryder')).status,'rejected');
    assert.equal((await ledger.characters.slots(g,'player')).approved,0);
  }finally{await db.close();}
});

test('missing review-channel permissions are named before posting',async()=>{
  const { missingReviewPermissions } = await import('../src/review-posts.js');
  const channel={permissionsFor:()=>({has:p=>!['CreatePrivateThreads','ManageThreads'].includes(p)})};
  assert.deepEqual(missingReviewPermissions(channel,{}),['CreatePrivateThreads','ManageThreads']);
  assert.deepEqual(missingReviewPermissions({permissionsFor:()=>null},{}).length,6);
});
test('after a decision the player is re-added, or staff are told which permission keeps them out',async()=>{
  const setup=(lacks=[],fetchError)=>{
    const added=[];
    const channel={id:f,name:'character-submission',permissionsFor:()=>({has:p=>!lacks.includes(p)}),guild:{members:{fetch:async o=>{assert.equal(o.force,true);if(fetchError)throw fetchError;return {id:o.user};}}}};
    const client={channels:{fetch:async id=>id===f?channel:{members:{add:async id=>{added.push(id);}}}}};
    return {added,posts:new ReviewPosts({query:async()=>({rows:[{thread_id:'th'}]})},client,g,f,r)};
  };
  let s=setup();assert.equal(await s.posts.playerAccess('player','Ryder'),'');assert.deepEqual(s.added,['player']);
  s=setup(['ViewChannel']);assert.match(await s.posts.playerAccess('player','Ryder'),/can’t see their review thread.*\*\*View Channel\*\* in <#/);assert.deepEqual(s.added,[]);
  s=setup(['SendMessagesInThreads']);assert.match(await s.posts.playerAccess('player','Ryder'),/can’t fully use.*Send Messages in Threads/);assert.deepEqual(s.added,['player']);
  s=setup([],Object.assign(new Error('Unknown Member'),{code:10007}));assert.equal(await s.posts.playerAccess('player','Ryder'),'');
  s=setup([],new Error('offline'));assert.match(await s.posts.playerAccess('player','Ryder'),/couldn’t confirm/);
});
