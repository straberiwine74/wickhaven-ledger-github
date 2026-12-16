import test from 'node:test';
import assert from 'node:assert/strict';
import { approvalWelcome, sendApprovalWelcome } from '../src/approval-welcome.js';

const pool={query:async()=>({rows:[{thread_id:'th'}]})};
const DIR='1568995973173219528',SPAM='1553519169595646104',LFG='1553529661135528046',QUEST='1568747614164222003';
test('approval welcome lists directory, Avrae, Tupper and adventuring steps from the server settings',()=>{
  const text=JSON.stringify(approvalWelcome('Leaf','g','th',{directoryId:DIR,botSpamId:SPAM,lfgId:LFG,templateUrl:'https://discord.com/channels/1/2/3',serverName:'Wickhaven',adventurerName:'⚔️ Adventurer'}));
  for(const s of ['Leaf is approved','Welcome to Wickhaven. You now have the **⚔️ Adventurer** role and the rest of Wickhaven is open to you.',`<#${DIR}>`,'the template](https://discord.com/channels/1/2/3)','!import',`In <#${SPAM}>:`,'/ledger-tupper register',`Jump into a scene or find a group in <#${LFG}>.`,'https://discord.com/channels/g/th'])assert.ok(text.includes(s),s);
  assert.ok(JSON.stringify(approvalWelcome('Leaf','g',null,{directoryId:DIR,templateUrl:'not a link'})).includes('post guidelines'));
});
test('a server with nothing optional set still gets a clean, numbered welcome with no Thaleryn text',()=>{
  const p=approvalWelcome('Leaf','g',null,{serverName:'Moonfall'});
  const e=p.embeds[0],text=JSON.stringify([e.title,e.description,e.fields]); // footer keeps the bot's own name
  assert.equal(e.description,'Welcome to Moonfall. Here’s what to do next:');
  assert.deepEqual(e.fields.map(f=>f.name),['1️⃣ Bring them into Avrae','2️⃣ Register your Tupper','3️⃣ Go adventure']);
  assert.equal(e.fields[2].value,'Jump into a scene or find a group.');
  for(const s of ['Wickhaven','Thaleryn','#looking-for-group','#solo-expeditions','!depart','<#'])assert.ok(!text.includes(s),s);
  assert.match(approvalWelcome('Leaf','g',null,{}).embeds[0].description,/^Welcome to the server\./);
});
test('sends a DM, and falls back to the review thread when DMs are closed',async()=>{
  const dms=[],thread=[];
  const client=closed=>({guilds:{fetch:async()=>({name:'The Chronicles of Thaleryn',roles:{fetch:async()=>({name:'⚔️ Adventurer'})}})},users:{fetch:async()=>({send:async p=>{if(closed)throw Object.assign(new Error('Cannot send'),{code:50007});dms.push(p);}})},channels:{fetch:async()=>({send:async p=>{thread.push(p);return {id:'m'};}})}});
  assert.equal(await sendApprovalWelcome({client:client(false),pool,guildId:'g',playerId:'p',nameKey:'leaf',name:'Leaf'}),'dm');
  assert.equal(dms.length,1);assert.equal(thread.length,0);
  assert.equal(dms[0].embeds[0].description,'Welcome to The Chronicles of Thaleryn. Here’s what to do next:','no display name or role set: Discord server name, no role line');
  await sendApprovalWelcome({client:client(false),pool,guildId:'g',playerId:'p',nameKey:'leaf',name:'Leaf',settings:{display_name:'Wickhaven',adventurer_role:'1553524532873134210',quest_channel:QUEST,lfg_channel:LFG}});
  assert.match(dms[1].embeds[0].description,/^Welcome to Wickhaven\. You now have the \*\*⚔️ Adventurer\*\* role/);
  assert.ok(JSON.stringify(dms[1]).includes(`<#${LFG}>`));
  for(const s of ['!depart',`<#${QUEST}>`])assert.ok(!JSON.stringify(dms[1]).includes(s),'no quest line yet: '+s);
  dms.length=0;
  assert.equal(await sendApprovalWelcome({client:client(true),pool,guildId:'g',playerId:'p',nameKey:'leaf',name:'Leaf'}),'thread');
  assert.match(thread[0].content,/<@p>, your DMs are closed/);assert.deepEqual(thread[0].allowedMentions,{parse:[],users:['p']});
});
