import { Client, Events, GatewayIntentBits, Partials, MessageFlags, REST, Routes } from 'discord.js';
import pg from 'pg';
import { TestLedger } from './store.js';
import { countWords, serverDay } from './activity.js';
import { ProxyTracker, isAppReply } from './proxy.js';
import { commands, handleCommand } from './commands.js';
import { UserError } from './admin.js';
import { ReviewPosts, missingReviewPermissions } from './review-posts.js';
import { reviewInteraction } from './review-interactions.js';
import { Respecs, respecInteraction, respecSchema } from './respecs.js';
import { CharacterNotifications } from './character-notifications.js';
import { installQuests } from './quest-discord.js';
import { QuestFeedback, questFeedbackCommand, questFeedbackSchema } from './quest-feedback.js';
import { Birthdays, birthdayCommandFor, birthdaySchema } from './birthdays.js';
import { card, message as payload, notice } from './ui.js';
import { liveConfig, earnsWritingAP, gatheringKind, gatheringCommand, avraeError } from './live.js';
import { GuildConfigStore, importFromEnv, SETTING } from './guild-settings.js';
import { setupCommand, handleSetup, canSetup, saveApprovalForm, saveGreetingForm } from './setup-command.js';
import { approvalForm, APPROVAL_FORM } from './approval-welcome.js';
import { GREETINGS, greetingForm, parseGreetingForm, sendGreeting, memberEventsAllowed } from './greetings.js';
import { AlertStore, AlertWatcher, alertsAutocomplete, alertsOn } from './alerts.js';
import { OptinStore, handleReaction } from './reaction-roles.js';
import { RpxpStore, rpxpAutocomplete, handleAliasReply, runReminder } from './rpxp.js';
import { SceneStore, sceneAutocomplete, runSceneReminders } from './scenes.js';
import { WeatherStore, weatherCommand, ledgerWeatherCommand, WEATHER_COMMANDS, weatherOn, runWeather, handleWeather, serverWeather, weatherCard, serverClimate } from './weather.js';
import { EventStore, EventBoard, eventCommand, eventsOn } from './events.js';
import { TicketStore, ticketCommand, ticketsOn, ticketAutocomplete, openModal, resolveModal, panelPayload, openTicket, resolveTicket, canResolve, handleTicket } from './tickets.js';

// Bot-wide .env values. Everything server-specific lives in each server's settings.
// DISCORD_GUILD_ID (optional): the original server; its old .env values were imported
// once, and it is the default quest server.
// QUEST_GUILD_IDS (optional, owner-only): comma list of servers where solo quests run.
// Defaults to DISCORD_GUILD_ID. Server admins can't change it.
const { DISCORD_TOKEN, DISCORD_GUILD_ID } = process.env;
if (!DISCORD_TOKEN || !process.env.DATABASE_URL) {
  console.error('Configure DISCORD_TOKEN and DATABASE_URL.');
  process.exit(1);
}
const snowflakes = v => String(v ?? '').split(',').map(x => x.trim()).filter(x => /^\d{17,20}$/.test(x));
const questGuilds = new Set(snowflakes(process.env.QUEST_GUILD_IDS ?? DISCORD_GUILD_ID));
const questsOn = guildId => questGuilds.has(guildId);
const AVRAE = /^\d{17,20}$/.test(process.env.AVRAE_BOT_ID ?? '') ? process.env.AVRAE_BOT_ID : null;
const QUEST_COMMANDS = new Set(['ledger-quests', 'ledger-journal']);

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3, connectionTimeoutMillis: 15000 });
pool.on('error', () => console.error('Database connection error; no credentials logged.'));
// Only players with an approved character earn AP or register brackets.
const ledger = new TestLedger(pool, { requireApproval: true });
const guildConfig = new GuildConfigStore(pool);
try {
  await ledger.init();
  await guildConfig.init();
  ledger.rpxp = new RpxpStore(pool);
  await ledger.rpxp.init();
  ledger.optin = new OptinStore(pool);
  await ledger.optin.init();
  ledger.scenes = new SceneStore(pool);
  await ledger.scenes.init();
  ledger.tickets = new TicketStore(pool);
  await ledger.tickets.init();
  ledger.events = new EventBoard({ store: new EventStore(pool), client: { get guilds() { return client.guilds; }, get channels() { return client.channels; }, get users() { return client.users; } },
    settingsFor: async guildId => (await guildConfig.get(guildId)).settings, report });
  await ledger.events.store.init();
  ledger.weather = new WeatherStore(pool);
  await ledger.weather.init();
  const alertStore = new AlertStore(pool);
  await alertStore.init();
  ledger.alerts = new AlertWatcher({ store: alertStore,
    send: async (playerId, p) => (await client.users.fetch(playerId)).send(p),
    serverName: guildId => server(guildId)?.settings.display_name || client.guilds.cache.get(guildId)?.name || 'your server' });
  for (const sql of [...respecSchema, ...questFeedbackSchema, ...birthdaySchema]) await pool.query(sql);
  if (DISCORD_GUILD_ID) {
    const r = await importFromEnv(pool, DISCORD_GUILD_ID);
    if (r.imported) console.log(`Server settings imported from .env (mode ${r.mode}): ${r.keys.length} settings.${r.skipped.length ? ` Skipped invalid: ${r.skipped.map(x => `${SETTING[x.key].label} (${x.source})`).join(', ')}.` : ''}`);
  }
  ledger.guildConfig = guildConfig;
} catch (e) { console.error(`Cannot initialize the database. Check DATABASE_URL and database access. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`); await pool.end(); process.exit(1); }

