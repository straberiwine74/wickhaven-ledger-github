import { UserError, staffAllowed } from './admin.js';
import { notifyChanges } from './character-notifications.js';
import { promoteApplicant } from './roles.js';
import { sendApprovalWelcome } from './approval-welcome.js';
import { card, message, clean, testNote } from './ui.js';
import { serverSettings } from './guild-settings.js';
const statusName={pending:'Pending review',approved:'Approved',rejected:'Changes requested',retired:'Retired'};
const statusTone={pending:'pending',approved:'success',rejected:'warning',retired:'neutral'};
const str=(name,description,max_length=80)=>({type:3,name,description,required:true,max_length});
const target={type:6,name:'player',description:'Submitting player',required:true};
export const characterCommands=[
  {name:'ledger-character',description:'Submit a character or view your slots',options:[
    {type:1,name:'submit',description:'Submit links for staff review; this does not import a sheet',options:[
      str('name','Character name'),str('sheet','D&D Beyond character URL',300),
      str('stats','Discord message link containing the three stat sets',300),
      {type:4,name:'set',description:'Chosen stat set; also react to the roll post',required:true,min_value:1,max_value:3}
    ]},
    {type:1,name:'list',description:'View your submitted characters'},
    {type:1,name:'publish',description:'Publish or repair your saved review post',options:[str('name','Submitted character name')]},
    {type:1,name:'resubmit',description:'Return a corrected character to pending review',options:[str('name','Submitted character name')]},
    {type:1,name:'slots',description:'View your character slots and unlock progress'},
    {type:1,name:'respec',description:'Ask staff to change parts of an approved character',options:[
      str('name','Approved character name'),
      {type:3,name:'changes',description:'What you want to change and why',required:true,min_length:10,max_length:1000}
    ]},
    {type:1,name:'retire',description:'Retire one of your approved characters and free its slot',options:[
      str('name','Approved character name'),
      {type:3,name:'fate',description:'Retired (after two weeks of play) or Deceased (died in play)',required:true,choices:[{name:'Retired',value:'retired'},{name:'Deceased',value:'deceased'}]},
      {type:5,name:'confirm',description:'Confirm: this can\u2019t be undone without staff help',required:true},
      {type:3,name:'note',description:'Optional: how they leave the story (shared with staff)',required:false,max_length:300}
    ]}
  ]},
  {name:'ledger-review',description:'Staff: inspect a character submission',default_member_permissions:'0',options:[target,str('name','Submitted character name')]},
  {name:'ledger-approve',description:'Staff: approve a reviewed submission',default_member_permissions:'0',options:[target,str('name','Submitted character name'),
    {type:5,name:'verified',description:'Confirm you manually checked the sheet, rolls and creation rules',required:true},str('note','Review note; do not include sensitive RP text',300)]},
  {name:'ledger-slots',description:'Staff: grant or remove bonus character slots',default_member_permissions:'0',options:[
    {type:6,name:'player',description:'Player whose slots change',required:true},
    {type:4,name:'change',description:'Slots to add or remove, -2 through +2',required:true,min_value:-2,max_value:2},
    str('reason','Why; shown in #ap-log',300)]},
  {name:'ledger-reject',description:'Staff: return a pending submission for corrections',default_member_permissions:'0',options:[target,str('name','Submitted character name'),str('reason','What needs correcting; do not include sensitive RP text',300)]}
];
export function retireNotice(r,playerId){
  const label=r.fate==='deceased'?'Deceased':'Retired';
  const fields=[{name:'Player',value:`<@${playerId}>`,inline:true},{name:'Fate',value:label,inline:true},{name:'Played',value:`${r.days} day${r.days===1?'':'s'} since approval`,inline:true},{name:'Character sheet',value:r.sheet}];
  if(r.reason)fields.push({name:'Player\u2019s note',value:clean(r.reason)});
  fields.push({name:'Staff to-do',value:`In the character directory, change ${clean(r.name)}\u2019s tag from **Active** to **${label}**.`});
  return message(card({title:`${r.fate==='deceased'?'🪦':'🌅'} Character ${label.toLowerCase()}: ${clean(r.name)}`,description:'The Ledger freed this character\u2019s slot.',tone:'neutral',fields}));
}
function formatSlots(s){
  const first=s.firstApproval?new Date(s.firstApproval).toISOString().slice(0,10):'Not yet approved';
  const fields=[
    {name:'Slots in use',value:`**${s.approved}** / ${s.unlocked}`,inline:true},
    {name:'First approval',value:first,inline:true},
    {name:'Elapsed days',value:`${s.elapsedDays}`,inline:true},
    {name:'AP',value:`${s.totalAP}`,inline:true},
    {name:'Active days',value:`${s.activeDays}`,inline:true}];
  if(s.bonus)fields.push({name:'🎁 Staff-granted slots',value:`+${s.bonus} on top of the ${s.earned} earned through play`,inline:true});
  if(s.next) fields.push({name:'🔓 Next slot needs all three',value:`${s.next.days} elapsed days • ${s.next.ap} total AP • ${s.next.active} active days\n**Still to go:** ${Math.max(0,s.next.days-s.elapsedDays)} days, ${Math.max(0,s.next.ap-s.totalAP)} AP, ${Math.max(0,s.next.active-s.activeDays)} active days`});
  else fields.push({name:'🔓 All four earned slots unlocked',value:'Nothing left to unlock.'});
  return message(card({title:'🧙 Your character slots',description:'Earned slots stay unlocked.'+(testNote('\n*TEST records only.*')),tone:'info',fields}));
}
export async function handleCharacterCommand(interaction,ledger,guildId){
  const playerId=interaction.user.id;
  const store=ledger.characters;
  if(interaction.commandName==='ledger-character'){
    const sub=interaction.options.getSubcommand();
    if(sub==='submit'){
      const c=await store.submit(guildId,playerId,{
        name:interaction.options.getString('name',true),sheet:interaction.options.getString('sheet',true),
        stats:interaction.options.getString('stats',true),
        set:interaction.options.getInteger('set',true),resources:'equipment'
      });
      let publication;
      try{publication=ledger.reviewPosts?await ledger.reviewPosts.sync(playerId,c.name):'Public review posting isn\u2019t set up yet. Ask an administrator.';}
      catch(error){publication=`Saved, but the review post couldn\u2019t be confirmed. It\u2019s queued for retry. ${error instanceof UserError?error.message:'Check bot permissions in the review channel.'}`;}
      return message(card({title:`📥 Submitted: ${clean(c.name)}`,description:'Your character is waiting for staff review. This isn\u2019t an approval or an Avrae import yet.',tone:'pending',fields:[{name:'Status',value:'Pending review',inline:true},{name:'Your review thread',value:`${publication}\nOnly you and staff can see it. Updates and questions happen there.`}]}));
    }
    if(sub==='publish'){
      if(!ledger.reviewPosts)throw new UserError('Public review posting is not configured.');
      return message(card({title:'📌 Review post ready',description:await ledger.reviewPosts.sync(playerId,interaction.options.getString('name',true)),tone:'info'}));
    }
    if(sub==='resubmit'){
      const c=await store.resubmit(guildId,playerId,interaction.options.getString('name',true));
      let notice='The review post update is queued.';
      if(ledger.reviewPosts)try{notice=await ledger.reviewPosts.sync(playerId,c.name);}catch{}
      return message(card({title:`🔁 Resubmitted: ${clean(c.name)}`,description:'Your character is back in the review queue, and staff have been alerted.',tone:'pending',fields:[{name:'Status',value:'Pending review',inline:true},{name:'Review post',value:notice},{name:'Good to know',value:'This reuses your saved links and stat set. Use `/ledger-character submit` again if those changed.'}]}));
    }
    if(sub==='slots')return formatSlots(await store.slots(guildId,playerId));
    if(sub==='respec'){
      if(!ledger.respecs)throw new UserError('Respecs aren\u2019t set up yet. Ask an administrator.');
      const r=await ledger.respecs.store.request(guildId,playerId,interaction.options.getString('name',true),interaction.options.getString('changes',true),interaction.id);
      let link;
      try{link=await ledger.respecs.publish(r,r.updated?'pending':null);}catch(e){link=`Saved, but the review thread couldn\u2019t be created. ${e instanceof UserError?e.message:'Let a Moderator know.'}`;}
      return message(card({title:`🔁 Respec ${r.updated?'updated':'requested'}: ${clean(r.name)}`,description:'Staff will review it in your private thread. Only you and staff can see it.',tone:'pending',fields:[{name:'Your respec thread',value:link},{name:'Good to know',value:'Keep playing your character as-is until the respec is approved.'}]}));
    }
    if(sub==='retire'){
      if(!interaction.options.getBoolean('confirm',true))throw new UserError('Set confirm to True to retire this character. Nothing was changed.');
      const r=await store.retire(guildId,playerId,interaction.options.getString('name',true),{fate:interaction.options.getString('fate',true),reason:interaction.options.getString('note')??''});
      const label=r.fate==='deceased'?'Deceased':'Retired';
      let staff='Staff notices aren\u2019t set up. Let a Moderator know.';
      if(ledger.staffNotice)try{await ledger.staffNotice(retireNotice(r,playerId));staff='Staff have been notified and will update your character in the directory.';}catch{staff='Saved, but the staff notice couldn\u2019t be posted. Let a Moderator know.';}
      return message(card({title:`${r.fate==='deceased'?'🪦':'🌅'} ${label}: ${clean(r.name)}`,description:'Their record is kept, and their character slot is free again.',tone:'neutral',fields:[{name:'Staff',value:staff},{name:'Good to know',value:'Ask staff if you ever want to bring them back.'}]}));
    }
    const rows=await store.list(guildId,playerId);
    return message(card({title:'🧙 Your characters',description:rows.length?(testNote('*TEST submissions*')||`${rows.length} submitted`):'No submissions yet. Use `/ledger-character submit` to send one in.',tone:'info',
      fields:rows.slice(0,25).map(r=>({name:clean(r.name),value:`**${statusName[r.status]}**${r.status==='rejected'&&r.review_note?'\nChanges requested: '+clean(r.review_note):''}`,inline:r.status!=='rejected'}))}));
  }
  const member=await interaction.guild.members.fetch(playerId);
  const settings=await serverSettings(ledger,guildId);
  if(!staffAllowed(member,settings.staff_roles??[]))throw new UserError('Only administrators or configured moderator roles can review characters.');
  const player=interaction.options.getUser('player',true);
  if(player.bot)throw new UserError('Choose a player, not a bot.');
  if(interaction.commandName==='ledger-slots'){
    const change=interaction.options.getInteger('change',true),reason=interaction.options.getString('reason',true);
    const r=await store.grantSlots({guildId,playerId:player.id,moderatorId:playerId,requestId:interaction.id,change,reason});
    const verb=change>0?`Granted +${change}`:`Removed ${-change}`;
    const fields=[{name:'Slots in use',value:`**${r.approved}** / ${r.unlocked}`,inline:true},{name:'Earned',value:`${r.earned}`,inline:true},{name:'Staff-granted',value:`${r.bonus}`,inline:true},{name:'Reason',value:clean(reason)}];
    let log='';
    if(!r.duplicate&&ledger.staffNotice)try{await ledger.staffNotice(message(card({title:`🎁 Character slots: ${verb}`,description:`<@${player.id}> • by <@${playerId}>`,tone:'info',fields})));log='Logged in the staff channel.';}catch{log='Saved, but the staff log couldn\u2019t be posted.';}
    return message(card({title:r.duplicate?'Slot change already recorded':`🎁 ${verb} slot${Math.abs(change)===1?'':'s'}`,description:`<@${player.id}>${log?'\n'+log:''}`,tone:r.duplicate?'neutral':'success',fields}));
  }
  const name=interaction.options.getString('name',true);
  if(interaction.commandName==='ledger-review'){
    const c=await store.review(guildId,player.id,name);
    const s=await store.slots(guildId,player.id);
    const dm=await ledger.notifications?.latest(player.id,name);
    return message(card({title:`🔍 Review: ${clean(c.name)}`,description:`<@${player.id}> • **${statusName[c.status]}**`,tone:statusTone[c.status],fields:[
      {name:'Character sheet',value:c.sheet_url},{name:`Stat rolls (chosen set ${c.stat_set})`,value:c.stats_url},
      {name:'Starting resources',value:c.resources==='gold'?'Gold (older submission)':'Starting equipment',inline:true},{name:'Slots used',value:`${s.approved} / ${s.unlocked}`,inline:true},{name:'Player DM',value:c.status==='rejected'?(dm?.status??'not queued'):'not applicable',inline:true},
      {name:'✅ Check before approving',value:'• Level 3, 2024 rules; legacy only where no 2024 option exists; official WotC content only\n• Sheet belongs to this player; the chosen stat set matches the reaction and the sheet\n• Starting equipment, not starting gold\n• One Uncommon magic item\n• Submission and links belong to this player'},
      {name:'Heads up',value:'The bot only checks link formats. It hasn\u2019t opened or verified the linked content.'}]}));
  }
  const approved=interaction.commandName==='ledger-approve';
  if(approved&&!interaction.options.getBoolean('verified',true))throw new UserError('Complete the manual review, then set verified to true.');
  const result=await store.decide({guildId,playerId:player.id,name,moderatorId:playerId,requestId:interaction.id,decision:approved?'approved':'rejected',note:interaction.options.getString(approved?'note':'reason',true)});
  let post='';
  if(ledger.reviewPosts)try{post=await ledger.reviewPosts.sync(player.id,name);}catch{post='Decision saved; the review post update is queued for retry.';}
  const promoted=approved&&!result.duplicate?await promoteApplicant({client:interaction.client,pool:store.pool,guildId,playerId:player.id,nameKey:name.trim().toLowerCase(),roles:{applicant:settings.applicant_role,adventurer:settings.adventurer_role}}):null;
  const welcomed=promoted&&promoted!=='left'?await sendApprovalWelcome({client:interaction.client,pool:store.pool,guildId,playerId:player.id,nameKey:name.trim().toLowerCase(),name:result.name??name,settings}):null;
  const roles=(welcomed==='dm'?'Next steps sent by DM. ':welcomed==='thread'?'DMs closed; next steps posted in the thread. ':'')+(promoted==='promoted'?'Approval roles updated.':promoted==='skipped'?'No approval roles are set up, so no roles were changed.':promoted==='left'?'The player has left the server; no roles were changed.':promoted==='failed'?'The role change failed. A note is in the review post; swap the roles by hand.':'No Discord roles were changed.');
  const dm=approved?'':await notifyChanges(ledger,interaction.id);
  return message(card({title:result.duplicate?'Review already recorded':approved?`✅ Approved: ${clean(name)}`:`✏️ Changes requested: ${clean(name)}`,description:`<@${player.id}>\n${approved?'A character slot is now in use. The first approval starts the 30/60-day clock; later approvals don\u2019t reset it.':'The player can fix the character and resubmit under the same name. No slot was used.'}`,tone:result.duplicate?'neutral':approved?'success':'warning',
    fields:[{name:'Review post',value:post},{name:'Player DM',value:dm},{name:'Recorded',value:`Your decision and note are saved. ${roles}`}]}));
}
