import { Client, Events, GatewayIntentBits, Partials, MessageFlags } from 'discord.js';
import pg from 'pg';
import { TestLedger } from './store.js';
import { countWords, serverDay } from './activity.js';
import { ProxyTracker, isAppReply } from './proxy.js';
import { commands, handleCommand } from './commands.js';
import { UserError } from './admin.js';
import { ReviewPosts, missingReviewPermissions } from './review-posts.js';
import { reviewInteraction } from './review-interactions.js';
import { Respecs, respecInteraction } from './respecs.js';
import { CharacterNotifications } from './character-notifications.js';
import { installQuests } from './quest-discord.js';
import { QuestFeedback, questFeedbackCommand } from './quest-feedback.js';
import { Birthdays, birthdayCommandFor } from './birthdays.js';
import { card, message as payload, notice } from './ui.js';
import { liveConfig, earnsWritingAP, gatheringKind, gatheringCommand, avraeError } from './live.js';
import { GuildConfigStore, importFromEnv, settingsFromEnv, SETTING } from './guild-settings.js';

const { DISCORD_TOKEN, DISCORD_GUILD_ID } = process.env;
let live = liveConfig(); // channels filled in from the server's settings below
const savedTestMode = process.env.AP_TEST_MODE === 'true' || live.live;
let pool;
let ledger;
if (savedTestMode) {
  if (!process.env.DATABASE_URL) { console.error('AP_TEST_MODE or LEDGER_LIVE requires DATABASE_URL.'); process.exit(1); }
  pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 3, connectionTimeoutMillis: 15000 });
  pool.on('error', () => console.error('Database connection error; no credentials logged.'));
  ledger = new TestLedger(pool, { requireApproval: live.live });
  try { await ledger.init(); } catch { console.error('Cannot initialize test ledger. Check DATABASE_URL and database access.'); await pool.end(); process.exit(1); }
}
// Per-server settings (multi-server). Step 1 copied this server's .env values in
// once; from Step 2 on, staff roles and character settings are read from here.
let guildConfig = null;
if (pool) {
  try {
    guildConfig = new GuildConfigStore(pool);
    await guildConfig.init();
    const r = await importFromEnv(pool, DISCORD_GUILD_ID);
    if (r.imported) console.log(`Server settings imported from .env (mode ${r.mode}): ${r.keys.length} settings.${r.skipped.length ? ` Skipped invalid: ${r.skipped.map(s => `${SETTING[s.key].label} (${s.source})`).join(', ')}.` : ''}`);
    ledger.guildConfig = guildConfig;
  } catch (e) { console.error(`Server settings could not initialize. Check DATABASE_URL and database access. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`); await pool.end(); process.exit(1); }
}
// Read once at startup for now; Step 4 makes these per server and live.
// Without a database (old ownership-test mode) there is no settings table, so the
// same settings are built from .env instead.
const settings = guildConfig ? (await guildConfig.get(DISCORD_GUILD_ID)).settings : settingsFromEnv(process.env, {}).settings;
live = liveConfig(process.env, settings);
const testChannel = settings.test_channel ?? null;
if (!DISCORD_TOKEN || !/^\d{17,20}$/.test(DISCORD_GUILD_ID ?? '') || (!live.live && !testChannel)) {
  console.error('Configure DISCORD_TOKEN and DISCORD_GUILD_ID, and set the Test channel (needed outside live mode).');
  process.exit(1);
}
const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent],
  partials: [Partials.Message, Partials.Channel],
  allowedMentions: { parse: [] }
});
if (process.env.QUEST_TEST_ENABLED === 'true' || live.live) {
  if (!pool || !/^\d{17,20}$/.test(process.env.AVRAE_BOT_ID??'') || !/^\d{17,20}$/.test(process.env.QUEST_TEST_CHANNEL_ID??'')) {
    console.error('Quest test requires saved AP test mode, AVRAE_BOT_ID and QUEST_TEST_CHANNEL_ID.'); process.exit(1);
  }
  // QUEST_CHANNEL_ID (optional): player departures channel for quests marked live.
  const liveChannel = /^\d{17,20}$/.test(process.env.QUEST_CHANNEL_ID ?? '') ? process.env.QUEST_CHANNEL_ID : null;
  await installQuests(client,pool,{guild:DISCORD_GUILD_ID,channel:process.env.QUEST_TEST_CHANNEL_ID,liveChannel,avrae:process.env.AVRAE_BOT_ID,guildConfig});
}
if(ledger&&settings.review_channel&&settings.review_ping_role){
  ledger.reviewPosts=new ReviewPosts(pool,client,DISCORD_GUILD_ID,settings.review_channel,settings.review_ping_role);
  ledger.respecs=new Respecs(pool,client,{guildId:DISCORD_GUILD_ID,channelId:settings.review_channel,roleId:settings.review_ping_role});
  try{await ledger.respecs.init();}catch{console.error('Respec requests could not initialize; /ledger-character respec is off.');ledger.respecs=null;}
}
if(ledger)ledger.notifications=new CharacterNotifications(pool,client,DISCORD_GUILD_ID);
let publishing=false;
async function publishPending(){
  if(publishing||!ledger?.reviewPosts||!client.isReady())return;
  publishing=true;
  try{await ledger.reviewPosts.retryPending();await ledger.notifications?.retryPending();}catch(e){console.error(`Character-review publishing could not complete. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`);}finally{publishing=false;}
}
const publicationTimer=setInterval(()=>{void publishPending();},1800000);
// Pay quest AP held at the daily cap once a new UTC day has room.
const settleTimer=setInterval(()=>{if(ledger&&live.live)ledger.settle(DISCORD_GUILD_ID).catch(()=>console.error('Held AP could not be settled; it stays held.'));},3600000);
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
// TEST mode: only #bot-testing. LIVE: every in-character channel not excluded in live.js.
function isTracked(message) { return live.live ? earnsWritingAP(message, live, DISCORD_GUILD_ID) : message.guildId === DISCORD_GUILD_ID && message.channelId === testChannel; }
const link = (channelId, messageId) => `https://discord.com/channels/${DISCORD_GUILD_ID}/${channelId}/${messageId}`;
async function report(payload) {
  const target = live.live ? live.log : testChannel;
  if (!target) return;
  const channel = await client.channels.fetch(target);
  if (channel?.isTextBased()) await channel.send(typeof payload === 'string' ? notice(null, payload, 'neutral') : payload);
}
// /quest feedback: Quest feedback forum and Quest feedback audit channel settings.
let questFeedback = null;
if (pool && settings.quest_feedback_forum) {
  questFeedback = new QuestFeedback(pool, client, { guildId: DISCORD_GUILD_ID, forumId: settings.quest_feedback_forum, logId: settings.quest_feedback_log });
  try { await questFeedback.init(); } catch { console.error('Quest feedback could not initialize; /quest is off.'); questFeedback = null; }
}
// /birthday shout-outs: Birthday channel (off without it), Birthday role, Display name settings.
let birthdays = null;
if (pool && settings.birthday_channel) {
  birthdays = new Birthdays(pool, client, { guildId: DISCORD_GUILD_ID, channelId: settings.birthday_channel, roleId: settings.birthday_role, displayName: settings.display_name });
  try { await birthdays.init(); } catch { console.error('Birthdays could not initialize; /birthday is off.'); birthdays = null; }
}
const birthdayTimer = setInterval(() => { if (birthdays && client.isReady()) birthdays.run().catch(e => console.error(`Birthday check could not complete; it will try again shortly. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`)); }, 60 * 60000);
if (ledger) ledger.staffNotice = async payload => { if (!(live.live ? live.log : testChannel)) throw new Error('No staff channel configured.'); await report(payload); };
client.once(Events.ClientReady, async () => {
  console.log(`Ledger connected. Mode: ${live.live ? 'LIVE' : savedTestMode ? 'saved TEST AP' : 'ownership test'}.`);
  try {
    const guild = await client.guilds.fetch(DISCORD_GUILD_ID);
    const modId = settings.review_ping_role ?? '';
    const modRole = /^\d{17,20}$/.test(modId) ? await guild.roles.fetch(modId).catch(() => null) : null;
    console.log(`Moderator role for reviews: ${modRole ? `${modRole.name} (${modId})` : `NOT FOUND (${modId || 'unset'})`}.`);
    for (const id of settings.staff_roles ?? []) { const r = await guild.roles.fetch(id).catch(() => null); console.log(`Staff role: ${r ? `${r.name} (${id})` : `NOT FOUND (${id})`}.`); }
    // [label, channel ID, where it's set]
    const fromEnv = key => (process.env[key] ?? '').trim();
    for (const [label, id, source] of [
      ['Character review channel', settings.review_channel, 'Character review channel setting'],
      ['AP log', settings.log_channel, 'Staff log channel setting'],
      ['Hunting channel', settings.hunting_channel, 'Hunting channel setting'],
      ['Mining channel', settings.mining_channel, 'Mining channel setting'],
      ['Quest channel', fromEnv('QUEST_CHANNEL_ID'), 'QUEST_CHANNEL_ID'],
      ['Quest test channel', fromEnv('QUEST_TEST_CHANNEL_ID'), 'QUEST_TEST_CHANNEL_ID'],
      ['Test channel', testChannel, 'Test channel setting'],
      ['Quest feedback forum', settings.quest_feedback_forum, 'Quest feedback forum setting'],
      ['Quest feedback log', settings.quest_feedback_log, 'Quest feedback audit channel setting'],
      ['Birthday channel', settings.birthday_channel, 'Birthday channel setting']]) {
      if (!id) { console.log(`${label}: not set (${source}).`); continue; }
      const ch = await client.channels.fetch(id).catch(e => ({ error: e.code ?? 'unknown' }));
      if (!ch || ch.error) { console.log(`${label}: NOT VISIBLE (${id}, Discord ${ch?.error ?? 'unknown'}). Check the ${source} and the Ledger's View Channel permission.`); continue; }
      const extra = label === 'Character review channel' ? missingReviewPermissions(ch, client.user) : [];
      console.log(`${label}: #${ch.name} (${id})${extra.length ? ` MISSING ${extra.join(', ')}` : ''}.`);
    }
    console.log(`No-AP channels and categories: ${live.excluded.size}.`);
    if (settings.birthday_role) { const r = await guild.roles.fetch(settings.birthday_role).catch(() => null); console.log(`Birthday role: ${r ? `${r.name} (${settings.birthday_role})` : `NOT FOUND (${settings.birthday_role})`}.`); }
    console.log(`Display name: ${settings.display_name || `${guild.name} (Discord server name)`}.`);
    for (const command of [...commands, ...(questFeedback ? [questFeedbackCommand] : []), ...(birthdays ? [birthdayCommandFor(settings.display_name || guild.name)] : [])]) await guild.commands.create(command);
    await report(live.live ? notice('📒 The Ledger is online', `**Live AP is on.** Tupper posts in in-character channels earn AP for approved players. This channel logs awards and messages held for review.${live.hunting || live.mining ? '' : '\nHunting/mining AP is off: set the Hunting and Mining channels.'}`, 'success') : savedTestMode ? notice('📒 The Ledger is online', 'Matched Tupper messages in this channel earn **TEST** AP. Use `/ledger-ap` to check your balance. Real progression is unaffected.', 'info') : notice('📒 The Ledger is online', 'Ownership test mode. No AP is awarded.', 'neutral'));
  }
  catch { console.error('Cannot post startup greeting; check test-channel permissions.'); }
  void publishPending();
    if (birthdays) birthdays.run().catch(e => console.error(`Birthday check could not complete; it will try again shortly. Reason: ${e?.code ?? 'no code'} ${e?.message ?? 'unknown'}`));
});
client.on(Events.InteractionCreate, async interaction => {
  if(interaction.customId?.startsWith('quest:')) return;
  if(interaction.isChatInputCommand() && interaction.commandName==='quest'){
    if(!questFeedback) return void interaction.reply({...notice('Quest feedback is off','Ask an administrator to set it up.','neutral'),flags:MessageFlags.Ephemeral}).catch(()=>{});
    try{await questFeedback.start(interaction);}catch{console.error('Quest feedback form could not open.');}
    return;
  }
  if(interaction.isChatInputCommand() && interaction.commandName==='birthday'){
    if(!birthdays) return void interaction.reply({...notice('Birthdays are off','Ask an administrator to set them up.','neutral'),flags:MessageFlags.Ephemeral}).catch(()=>{});
    try{await birthdays.command(interaction);}catch{console.error('Birthday command could not complete.');await interaction.reply({...notice('Birthday not saved','Try again in a moment.'),flags:MessageFlags.Ephemeral}).catch(()=>{});}
    return;
  }
  if(interaction.isModalSubmit() && interaction.customId?.startsWith('qfb:')){
    if(questFeedback) await questFeedback.submit(interaction);
    return;
  }
  if(interaction.isButton()||interaction.isModalSubmit()){
    if(await respecInteraction(interaction,ledger,DISCORD_GUILD_ID))return;
    await reviewInteraction(interaction,ledger,DISCORD_GUILD_ID);return;
  }
  if (!interaction.isChatInputCommand() || !commands.some(c => c.name === interaction.commandName)) return;
  try {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const characterCommand=['ledger-character','ledger-review','ledger-approve','ledger-reject','ledger-slots'].includes(interaction.commandName);
    const inReviews=settings.review_channel&&(interaction.channelId===settings.review_channel||interaction.channel?.parentId===settings.review_channel);
    if (interaction.guildId !== DISCORD_GUILD_ID || (!live.live && interaction.channelId !== testChannel&&!(characterCommand&&inReviews))) return await interaction.editReply(notice('Wrong channel', 'Use this command in bot-testing, or use character commands inside your character review thread.', 'neutral'));
    if (!ledger) return await interaction.editReply(notice('Ledger offline', 'Saved AP testing is turned off right now.', 'neutral'));
    const result = await handleCommand(interaction,ledger,DISCORD_GUILD_ID);
    await interaction.editReply(typeof result === 'string' ? notice(null, result, 'info') : result);
  } catch (error) { console.error(`Ledger command did not complete: /${interaction.commandName} ${error?.code ? `Discord ${error.code} ${error.message}` : (error?.message ?? 'unknown')}`); if (interaction.deferred) await interaction.editReply(notice('Command not confirmed', error instanceof UserError ? error.message : 'The command couldn\u2019t be confirmed. Check your balance or audit history before trying again.')).catch(() => {}); }
});
// Gathering: a player's !mine or !hunt end, confirmed by Avrae's next non-error
// reply in that channel, earns 1 AP per player per day (shared 4 AP cap).
const gatherings = new Map();
async function gathering(message) {
  const kind = gatheringKind(message, live);
  if (!kind || !ledger) return;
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
    const approved = (await pool.query("SELECT 1 FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND status='approved' LIMIT 1", [DISCORD_GUILD_ID, attempt.playerId])).rows.length;
    if (!approved) return;
    const day = serverDay(new Date(attempt.time));
    const r = await ledger.awardGameplay({ guildId: DISCORD_GUILD_ID, playerId: attempt.playerId, source: 'gathering', ref: `gathering:${attempt.playerId}:${day}`, detail: kind, time: attempt.time });
    if (!r.duplicate) await report(payload(card({ title: kind === 'hunting' ? '🏹 Hunt completed' : '⛏️ Mining attempt', description: `<@${attempt.playerId}> • [Avrae result](${link(message.channelId, message.id)})`, tone: r.awarded ? 'success' : 'neutral', fields: [{ name: 'AP', value: r.awarded ? '+1 (daily gathering AP)' : 'Daily 4 AP cap reached; recorded without AP', inline: true }, { name: 'Today', value: `${r.dailyAP} / 4 AP`, inline: true }] })));
  } catch { console.error('Gathering AP could not be confirmed.'); }
}
client.on(Events.MessageCreate, async message => {
  if (live.live && message.guildId === DISCORD_GUILD_ID && message.author.id !== client.user.id) void gathering(message);
  if (!isTracked(message) || message.author.id === client.user.id) return;
  if (message.author.bot && !message.webhookId) return;
  // Slash-command replies from other apps arrive as webhook messages owned by
  // that application (not Tupper posts) and can't be looked up. Skip them.
  if (isAppReply(message)) return;
  try {
    const words = countWords(message.content);
    recent.set(message.id, { expires: Date.now() + 120000 });
    if (!message.webhookId) {
      tracker.original({ id: message.id, playerId: message.author.id, channelId: message.channelId, content: message.content, time: message.createdTimestamp });
      if (ledger) {
        const task = ledger.registrations(DISCORD_GUILD_ID,message.author.id)
          .then(rows => tracker.addBrackets(message.id,message.content,rows))
          .catch(() => console.error('Bracket lookup failed; prefixed matches may require review.'));
        bracketLookups.add(task);
        task.finally(() => bracketLookups.delete(task));
      }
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
          if (result.status === 'matched' && ledger) {
            const saved = await ledger.record({ guildId: DISCORD_GUILD_ID, playerId: result.playerId, originalId: result.originalId, proxyId: result.proxyId, words, time: message.createdTimestamp });
            const where = `[message](${link(message.channelId, result.proxyId)})`;
            if (saved.ineligible) await report(notice('🔎 No AP: no approved character', `<@${result.playerId}> • **${words}** words • ${where}\nThis player has no approved character yet, so nothing was credited.`, 'warning'));
            else if (saved.duplicate) { if (!live.live) await report(notice('Already recorded', 'This message was already counted. No duplicate credit.', 'neutral')); }
            // Live: log only posts that earned AP; word progress is visible in /ledger-ap.
            else if (!live.live || saved.awarded) await report(payload(card({ title: '✍️ Writing saved', description: `<@${result.playerId}> • **${words}** words${live.live ? ' • ' + where : ''}`, tone: 'success', fields: [
              { name: 'AP earned', value: `+${saved.awarded}`, inline: true }, { name: 'Today', value: `${saved.dailyAP} / 4 AP`, inline: true }, { name: 'Toward next AP', value: `${saved.remainder} / 300 words`, inline: true }] })));
          } else if (!live.live || !['untrusted-webhook', 'duplicate'].includes(result.status)) await report(notice('🔎 Message held for review', `${words} words • Reason: **${result.status}**${result.status === 'untrusted-webhook' ? '\n' + trustDetail : ''}${live.live ? ' • [message](' + link(message.channelId, message.id) + ')' : ''}\nNo player was credited and no AP was awarded.`, 'warning'));
        } catch { console.error('Ownership report or test-ledger write failed; no success claimed.'); await report(notice('Credit not confirmed', 'The database or report failed. Check `/ledger-ap` before trying again.')).catch(() => {}); }
      }, 2500);
      timers.add(timer);
      return;
    }
  } catch { console.error('Diagnostic message could not be sent; check channel permissions.'); }
});
client.on(Events.MessageDelete, async message => {
  if (message.guildId !== DISCORD_GUILD_ID || !recent.has(message.id)) return;
  recent.delete(message.id);
  tracker.deleted(message.id);
});
const cleanup = setInterval(() => { tracker.expire(Date.now()); for (const [id, item] of recent) if (item.expires < Date.now()) recent.delete(id); }, 30000);
client.on(Events.Error, () => console.error('Discord connection error.'));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { clearInterval(cleanup); clearInterval(publicationTimer); clearInterval(settleTimer); for (const timer of timers) clearTimeout(timer); client.destroy(); process.exit(0); });
client.login(DISCORD_TOKEN).catch(() => { console.error('Discord login failed. Check the token and enabled intents.'); process.exit(1); });