// Welcome and goodbye messages need Server Members Intent (Developer Portal). Logging in
// with an intent that's switched off fails, so it's only requested when it's on.
const memberEvents = await memberEventsAllowed(() => new REST().setToken(DISCORD_TOKEN).get(Routes.currentApplication()));
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildMessageReactions, ...(memberEvents ? [GatewayIntentBits.GuildMembers] : [])],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction, Partials.User, Partials.GuildMember],
  allowedMentions: { parse: [] }
});

// ---- Per-server runtime (multi-server Step 4) ----
// Each server gets its own review posts, respecs, notifications, birthdays, quest
// feedback and staff log, built from its settings. /ledger-setup rebuilds it.
// rt.ledger shares the database ledger but carries that server's objects.
const servers = new Map();
const server = guildId => servers.get(guildId);
async function buildServer(guildId) {
  const config = await guildConfig.get(guildId);
  const s = config.settings;
  const rt = { guildId, config, settings: s, live: liveConfig(s, config.mode) };
  const view = Object.create(ledger);
  view.reviewPosts = null; view.respecs = null;
  if (s.review_channel && s.review_ping_role) {
    view.reviewPosts = new ReviewPosts(pool, client, guildId, s.review_channel, s.review_ping_role);
    view.respecs = new Respecs(pool, client, { guildId, channelId: s.review_channel, roleId: s.review_ping_role });
  }
  view.notifications = new CharacterNotifications(pool, client, guildId);
  view.staffNotice = async p => { if (!rt.live.log) throw new Error('No staff channel configured.'); await report(guildId, p); };
  rt.ledger = view;
  rt.questFeedback = s.quest_feedback_forum ? new QuestFeedback(pool, client, { guildId, forumId: s.quest_feedback_forum, logId: s.quest_feedback_log }) : null;
  rt.birthdays = s.birthday_channel ? new Birthdays(pool, client, { guildId, channelId: s.birthday_channel, roleId: s.birthday_role, displayName: s.display_name }) : null;
  servers.set(guildId, rt);
  return rt;
}
// Off servers only get /ledger-setup. Live servers get everything their settings turn on;
// quest commands only where quests are allowed.
function commandsFor(guild, rt) {
  const quests = questsOn(guild.id), list = [setupCommand({ quests })];
  if (rt.config.mode === 'live') {
    list.push(...commands.filter(c => (quests || !QUEST_COMMANDS.has(c.name)) && (c.name !== 'alerts' || alertsOn(rt.settings))));
    if (rt.questFeedback) list.push(questFeedbackCommand);
    if (rt.birthdays) list.push(birthdayCommandFor(rt.settings.display_name || guild.name));
    if (ticketsOn(rt.settings)) list.push(ticketCommand);
    if (eventsOn(rt.settings)) list.push(eventCommand);
    if (weatherOn(rt.settings)) list.push(weatherCommand, ledgerWeatherCommand);
  }
  return list;
}
const registered = new Map();
async function registerCommands(guild, rt) {
  const list = commandsFor(guild, rt), signature = JSON.stringify(list);
  if (registered.get(guild.id) === signature) return; // only when the set changes (Discord limits re-registering)
  await guild.commands.set(list);
  registered.set(guild.id, signature);
}
async function logServer(guild, rt) {
  const s = rt.settings;
  console.log(`── ${guild.name} (${guild.id}) • ${rt.live.live ? 'LIVE' : 'OFF'}${questsOn(guild.id) ? ' • quests on' : ''} ──`);
  if (!rt.live.live) { console.log('Off: ignored until an admin runs /ledger-setup mode live.'); return; }
  const roleLine = async (label, id) => { const r = id ? await guild.roles.fetch(id).catch(() => null) : null; console.log(`${label}: ${r ? `${r.name} (${id})` : `NOT FOUND (${id || 'unset'})`}.`); };
  await roleLine('Moderator role for reviews', s.review_ping_role);
  for (const id of s.staff_roles ?? []) await roleLine('Staff role', id);
  const channels = [['Character review channel', 'review_channel'], ['AP log', 'log_channel'],
    ...(questsOn(guild.id) ? [['Quest channel', 'quest_channel'], ['Quest test channel', 'quest_test_channel']] : []),
    ['Quest feedback forum', 'quest_feedback_forum'], ['Quest feedback log', 'quest_feedback_log'], ['Birthday channel', 'birthday_channel'], ['Weather channel', 'weather_channel'], ['Event channel', 'event_channel'], ['Welcome channel', 'welcome_channel'], ['Goodbye channel', 'goodbye_channel']];
  for (const [label, key] of channels) {
    const id = s[key];
    if (!id) { console.log(`${label}: not set (${SETTING[key].label} setting).`); continue; }
    const ch = await client.channels.fetch(id).catch(e => ({ error: e.code ?? 'unknown' }));
    if (!ch || ch.error) { console.log(`${label}: NOT VISIBLE (${id}, Discord ${ch?.error ?? 'unknown'}). Check the ${SETTING[key].label} setting and the Ledger's View Channel permission.`); continue; }
    const extra = key === 'review_channel' ? missingReviewPermissions(ch, client.user) : [];
    console.log(`${label}: #${ch.name} (${id})${extra.length ? ` MISSING ${extra.join(', ')}` : ''}.`);
  }
  for (const [label, kind] of [['Hunting', 'hunting'], ['Mining', 'mining']]) {
    const names = [];
    for (const id of rt.live[kind]) { const ch = await client.channels.fetch(id).catch(() => null); names.push(ch ? `#${ch.name}${ch.type === 4 ? ' (category)' : ''}` : `NOT VISIBLE (${id})`); }
    console.log(`${label}: ${names.length ? names.join(', ') : 'not set'}.`);
  }
  console.log(`No-AP channels and categories: ${rt.live.excluded.size}.`);
  if (s.birthday_role) await roleLine('Birthday role', s.birthday_role);
  console.log(`Tickets: ${ticketsOn(s) ? 'on' : 'off (set Ticket channel and Ticket archive channel)'}.`);
  if (weatherOn(s)) console.log(`Weather: ${serverClimate(s)} climate.`);
  console.log(`Display name: ${s.display_name || `${guild.name} (Discord server name)`}.`);
}
const welcomeCard = () => notice('📒 Thanks for adding the Wickhaven Ledger', 'The Ledger is **off** until it\u2019s set up. An administrator (or anyone with Manage Server) can run `/ledger-setup view` to see what to set, then `/ledger-setup mode live` to turn it on.', 'info');
async function startServer(guild, { log = false, joined = false } = {}) {
  try {
    await guildConfig.ensure(guild.id);
    const rt = await buildServer(guild.id);
    await registerCommands(guild, rt);
    if (log) await logServer(guild, rt);
    if (rt.live.live) await report(guild.id, notice('📒 The Ledger is online', `**Live AP is on.** Tupper posts in in-character channels earn AP for approved players. This channel logs awards and messages held for review.${rt.live.hunting.size || rt.live.mining.size ? '' : '\nHunting/mining AP is off: add channels with `/ledger-setup gathering-add`.'}`, 'success')).catch(() => console.error(`Startup notice could not be posted in ${guild.name}; check the staff log channel permissions.`));
    if (joined) await guild.systemChannel?.send(welcomeCard()).catch(() => console.log(`Welcome message could not be posted in ${guild.name}; no system channel access.`));
  } catch (e) { console.error(`Server ${guild.name} (${guild.id}) could not start. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`); }
}
// After a /ledger-setup change: rebuild that server and update its commands.
async function refreshServer(guildId) {
  const rt = await buildServer(guildId);
  const guild = client.guilds.cache.get(guildId);
  if (guild) await registerCommands(guild, rt).catch(e => console.error(`Commands could not be updated in ${guild.name}. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`));
}

