import { questsCommand, questCatalogue } from './quest-catalogue.js';
import { UserError, staffAllowed } from './admin.js';
import { serverDay } from './activity.js';
import { characterCommands, handleCharacterCommand } from './character-commands.js';
import { card, message, clean } from './ui.js';
import { journalCommand, handleJournal } from './journal.js';
import { staffRoles, serverSettings } from './guild-settings.js';
import { rpxpCommands, RPXP_COMMANDS, handleRpxp } from './rpxp.js';
import { optinCommand, handleOptin } from './reaction-roles.js';
import { sceneCommand, handleScene } from './scenes.js';
import { alertsCommand, handleAlerts } from './alerts.js';
import { ticketAdminCommand, handleTicketAdmin } from './tickets.js';

const stringOption = (name, description, required = true, max_length = 80) => ({ type: 3, name, description, required, max_length });
export const commands = [
  ...characterCommands,
  journalCommand,
  questsCommand,
  ...rpxpCommands,
  optinCommand,
  sceneCommand,
  alertsCommand,
  ticketAdminCommand,
  { name: 'ledger-ap', description: 'View your AP balance and progress' },
  { name: 'ledger-tupper', description: 'Register your own Tupper brackets with the Ledger', options: [
    { type: 1, name: 'register', description: 'Add or update your own bracket registration', options: [
      stringOption('name','Character label'), stringOption('prefix','Opening bracket, e.g. R:',false,32), stringOption('suffix','Closing bracket, if any',false,32)] },
    { type: 1, name: 'list', description: 'List your registrations' },
    { type: 1, name: 'remove', description: 'Remove one of your registrations', options: [stringOption('name','Registered character label')] }
  ] },
  { name: 'ledger-adjust', description: 'Staff: adjust a player\u2019s AP with a recorded reason', default_member_permissions: '0', options: [
    { type: 6, name: 'player', description: 'Player to adjust', required: true },
    stringOption('reason','Reason for the correction; no sensitive scene text',true,300),
    { type: 4, name: 'change', description: 'AP to add or remove, -4 through +4 (use this OR words)', required: false, min_value: -4, max_value: 4 },
    { type: 4, name: 'words', description: 'Words to credit toward AP, e.g. a held post (use this OR change; counts today)', required: false, min_value: 1, max_value: 3000 },
    stringOption('day','AP changes only: YYYY-MM-DD; defaults to today (UTC)',false,10)
  ] },
  { name: 'ledger-audit', description: 'Staff: review recent AP adjustments', default_member_permissions: '0', options: [
    { type: 6, name: 'player', description: 'Player to review', required: true }
  ] }
];

