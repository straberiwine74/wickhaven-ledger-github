import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { TestLedger } from '../src/store.js';
import { QuestStore } from '../src/quest.js';
import { registerQuest } from '../src/quests/index.js';
import { BAG_COLLECTION } from '../src/quest-resources.js';
import { SKILLS, ABILITIES, apMilestones, validateQuest } from '../src/quest-schema.js';
import { liveConfig, earnsWritingAP, gatheringCommand, gatheringKind, avraeError } from '../src/live.js';
import { card } from '../src/ui.js';

const G='1566203164464513104';
const msg=(channelId,parentId,grand)=>({guildId:G,channelId,channel:{parentId,parent:grand?{parentId:grand}:null}});
test('live AP counts every in-character channel and forum thread, never OOC, setup or staff spaces',()=>{
  // Excluded spaces come from the server's No-AP channels setting; these sample IDs stand in for
  // a START HERE category, a staff category, an OOC channel and a help forum.
  const cfg=liveConfig({ap_excluded:['1566204441198203080','1566206327448010752','1566205089633534093','1566463751274758184']},'live');assert.equal(cfg.live,true);
  assert.equal(earnsWritingAP(msg('1566205495742570686','1566205219333869679'),cfg,G),true); // lantern-and-line
  assert.equal(earnsWritingAP(msg('9999999999999999999','1566205535521480784','1566205219333869679'),cfg,G),true); // around-wickhaven thread
  assert.equal(earnsWritingAP(msg('8888888888888888888','1566217673057108048','1566217443041353890'),cfg,G),true); // behind-closed-doors thread
  assert.equal(earnsWritingAP(msg('1566205089633534093','1566205061304942714'),cfg,G),false); // general
  assert.equal(earnsWritingAP(msg('1566206538563981483','1566204441198203080'),cfg,G),false); // bot-testing (START HERE)
  assert.equal(earnsWritingAP(msg('7777777777777777777','1566463751274758184','1566205061304942714'),cfg,G),false); // help forum thread
  assert.equal(earnsWritingAP(msg('1566206402245042188','1566206327448010752'),cfg,G),false); // staff
  assert.equal(earnsWritingAP({...msg('1566205495742570686'),guildId:'other'},cfg,G),false);
  assert.deepEqual([...liveConfig({ap_excluded:['1566205495742570686']}).excluded],['1566205495742570686']);
  assert.equal(liveConfig({},'off').live,false);
  assert.equal(liveConfig({}).excluded.size,0);
});
test('log, hunting and mining channels come from the server settings, not .env',()=>{
  const H='1553546407418531841',M='1554463276786647080',L='1568748181104107580';
  const fromEnvOnly=liveConfig({AP_LOG_CHANNEL_ID:L,HUNTING_CHANNEL_ID:H,MINING_CHANNEL_ID:M,AP_EXCLUDED_IDS:L});
  assert.deepEqual([fromEnvOnly.log,fromEnvOnly.hunting.size,fromEnvOnly.mining.size,fromEnvOnly.excluded.size],[null,0,0,0],'old .env values are ignored');
  const cfg=liveConfig({log_channel:L,hunting_channel:[H],mining_channel:[M]},'live');
  assert.deepEqual([cfg.log,[...cfg.hunting],[...cfg.mining]],[L,[H],[M]]);
  assert.equal(gatheringKind({channelId:H},cfg),'hunting');assert.equal(gatheringKind({channelId:M},cfg),'mining');assert.equal(gatheringKind({channelId:L},cfg),null);
  assert.equal(liveConfig({log_channel:'not-an-id'}).log,null);
});
test('hunting and mining take several channels, whole categories, and old single values',()=>{
  const H1='1553546407418531841',H2='1553546407418531842',CAT='1553546407418531850',M='1554463276786647080',OTHER='1554463276786647099';
  const cfg=liveConfig({hunting_channel:[H1,H2,CAT],mining_channel:[M]},'live');
  assert.equal(gatheringKind({channelId:H1},cfg),'hunting');assert.equal(gatheringKind({channelId:H2},cfg),'hunting');
  // A channel in a listed category, and a thread in a listed channel.
  assert.equal(gatheringKind({channelId:OTHER,channel:{parentId:CAT}},cfg),'hunting');
  assert.equal(gatheringKind({channelId:'1554463276786647098',channel:{parentId:M}},cfg),'mining');
  assert.equal(gatheringKind({channelId:OTHER,channel:{parentId:'1554463276786647097'}},cfg),null);
  // A value saved before the change (one channel ID, not a list) still works.
  assert.equal(gatheringKind({channelId:H1},liveConfig({hunting_channel:H1},'live')),'hunting');
  assert.equal(liveConfig({hunting_channel:['not-an-id']}).hunting.size,0);
});
test('gathering commands and Avrae errors are recognised',()=>{
  assert.ok(gatheringCommand('!mine','mining'));assert.ok(gatheringCommand(' !MINE  ','mining'));assert.ok(!gatheringCommand('!mines','mining'));
  assert.ok(gatheringCommand('!hunt  end','hunting'));assert.ok(!gatheringCommand('!hunt Forest Easy','hunting'));assert.ok(!gatheringCommand('!mine','hunting'));
  assert.ok(avraeError({content:'Error evaluating expression: nope'}));assert.ok(!avraeError({content:'',embeds:[{}]}));
});
test('cards never carry a TEST label (AP test mode is retired)',()=>{
  const prior=process.env.LEDGER_LIVE;
  try {for(const v of ['true','false',undefined]){if(v===undefined)delete process.env.LEDGER_LIVE;else process.env.LEDGER_LIVE=v;assert.equal(card({title:'x'}).footer.text,'The Wickhaven Ledger');}}
  finally {if(prior===undefined) delete process.env.LEDGER_LIVE; else process.env.LEDGER_LIVE=prior;}
});
async function db() {
  const d=new PGlite();const pool={query:d.query.bind(d),connect:async()=>({query:d.query.bind(d),release(){}})};
  const ledger=new TestLedger(pool,{requireApproval:true});await ledger.init();
  const approve=(player,name='Hero',sheet='1')=>d.query(`INSERT INTO ledger_test_characters(guild_id,player_id,name_key,name,sheet_id,sheet_url,stats_url,sample_url,stat_set,resources,status) VALUES('g',$1,$2,$3,$4,'url','url','',1,'equipment','approved')`,[player,name.toLowerCase(),name,sheet]);
  return {d,pool,ledger,approve};
}
test('live writing AP and bracket registration need an approved character; existing TEST AP is kept',async()=>{
  const {d,pool,ledger,approve}=await db();
  try {
    await new TestLedger(pool).record({guildId:'g',playerId:'p',originalId:'old1',proxyId:'oldx',words:1200,time:'2026-11-01T18:00:00Z'});
    await assert.rejects(ledger.register('g','p','Hero','H:'),/after your first character is approved/);
    const r=await ledger.record({guildId:'g',playerId:'p',originalId:'o1',proxyId:'x1',words:600,time:'2026-11-02T18:00:00Z'});
    assert.equal(r.ineligible,true);assert.equal(r.awarded,0);
    await approve('p');await ledger.register('g','p','Hero','H:');
    assert.equal((await ledger.record({guildId:'g',playerId:'p',originalId:'o2',proxyId:'x2',words:600,time:'2026-11-02T18:00:00Z'})).awarded,2);
    assert.equal((await ledger.status('g','p',Date.parse('2026-11-02T19:00:00Z'))).total,6);
  } finally {await d.close();}
});
test('gathering and quest AP are once-only and share the 4 AP daily cap with writing',async()=>{
  const {d,ledger,approve}=await db();
  try {
    await approve('p');const t=Date.parse('2026-11-02T18:00:00Z');
    const a=await ledger.awardGameplay({guildId:'g',playerId:'p',source:'gathering',ref:'gathering:p:2026-11-02',time:t});assert.equal(a.awarded,1);
    assert.equal((await ledger.awardGameplay({guildId:'g',playerId:'p',source:'gathering',ref:'gathering:p:2026-11-02',time:t})).duplicate,true);
    await ledger.record({guildId:'g',playerId:'p',originalId:'o',proxyId:'x',words:900,time:'2026-11-02T18:00:00Z'});
    const capped=await ledger.awardGameplay({guildId:'g',playerId:'p',source:'quest',ref:'quest:c:m',time:t});assert.equal(capped.awarded,0);assert.equal(capped.held,true);
    const gatherCapped=await ledger.awardGameplay({guildId:'g',playerId:'p',source:'gathering',ref:'gathering:p:x',time:t});assert.equal(gatherCapped.held,false);
    assert.equal((await ledger.awardGameplay({guildId:'g',playerId:'p',source:'quest',ref:'quest:c:m',time:t+86400000})).duplicate,true);
    let st=await ledger.status('g','p',t);assert.equal(st.today,4);assert.equal(st.held,1);
    assert.equal(await ledger.settle('g',null,t),0); // same day: still no room
    const tomorrow=t+86400000;
    // Writing the next day pays the held AP first, then credits words.
    const w=await ledger.record({guildId:'g',playerId:'p',originalId:'o2',proxyId:'x2',words:300,time:new Date(tomorrow).toISOString()});assert.equal(w.awarded,1);assert.equal(w.dailyAP,2);
    st=await ledger.status('g','p',tomorrow);assert.equal(st.today,2);assert.equal(st.held,0);assert.equal(st.total,6);
    assert.equal((await d.query("SELECT paid_day FROM ledger_ap_awards WHERE ref='quest:c:m'")).rows[0].paid_day,'2026-11-03');
  } finally {await d.close();}
});
test('live quests award 1 AP per first-time milestone; test quests award none',async()=>{
  const scenes={yard:{title:'Yard',text:'A yard.',choices:[
    {id:'dig',label:'Dig',outcome:{text:'You find a key.',milestone:'found-key',ap:1}},
    {id:'leave',label:'Leave',outcome:{text:'Done.',goto:'@complete'}}]}};
  const liveQ=registerQuest({id:'live-trial',name:'Live Trial',status:'live',start:'yard',completion:{milestone:'live-done',ap:1,first:' First.',repeat:' Again.'},scenes});
  registerQuest({id:'test-trial',name:'Test Trial',status:'test',start:'yard',completion:{milestone:'test-done',ap:1,first:' First.',repeat:' Again.'},scenes});
  assert.deepEqual([...apMilestones(liveQ)].sort(),['found-key','live-done']);
  assert.throws(()=>validateQuest({...liveQ,id:'bad-ap',completion:{...liveQ.completion,ap:2}}),/completion.ap/);
  const {d,pool,approve}=await db();
  try {
    await approve('222222222222222222','Full Sheet','789');
    const store=new QuestStore(pool);await store.init();
    const sheet=quest=>({v:3,quest,guild:'111111111111111111',player:'222222222222222222',channel:'333333333333333333',invocation:'444444444444444444',character:'beyond-789',name:'Full Sheet',hp:10,maxHp:20,tempHp:0,passive:12,passiveSource:'computed',level:3,
      sk:Object.fromEntries(Object.keys(SKILLS).map(k=>[k,1])),sv:Object.fromEntries(Object.keys(ABILITIES).map(k=>[k,2])),ck:Object.fromEntries(Object.keys(ABILITIES).map(k=>[k,0])),ab:Object.fromEntries(Object.keys(ABILITIES).map(k=>[k,12])),adv:{},
      loadout:{source:'bags-rewritten',collection:BAG_COLLECTION,bags:[['Pack',{}]],coinsSource:'none'},coins:{pp:0,gp:0,ep:0,sp:0,cp:0},signature:'x'});
    const gid='111111111111111111';await d.query("UPDATE ledger_test_characters SET guild_id=$1",[gid]);
    const play=async quest=>{let r=await store.open(sheet(quest));r=await store.act(r.id,gid,'222222222222222222',0,'confirm');r=await store.act(r.id,gid,'222222222222222222',1,'dig');return store.act(r.id,gid,'222222222222222222',2,'leave');};
    const first=await play('live-trial');assert.match(first.state.text,/\+2 AP/);assert.equal(first.state.apAwarded,2);
    const again=await play('live-trial');assert.equal(again.state.apAwarded,0);assert.match(again.state.text,/Again/);
    const testRun=await play('test-trial');assert.equal(testRun.state.apAwarded,0);assert.doesNotMatch(testRun.state.text,/AP\*\*/);
    assert.deepEqual((await d.query("SELECT ref,awarded FROM ledger_ap_awards ORDER BY ref")).rows,[{ref:'quest:beyond-789:found-key',awarded:1},{ref:'quest:beyond-789:live-done',awarded:1}]);
  } finally {await d.close();}
});
test('held quest AP is paid by the hourly sweep on a later day, never twice',async()=>{
  const {d,ledger,approve}=await db();
  try {
    await approve('p');const t=Date.parse('2026-11-02T18:00:00Z');
    await ledger.record({guildId:'g',playerId:'p',originalId:'o',proxyId:'x',words:1200,time:'2026-11-02T18:00:00Z'});
    for(const m of ['a','b']) assert.equal((await ledger.awardGameplay({guildId:'g',playerId:'p',source:'quest',ref:'quest:c:'+m,time:t})).held,true);
    const next=t+86400000;assert.equal(await ledger.settle('g',null,next),2);assert.equal(await ledger.settle('g',null,next),0);
    const st=await ledger.status('g','p',next);assert.equal(st.today,2);assert.equal(st.held,0);assert.equal(st.active_days,2);
  } finally {await d.close();}
});