// ---- Quests (multi-server Step 6): only servers in QUEST_GUILD_IDS that are live ----
if (questGuilds.size) {
  if (!AVRAE) console.error('Quests are off: set AVRAE_BOT_ID.');
  else await installQuests(client, pool, { avrae: AVRAE, forGuild: async guildId => {
    if (!questsOn(guildId)) return null;
    const rt = server(guildId);
    if (!rt?.live.live || !rt.settings.quest_test_channel) return null;
    return { guild: guildId, channel: rt.settings.quest_test_channel, liveChannel: rt.settings.quest_channel ?? null, avrae: AVRAE, guildConfig };
  } });
}

// ---- Timers: every live server ----
const liveServers = () => [...servers.values()].filter(rt => rt.live.live);
let publishing = false;
async function publishPending() {
  if (publishing || !client.isReady()) return;
  publishing = true;
  try {
    for (const rt of liveServers()) {
      try { if (rt.ledger.reviewPosts) await rt.ledger.reviewPosts.retryPending(); await rt.ledger.notifications.retryPending(); }
      catch (e) { console.error(`Character-review publishing could not complete for ${rt.guildId}. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`); }
    }
  } finally { publishing = false; }
}
const publicationTimer = setInterval(() => { void publishPending(); }, 1800000);
// Pay quest AP held at the daily cap once a new UTC day has room.
const settleTimer = setInterval(() => { for (const rt of liveServers()) ledger.settle(rt.guildId).catch(() => console.error('Held AP could not be settled; it stays held.')); }, 3600000);
const runBirthdays = () => { if (!client.isReady()) return; for (const rt of liveServers()) if (rt.birthdays) rt.birthdays.run().catch(e => console.error(`Birthday check could not complete; it will try again shortly. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`)); };
const birthdayTimer = setInterval(runBirthdays, 60 * 60000);
// Weekly RP XP claim reminder, once on each server's claim day (UTC).
const runRpxpReminders = () => { if (!client.isReady()) return; for (const rt of liveServers()) runReminder(rt.guildId, rt.settings, ledger.rpxp, async (channelId, p) => { const ch = await client.channels.fetch(channelId); await ch.send(p); }).catch(e => console.error(`RP XP reminder could not be posted for ${rt.guildId}; it will try again. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`)); };
const rpxpTimer = setInterval(runRpxpReminders, 30 * 60000);
// Scene reminders: DMs players whose turn it is, or whose scene has gone quiet.
const runScenes = () => { if (!client.isReady()) return; for (const rt of liveServers()) runSceneReminders({ guildId: rt.guildId, serverName: rt.settings.display_name || client.guilds.cache.get(rt.guildId)?.name || 'your server', settings: rt.settings, store: ledger.scenes,
  send: async (playerId, p) => (await client.users.fetch(playerId)).send(p) }).catch(e => console.error(`Scene reminders could not be sent for ${rt.guildId}; they will try again. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`)); };
const sceneTimer = setInterval(runScenes, 30 * 60000);
// Daily weather: posts once per UTC day (checked every 5 minutes, so a restart catches up).
const serverName = (guildId, settings) => settings.display_name || client.guilds.cache.get(guildId)?.name || 'Today';
const runWeatherPosts = () => { if (!client.isReady()) return; for (const rt of liveServers()) runWeather({ guildId: rt.guildId, settings: rt.settings, store: ledger.weather, name: serverName(rt.guildId, rt.settings),
  send: async (channelId, p) => (await client.channels.fetch(channelId)).send(p) }).catch(e => console.error(`Weather could not be posted for ${rt.guildId}; it will try again. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`)); };