export async function handleCommand(interaction, ledger, guildId) {
  if(characterCommands.some(c=>c.name===interaction.commandName))return handleCharacterCommand(interaction,ledger,guildId);
  if(interaction.commandName==='ledger-optin')return handleOptin(interaction,ledger.optin,guildId);
  if(interaction.commandName==='scene')return handleScene(interaction,ledger,guildId,{settings:await serverSettings(ledger,guildId)});
  if(interaction.commandName==='alerts')return handleAlerts(interaction,ledger.alerts,guildId,await serverSettings(ledger,guildId));
  if(interaction.commandName==='ledger-tickets')return handleTicketAdmin(interaction,ledger.tickets,guildId);
  if(RPXP_COMMANDS.has(interaction.commandName))return handleRpxp(interaction,ledger,guildId);
  if(interaction.commandName==='ledger-journal')return handleJournal(interaction,ledger,guildId);
  if(interaction.commandName==='ledger-quests'){const s=await serverSettings(ledger,guildId);return questCatalogue(interaction,undefined,{QUEST_CHANNEL_ID:s.quest_channel,QUEST_TEST_CHANNEL_ID:s.quest_test_channel});}
  const playerId = interaction.user.id;
  if (interaction.commandName === 'ledger-tupper') {
    const sub = interaction.options.getSubcommand();
    if (sub === 'register') {
      const input = await ledger.register(guildId,playerId,interaction.options.getString('name',true),interaction.options.getString('prefix') ?? '',interaction.options.getString('suffix') ?? '');
      return message(card({title:'🏷️ Brackets registered',description:`**${clean(input.name)}** is now linked to your account. The Ledger uses this to match your future Tupper messages.`,tone:'success',fields:[
        {name:'Prefix',value:'`'+JSON.stringify(input.prefix)+'`',inline:true},{name:'Suffix',value:'`'+JSON.stringify(input.suffix)+'`',inline:true},
        {name:'Good to know',value:'This doesn\u2019t create or approve a character, check your Tupper\u2019s display name, or grant a character slot. Your Tupperbox settings are unchanged.'}]}));
    }
    if (sub === 'remove') return await ledger.unregister(guildId,playerId,interaction.options.getString('name',true))
      ? message(card({title:'🏷️ Registration removed',description:'Those brackets are no longer linked to your account. Saved AP is unchanged.',tone:'neutral'}))
      : message(card({title:'Registration not found',description:'No registration with that name exists on your account. Use `/ledger-tupper list` to see your saved names.',tone:'neutral'}));
    const rows = await ledger.registrations(guildId,playerId);
    return message(card({title:'🏷️ Your registered brackets',description:rows.length?`${rows.length} registration${rows.length===1?'':'s'} on your account.`:'No brackets registered yet. Use `/ledger-tupper register` to add one.',tone:'info',
      fields:rows.slice(0,25).map(r=>({name:clean(r.name),value:'`'+`${JSON.stringify(r.prefix)}text${JSON.stringify(r.suffix)}`+'`',inline:true}))}));
  }
  if (interaction.commandName === 'ledger-adjust' || interaction.commandName === 'ledger-audit') {
    const member = await interaction.guild.members.fetch(playerId);
    if (!staffAllowed(member, await staffRoles(ledger, guildId))) throw new UserError('Only administrators or configured moderator roles can use this command.');
    const target = interaction.options.getUser('player',true);
    if (target.bot) throw new UserError('Choose a player, not a bot.');
    if (interaction.commandName === 'ledger-adjust') {
      const change = interaction.options.getInteger('change'), words = interaction.options.getInteger('words');
      if ((change === null) === (words === null)) throw new UserError('Use either `change` (whole AP) or `words` (word credit), not both or neither.');
      if (words !== null) {
        if (interaction.options.getString('day')) throw new UserError('Word credit always counts toward today. Leave `day` empty, or use `change` for an earlier day.');
        const r = await ledger.adjustWords({ guildId, playerId: target.id, moderatorId: playerId, requestId: interaction.id, words, reason: interaction.options.getString('reason',true) });
        return message(card({title:`✍️ Word credit ${r.duplicate ? 'already recorded' : 'saved'}`,description:`<@${target.id}> • **+${words}** words, counted like regular writing. The reason and your moderator ID are recorded.`,tone:r.duplicate?'neutral':'success',fields:[
          {name:'AP earned',value:`+${r.awarded}`,inline:true},{name:'Today',value:`${r.before_ap} → **${r.after_ap}** / 4 AP`,inline:true},{name:'Toward next AP',value:`${r.remainder} / 300 words`,inline:true},
          ...(r.capped?[{name:'Daily cap',value:'They were already at 4 AP today, so these words didn\u2019t count. Credit them tomorrow, or use `change` for an earlier day.'}]:[])]}));
      }
      const day = interaction.options.getString('day') ?? serverDay(new Date());
      const result = await ledger.adjust({ guildId, playerId: target.id, moderatorId: playerId, requestId: interaction.id, delta: change, day, reason: interaction.options.getString('reason',true) });
      return message(card({title:`⚖️ AP adjustment ${result.duplicate ? 'already recorded' : 'saved'}`,description:`<@${target.id}>\nTotal AP and active days reflect this correction. The reason and your moderator ID are recorded.`,tone:result.duplicate?'neutral':'success',fields:[
        {name:'Day',value:day,inline:true},{name:'Daily AP',value:`${result.before_ap} → **${result.after_ap}**`,inline:true},
        {name:'Note',value:'This adjusts AP only. Unfinished words are unchanged, and the source writing may still earn credit later.'}]}));
    }
    const rows = await ledger.audit(guildId,target.id);
    return message(card({title:'⚖️ AP adjustment history',description:rows.length?`<@${target.id}> • most recent first`:`No AP adjustments recorded for <@${target.id}>.`,tone:'info',
      fields:rows.slice(0,20).map(r=>({name:`${r.day} • ${r.words ? `+${r.words} words (${r.delta > 0 ? '+' : ''}${r.delta} AP)` : `${r.delta > 0 ? '+' : ''}${r.delta} AP`} (${r.before_ap} → ${r.after_ap})`,value:`${clean(r.reason)}\nModerator: <@${r.moderator_id}>`}))}));
  }
  if (ledger.settle) await ledger.settle(guildId,playerId);
  const s = await ledger.status(guildId,playerId);
  return message(card({title:'📒 Your AP',description:'Your progress toward new character slots.',tone:'info',fields:[
    {name:'Today',value:`**${s.today}** / 4 AP`,inline:true},{name:'Total',value:`**${s.total}** AP`,inline:true},{name:'Active days',value:`**${s.active_days}**`,inline:true},
    {name:'Words toward next AP',value:`${s.remainder} / 300`,inline:true},{name:'Daily reset',value:'Midnight UTC',inline:true},
    ...(s.held?[{name:'⏳ Held for tomorrow',value:`**${s.held}** quest AP earned at the daily cap. It\u2019s added on your next day with room.`}]:[])]}));
}