const weatherTimer = setInterval(runWeatherPosts, 5 * 60000);
// Event reminders: checked every minute, each sent once.
let reminding = false;
const runEvents = async () => {
  if (reminding || !client.isReady()) return;
  reminding = true;
  try { for (const rt of liveServers()) if (eventsOn(rt.settings)) await ledger.events.remind(rt.guildId).catch(e => console.error(`Event reminders could not be checked for ${rt.guildId}; they will try again. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`)); }
  finally { reminding = false; }
};
const eventTimer = setInterval(runEvents, 60000);
// After forced weather changes: edit that day's post, if it went out.
async function refreshWeatherPost(guildId, day) {
  const rt = server(guildId), post = await ledger.weather.post(guildId, day);
  if (!rt || !post?.message_id) return;
  const channel = await client.channels.fetch(post.channel_id);
  const msg = await channel.messages.fetch(post.message_id);
  await msg.edit(payload(weatherCard(await serverWeather(ledger.weather, guildId, rt.settings, day), { name: serverName(guildId, rt.settings) })));
}

client.once(Events.ClientReady, async () => {
  console.log(`Ledger connected to ${client.guilds.cache.size} server${client.guilds.cache.size === 1 ? '' : 's'}.`);
  console.log(`Server Members Intent: ${memberEvents ? 'on' : 'OFF. Welcome and goodbye messages can\u2019t post until it\u2019s turned on in the Developer Portal and the Ledger restarts'}.`);
  for (const guild of client.guilds.cache.values()) await startServer(guild, { log: true });
  void publishPending();
  runBirthdays();
  runRpxpReminders();
  runScenes();
  runWeatherPosts();
  void runEvents();
});
client.on(Events.GuildCreate, guild => { console.log(`Joined ${guild.name} (${guild.id}).`); void startServer(guild, { log: true, joined: true }); });
client.on(Events.GuildDelete, guild => { servers.delete(guild.id); registered.delete(guild.id); console.log(`Removed from ${guild.name ?? guild.id}.`); });

const offNotice = () => notice('The Ledger is off', 'An administrator needs to set it up and turn it on with `/ledger-setup`.', 'neutral');
const ephemeral = p => ({ ...p, flags: MessageFlags.Ephemeral });
// Tickets: /ticket, the panel buttons, the Resolve button and their forms.
async function ticketInteraction(interaction, rt) {
  const guildId = rt.guildId, store = ledger.tickets;
  const ctx = { store, settings: rt.settings, report: p => report(guildId, p), serverName: rt.settings.display_name || interaction.guild?.name || 'this server' };
  const answer = async p => interaction.deferred || interaction.replied ? interaction.editReply(p) : interaction.reply(ephemeral(p));
  const off = () => answer(notice('Tickets are off', 'Ask an administrator to set the Ticket channel and Ticket archive channel with `/ledger-setup channel`.', 'neutral'));
  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.options.getSubcommand() === 'open') {
        if (!ticketsOn(rt.settings)) return void await off();
        const types = await store.types(guildId), key = interaction.options.getString('type');
        const type = key ? types.find(t => t.type_key === key) : types.length === 1 ? types[0] : null;
        if (key && !type) return void await answer(notice('Ticket type not found', 'Pick a type from the list.', 'neutral'));
        if (!type) return void await interaction.reply(ephemeral(panelPayload(types, 'What kind of ticket do you want to open?')));
        return void await interaction.showModal(openModal(type));
      }
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      return void await interaction.editReply(await handleTicket(interaction, rt.ledger, guildId, ctx));
    }
    const [, action, arg] = interaction.customId.split(':');
    if (interaction.isButton() && action === 'new') {
      if (!ticketsOn(rt.settings)) return void await off();
      const type = await store.type(guildId, arg);
      if (!type) return void await answer(notice('Ticket type not found', 'That type was removed. Ask staff to post the ticket panel again.', 'neutral'));
      return void await interaction.showModal(openModal(type));
    }
    if (interaction.isButton() && action === 'resolve') {
      const t = await store.get(guildId, Number(arg));
      if (!t || t.status !== 'open') return void await answer(notice('Already resolved', 'This ticket is already resolved or being resolved.', 'neutral'));
      if (!await canResolve(interaction, t, rt.ledger, guildId)) return void await answer(notice('Not allowed', 'Only the player who opened this ticket or staff can resolve it.'));
      return void await interaction.showModal(resolveModal(t.ticket_no));
    }
    if (!interaction.isModalSubmit()) return;
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (action === 'open') return void await interaction.editReply(await openTicket(interaction, arg, ctx));
    if (action === 'resolved') {
      const t = await store.get(guildId, Number(arg));
      if (!t) throw new UserError('That ticket wasn\u2019t found.');
      if (!await canResolve(interaction, t, rt.ledger, guildId)) throw new UserError('Only the player who opened this ticket or staff can resolve it.');
      return void await interaction.editReply(await resolveTicket(interaction, t, interaction.fields.getTextInputValue('note')?.trim() ?? '', ctx));
    }
  } catch (error) {
    if (!(error instanceof UserError)) console.error(`Ticket action did not complete: ${error?.code ? `Discord ${error.code} ${error.message}` : (error?.message ?? 'unknown')}`);
    await answer(notice('Ticket not updated', error instanceof UserError ? error.message : 'Something went wrong. Try again in a moment, or ask staff.')).catch(() => {});
  }
}
client.on(Events.InteractionCreate, async interaction => {
  if (interaction.customId?.startsWith('quest:')) return;
  const guildId = interaction.guildId;
  if (!guildId) return;
  const rt = server(guildId), off = !rt?.live.live;
  if (interaction.isAutocomplete()) {
    if (interaction.commandName === 'ledger-xp' && !off) await interaction.respond(await rpxpAutocomplete(interaction, ledger.rpxp).catch(() => [])).catch(() => {});
    else if (interaction.commandName === 'scene' && !off) await interaction.respond(await sceneAutocomplete(interaction, ledger.scenes).catch(() => [])).catch(() => {});
    else if (['ticket', 'ledger-tickets'].includes(interaction.commandName) && !off) await interaction.respond(await ticketAutocomplete(interaction, ledger.tickets).catch(() => [])).catch(() => {});
    else if (interaction.commandName === 'ledger-event' && !off) await interaction.respond(await ledger.events.autocomplete(interaction).catch(() => [])).catch(() => {});
    else if (interaction.commandName === 'alerts' && !off) await interaction.respond(alertsAutocomplete(interaction, ledger.alerts.store)).catch(() => {});
    else await interaction.respond([]).catch(() => {});
    return;
  }
  if (interaction.isChatInputCommand() && interaction.commandName === 'ledger-setup') {
    // A form has to be the first reply, so the approval DM editor opens before anything is deferred.
    if (interaction.options.getSubcommand() === 'approval-dm' && interaction.options.getString('action') === 'edit' && canSetup(interaction)) {
      try { await interaction.showModal(await approvalForm(client, interaction.guild, (await guildConfig.get(guildId)).settings)); }
      catch (error) { console.error(`Approval DM form could not open: ${error?.code ?? ''} ${error?.message ?? 'unknown'}`); await interaction.reply(ephemeral(notice('Form not opened', 'Try again in a moment.'))).catch(() => {}); }
      return;
    }
    const editing = interaction.options.getSubcommand();
    if (Object.hasOwn(GREETINGS, editing) && interaction.options.getString('action') === 'edit' && canSetup(interaction)) {
      try { await interaction.showModal(greetingForm(editing, interaction.guild, (await guildConfig.get(guildId)).settings, interaction.options.getChannel('channel')?.id)); }
      catch (error) { console.error(`${GREETINGS[editing].label} form could not open: ${error?.code ?? ''} ${error?.message ?? 'unknown'}`); await interaction.reply(ephemeral(notice('Form not opened', 'Try again in a moment.'))).catch(() => {}); }
      return;
    }
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await interaction.editReply(await handleSetup(interaction, { store: guildConfig, quests: questsOn(guildId), onChange: refreshServer, memberEvents }));
    } catch (error) {
      console.error(`Ledger setup did not complete: ${error?.code ? `Discord ${error.code} ${error.message}` : (error?.message ?? 'unknown')}`);
      if (interaction.deferred) await interaction.editReply(notice('Setup not saved', error instanceof UserError ? error.message : 'The change couldn\u2019t be confirmed. Run `/ledger-setup view` to see what was saved.')).catch(() => {});
    }
    return;
  }
  if (interaction.isModalSubmit() && interaction.customId === APPROVAL_FORM) {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await interaction.editReply(await saveApprovalForm(interaction, { store: guildConfig, quests: questsOn(guildId), onChange: refreshServer }));
    } catch (error) {
      if (!(error instanceof UserError)) console.error(`Approval DM could not be saved: ${error?.code ?? ''} ${error?.message ?? 'unknown'}`);
      // Hand the text back so nothing typed is lost.
      if (interaction.deferred) await interaction.editReply(payload([notice('Approval DM not saved', error instanceof UserError ? error.message : 'The change couldn\u2019t be confirmed. Run `/ledger-setup approval-dm` with Preview to see what was saved.').embeds[0],
        card({ title: 'What you wrote (copy it before trying again)', description: interaction.fields.getTextInputValue('body'), tone: 'neutral' })])).catch(() => {});
    }
    return;
  }
  const greetingEdit = interaction.isModalSubmit() ? parseGreetingForm(interaction.customId) : null;
  if (greetingEdit) {
    const { label } = GREETINGS[greetingEdit.kind];
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      await interaction.editReply(await saveGreetingForm(interaction, greetingEdit, { store: guildConfig, quests: questsOn(guildId), onChange: refreshServer, memberEvents }));
    } catch (error) {
      if (!(error instanceof UserError)) console.error(`${label} could not be saved: ${error?.code ?? ''} ${error?.message ?? 'unknown'}`);
      if (interaction.deferred) await interaction.editReply(payload([notice(`${label} not saved`, error instanceof UserError ? error.message : `The change couldn\u2019t be confirmed. Run \`/ledger-setup ${greetingEdit.kind}\` with Preview to see what was saved.`).embeds[0],
        card({ title: 'What you wrote (copy it before trying again)', description: interaction.fields.getTextInputValue('body'), tone: 'neutral' })])).catch(() => {});
    }
    return;
  }
  if (interaction.isChatInputCommand() && interaction.commandName === 'quest') {
    if (off || !rt.questFeedback) return void interaction.reply({ ...notice('Quest feedback is off', 'Ask an administrator to set it up.', 'neutral'), flags: MessageFlags.Ephemeral }).catch(() => {});
    try { await rt.questFeedback.start(interaction); } catch { console.error('Quest feedback form could not open.'); }
    return;
  }
  if (interaction.isChatInputCommand() && WEATHER_COMMANDS.has(interaction.commandName)) {
    try {
      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      if (off || !weatherOn(rt.settings)) return void await interaction.editReply(notice('Weather is off', 'Ask an administrator to set the Weather channel with `/ledger-setup channel`.', 'neutral'));
      await interaction.editReply(await handleWeather(interaction, rt.ledger, guildId, { store: ledger.weather, name: serverName(guildId, rt.settings),
        report: p => report(guildId, p), refreshPost: day => refreshWeatherPost(guildId, day) }));
    } catch (error) {
      if (!(error instanceof UserError)) console.error(`Weather command did not complete: ${error?.code ? `Discord ${error.code} ${error.message}` : (error?.message ?? 'unknown')}`);
      if (interaction.deferred) await interaction.editReply(notice('Weather not updated', error instanceof UserError ? error.message : 'Something went wrong. Try again in a moment.')).catch(() => {});
    }
    return;
  }
  if (interaction.isChatInputCommand() && interaction.commandName === 'birthday') {
    if (off || !rt.birthdays) return void interaction.reply({ ...notice('Birthdays are off', 'Ask an administrator to set them up.', 'neutral'), flags: MessageFlags.Ephemeral }).catch(() => {});
    try { await rt.birthdays.command(interaction); } catch { console.error('Birthday command could not complete.'); await interaction.reply({ ...notice('Birthday not saved', 'Try again in a moment.'), flags: MessageFlags.Ephemeral }).catch(() => {}); }
    return;
  }
  if (interaction.customId?.startsWith('ticket:') || (interaction.isChatInputCommand() && interaction.commandName === 'ticket')) {
    if (off) return void interaction.reply(ephemeral(offNotice())).catch(() => {});
    return void await ticketInteraction(interaction, rt);
  }
  if (interaction.customId?.startsWith('event:') || (interaction.isChatInputCommand() && interaction.commandName === 'ledger-event')) {
    if (off) return void interaction.reply(ephemeral(offNotice())).catch(() => {});
    return void await ledger.events.handle(interaction);
  }
  if (interaction.isModalSubmit() && interaction.customId?.startsWith('qfb:')) {
    if (!off && rt.questFeedback) await rt.questFeedback.submit(interaction);
    return;
  }
  if (interaction.isButton() || interaction.isModalSubmit()) {
    if (off) { if (/^(char-|respec:)/.test(interaction.customId ?? '')) await interaction.reply({ ...offNotice(), flags: MessageFlags.Ephemeral }).catch(() => {}); return; }
    if (await respecInteraction(interaction, rt.ledger, guildId)) return;
    await reviewInteraction(interaction, rt.ledger, guildId); return;
  }
  if (!interaction.isChatInputCommand() || !commands.some(c => c.name === interaction.commandName)) return;
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (off) return await interaction.editReply(offNotice());
    if (QUEST_COMMANDS.has(interaction.commandName) && !questsOn(guildId)) return await interaction.editReply(notice('Quests are off', 'Solo quests aren\u2019t available in this server.', 'neutral'));
    const result = await handleCommand(interaction, rt.ledger, guildId);
    await interaction.editReply(typeof result === 'string' ? notice(null, result, 'info') : result);
  } catch (error) { console.error(`Ledger command did not complete: /${interaction.commandName} ${error?.code ? `Discord ${error.code} ${error.message}` : (error?.message ?? 'unknown')}`); if (interaction.deferred) await interaction.editReply(notice('Command not confirmed', error instanceof UserError ? error.message : 'The command couldn\u2019t be confirmed. Check your balance or audit history before trying again.')).catch(() => {}); }
});
const recent = new Map();
const tracker = new ProxyTracker();
const bracketLookups = new Set();
const timers = new Set();
const ownerCache = new Map();
async function trustedProxy(message) {
  const expected = process.env.TUPPERBOX_BOT_ID;
  if (!/^\d{17,20}$/.test(expected ?? '')) return { trusted: false, detail: 'TUPPERBOX_BOT_ID is missing or invalid in the running deployment.' };
  let cached = ownerCache.get(message.webhookId);
  if (!cached || cached.expires < Date.now()) {
    const hook = await message.fetchWebhook();
    cached = { ownerId: hook.owner?.id, expires: Date.now() + 60000 };
    ownerCache.set(message.webhookId, cached);
  }
  return { trusted: cached.ownerId === expected, detail: `Expected creator ID: ${expected}; actual creator ID: ${cached.ownerId ?? 'not supplied by Discord'}.` };
}
const link = (guildId, channelId, messageId) => `https://discord.com/channels/${guildId}/${channelId}/${messageId}`;
// Posts to the server's staff log channel, if it has one.
async function report(guildId, payload) {
  const target = server(guildId)?.live.log;
  if (!target) return;
  const channel = await client.channels.fetch(target);
  if (channel?.isTextBased()) await channel.send(typeof payload === 'string' ? notice(null, payload, 'neutral') : payload);
}
// Gathering: a player's !mine or !hunt end, confirmed by Avrae's next non-error
// reply in that channel, earns 1 AP per player per day (shared 4 AP cap).
const gatherings = new Map();
async function gathering(message, rt) {
  const guildId = message.guildId;
  const kind = gatheringKind(message, rt.live);
  if (!kind) return;
  const queue = gatherings.get(message.channelId) ?? [];
  const now = Date.now();
  while (queue.length && now - queue[0].time > 20000) queue.shift();
  if (!message.author.bot && gatheringCommand(message.content, kind)) { queue.push({ playerId: message.author.id, messageId: message.id, time: message.createdTimestamp }); gatherings.set(message.channelId, queue); return; }
  if (message.author.id !== process.env.AVRAE_BOT_ID || !queue.length) return;
  const replyTo = message.reference?.messageId;
  const index = replyTo ? queue.findIndex(q => q.messageId === replyTo) : 0;
  if (index < 0) return;
  const [attempt] = queue.splice(index, 1);
  if (avraeError(message)) return;
  try {
    const approved = (await pool.query("SELECT 1 FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND status='approved' LIMIT 1", [guildId, attempt.playerId])).rows.length;
    if (!approved) return;
    const day = serverDay(new Date(attempt.time));
    const r = await ledger.awardGameplay({ guildId, playerId: attempt.playerId, source: 'gathering', ref: `gathering:${attempt.playerId}:${day}`, detail: kind, time: attempt.time });
    if (!r.duplicate) await report(guildId, payload(card({ title: kind === 'hunting' ? '🏹 Hunt completed' : '⛏️ Mining attempt', description: `<@${attempt.playerId}> • [Avrae result](${link(guildId, message.channelId, message.id)})`, tone: r.awarded ? 'success' : 'neutral', fields: [{ name: 'AP', value: r.awarded ? '+1 (daily gathering AP)' : 'Daily 4 AP cap reached; recorded without AP', inline: true }, { name: 'Today', value: `${r.dailyAP} / 4 AP`, inline: true }] })));
  } catch { console.error('Gathering AP could not be confirmed.'); }
}
client.on(Events.MessageCreate, async message => {
  if (!message.guildId || message.author.id === client.user.id) return;
  // Off servers (and servers the Ledger hasn't loaded) are ignored.
  const rt = server(message.guildId);
  if (!rt?.live.live) return;
  const guildId = message.guildId;
  void gathering(message, rt);
  // Keyword alerts (/alerts) watch every channel the Ledger can see, including No-AP ones.
  if (alertsOn(rt.settings)) ledger.alerts.handle(message).catch(e => console.error(`A keyword alert could not be checked: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`));
  // Scenes: a Tupper post whose name matches a character in the channel's scene moves the turn
  // along (this also covers scenes in channels that don't earn AP, and NPC Tuppers).
  if (message.webhookId && ledger.scenes.isActiveChannel(message.channelId) && !isAppReply(message))
    ledger.scenes.recordByName({ guildId, channelId: message.channelId, name: message.author.username, messageId: message.id, time: message.createdTimestamp }).catch(() => console.error('A scene post could not be recorded.'));
  // Avrae's !ledgerxp results close RP XP claims.
  if (AVRAE && message.author.id === AVRAE && message.embeds?.length) { handleAliasReply(message, ledger.rpxp, p => report(guildId, p)).catch(() => console.error('RP XP claim result could not be processed.')); return; }
  // Every in-character channel not excluded in the No-AP setting earns AP.
  if (!earnsWritingAP(message, rt.live, guildId)) return;
  if (message.author.bot && !message.webhookId) return;
  // Slash-command replies from other apps arrive as webhook messages owned by
  // that application (not Tupper posts) and can't be looked up. Skip them.
  if (isAppReply(message)) return;
  try {
    const words = countWords(message.content);
    recent.set(message.id, { expires: Date.now() + 120000 });
    if (!message.webhookId) {
      tracker.original({ id: message.id, playerId: message.author.id, channelId: message.channelId, content: message.content, time: message.createdTimestamp });
      const task = ledger.registrations(guildId,message.author.id)
        .then(rows => tracker.addBrackets(message.id,message.content,rows))
        .catch(() => console.error('Bracket lookup failed; prefixed matches may require review.'));
      bracketLookups.add(task);
      task.finally(() => bracketLookups.delete(task));
    }
    else {
      let trusted = false;
      let trustDetail = '';
      try { const verification = await trustedProxy(message); trusted = verification.trusted; trustDetail = verification.detail; }
      catch (error) {
        const code = error?.code ?? 'unknown';
        trustDetail = `Webhook lookup failed (Discord code ${code}). Check Ledger's effective Manage Webhooks permission in this channel.`;
        console.error(`Webhook creator lookup failed; Discord code ${code}${Number.isInteger(code) ? '' : ` (${error?.message ?? 'no message'})`} in channel ${message.channelId}.`);
      }
      tracker.proxy({ id: message.id, channelId: message.channelId, content: message.content, time: message.createdTimestamp, trusted });
      const timer = setTimeout(async () => {
        timers.delete(timer);
        // Wait for original-message registrations even if deletion arrived first.
        await Promise.all([...bracketLookups]);
        const result = tracker.resolve(message.id);
        try {
          if (result.status === 'matched') {
            ledger.scenes.recordPost({ guildId, channelId: message.channelId, playerId: result.playerId, messageId: result.proxyId, time: message.createdTimestamp }).catch(() => console.error('A scene post could not be recorded.'));
            const saved = await ledger.record({ guildId, playerId: result.playerId, originalId: result.originalId, proxyId: result.proxyId, words, time: message.createdTimestamp });
            const where = `[message](${link(guildId, message.channelId, result.proxyId)})`;
            // RP XP: the same counted post banks base XP for the Tupper character it was posted as.
            let xp = null;
            if (!saved.ineligible && !saved.duplicate) xp = await ledger.rpxp.bank({ guildId, playerId: result.playerId, characterName: message.author.username, postId: result.proxyId, words, time: message.createdTimestamp, settings: rt.settings })
              .catch(() => { console.error('RP XP could not be banked for a post; AP was saved.'); return null; });
            if (saved.ineligible) await report(guildId, notice('🔎 No AP: no approved character', `<@${result.playerId}> • **${words}** words • ${where}\nThis player has no approved character yet, so nothing was credited.`, 'warning'));
            // Live: log only posts that earned AP; word progress is visible in /ledger-ap.
            else if (saved.awarded) await report(guildId, payload(card({ title: '✍️ Writing saved', description: `<@${result.playerId}> • **${words}** words • ${where}`, tone: 'success', fields: [
              { name: 'AP earned', value: `+${saved.awarded}`, inline: true }, { name: 'Today', value: `${saved.dailyAP} / 4 AP`, inline: true }, { name: 'Toward next AP', value: `${saved.remainder} / 300 words`, inline: true },
              ...(xp?.credited ? [{ name: 'RP XP banked', value: `+${xp.credited} for ${message.author.username.replace(/[\*_~<>@`|]/g, '')}${xp.capped ? ' (daily cap reached)' : ''}`, inline: true }] : [])] })));
          } else if (!['untrusted-webhook', 'duplicate'].includes(result.status)) await report(guildId, notice('🔎 Message held for review', `${words} words • Reason: **${result.status}**${result.status === 'untrusted-webhook' ? '\n' + trustDetail : ''} • [message](${link(guildId, message.channelId, message.id)})\nNo player was credited and no AP was awarded.`, 'warning'));
        } catch { console.error('Ownership report or test-ledger write failed; no success claimed.'); await report(guildId, notice('Credit not confirmed', 'The database or report failed. Check `/ledger-ap` before trying again.')).catch(() => {}); }
      }, 2500);
      timers.add(timer);
      return;
    }
  } catch { console.error('Diagnostic message could not be sent; check channel permissions.'); }
});
// Welcome and goodbye messages (live servers with a channel set). Bots are skipped.
for (const [event, kind] of [[Events.GuildMemberAdd, 'welcome'], [Events.GuildMemberRemove, 'goodbye']])
  client.on(event, member => {
    const rt = server(member.guild.id);
    if (!rt?.live.live) return;
    sendGreeting(kind, { member, guild: member.guild, settings: rt.settings, send: async (channelId, p) => (await client.channels.fetch(channelId)).send(p) }).catch(async e => {
      console.error(`${GREETINGS[kind].label} could not be posted in ${member.guild.name}: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`);
      await report(member.guild.id, notice(`${GREETINGS[kind].label} not posted`, `<@${member.id}> ${kind === 'welcome' ? 'joined' : 'left'}, but the Ledger couldn\u2019t post in <#${rt.settings[GREETINGS[kind].channel]}>. An administrator can run \`/ledger-setup check\` to see why.`, 'warning')).catch(() => {});
    });
  });
// Someone who leaves gives up their event spots (needs Server Members Intent).
client.on(Events.GuildMemberRemove, member => {
  if (server(member.guild.id)?.live.live) ledger.events.memberLeft(member.guild.id, member.id).catch(e => console.error(`Event signups could not be cleared: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`));
});
// Opt-in posts: reacting gives the role, removing the reaction takes it back (live servers only).
for (const [event, added] of [[Events.MessageReactionAdd, true], [Events.MessageReactionRemove, false]])
  client.on(event, (reaction, user) => {
    const guildId = reaction.message?.guildId;
    if (!guildId || !server(guildId)?.live.live) return;
    handleReaction(reaction, user, added, ledger.optin, p => report(guildId, p)).catch(e => console.error(`Opt-in reaction could not be handled: ${e?.code ?? ''} ${e?.message ?? ''}`));
  });
// A deleted scene thread or channel ends its scene; a deleted ticket thread closes its ticket.
client.on(Events.ThreadDelete, thread => {
  ledger.scenes.end({ guildId: thread.guildId, channelId: thread.id, by: 'system' }).catch(() => {});
  ledger.tickets.closeByThread(thread.id).then(t => { if (t) return report(t.guild_id, notice(`🎫 Ticket #${t.ticket_no} closed`, `Its thread was deleted, so no transcript was saved. Opened by <@${t.player_id}>.`, 'warning')); }).catch(() => {});
});
client.on(Events.ChannelDelete, channel => { if (channel.guildId) ledger.scenes.end({ guildId: channel.guildId, channelId: channel.id, by: 'system' }).catch(() => {}); });
client.on(Events.MessageDelete, async message => {
  ledger.alerts.deleted(message.id);
  ledger.events.postDeleted(message.id).catch(e => console.error(`A deleted event post could not be cleaned up: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`));
  if (!recent.has(message.id)) return;
  recent.delete(message.id);
  tracker.deleted(message.id);
});
const cleanup = setInterval(() => { tracker.expire(Date.now()); for (const [id, item] of recent) if (item.expires < Date.now()) recent.delete(id); }, 30000);
client.on(Events.Error, () => console.error('Discord connection error.'));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { clearInterval(cleanup); clearInterval(publicationTimer); clearInterval(settleTimer); clearInterval(birthdayTimer); clearInterval(rpxpTimer); clearInterval(sceneTimer); clearInterval(weatherTimer); clearInterval(eventTimer); ledger.alerts.close(); for (const timer of timers) clearTimeout(timer); client.destroy(); process.exit(0); });
client.login(DISCORD_TOKEN).catch(() => { console.error('Discord login failed. Check the token and enabled intents.'); process.exit(1); });
