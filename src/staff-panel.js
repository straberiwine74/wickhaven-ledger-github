// /ledger-staff: one private panel for every staff tool. It opens on the characters waiting for review;
// from there staff pick a character, look up a player (AP, RP XP, slots, characters) or set the weather.
// Discord hides the command from everyone but administrators (default_member_permissions '0') until a
// server opens it up under Integrations. The staff role is also checked at the top of the handler, for
// the command and for every button, menu and form. customIds start with "stf:".
import { UserError } from './admin.js';
import { canReview } from './review-interactions.js';
import { reviewCard, decideCharacter, grantSlots, characterLine } from './character-commands.js';
import { creditWords, adjustAP, apHistory } from './staff-command.js';
import { adjustXP, knownNames } from './rpxp.js';
import { weatherOn, weatherStatus, forceWeather, clearWeather } from './weather.js';
import { TYPES } from './weather-climates.js';
import { card, message, notice, clean, fitLines } from './ui.js';
import { EPHEMERAL, row, button, option, menu, userMenu, form, pageOf, pager, keyOf, isPanel, typedBack, fitEmbeds } from './panel.js';

export const staffCommand = { name: 'ledger-staff', description: 'Staff: character reviews, AP, RP XP, slots and weather', default_member_permissions: '0', dm_permission: false };
export const isStaffPanel = interaction => isPanel(interaction, 'stf:');

const back = (id = 'stf:home', label = '◀ Back') => button(id, label);
const number = n => (Math.round(n * 100) / 100).toLocaleString('en-US');
const nameOf = (ctx, id) => ctx.guild?.members?.cache?.get(id)?.displayName ?? 'Player';
const needPlayer = id => { if (!/^\w{1,20}$/.test(id ?? '')) throw new UserError('Choose a player first.'); return id; };
const needWeather = ctx => { if (!weatherOn(ctx.settings) || !ctx.weather) throw new UserError('Weather is off in this server. An administrator can set its channel in `/ledger-admin` → **Weather**.'); return { ...ctx.weather, settings: ctx.settings, by: ctx.userId }; };

// ---- Pages: each returns { embeds, components } ----
async function home(ctx, page = 0) {
  const waiting = await ctx.ledger.characters.pending(ctx.guildId), p = pageOf(waiting, page);
  const line = c => `• **${clean(c.name)}** • <@${c.player_id}> • <t:${Math.floor(new Date(c.submitted_at).getTime() / 1000)}:R>`;
  return { embeds: [card({ title: '🛡️ Ledger staff tools', description: 'Only you can see this. Choose a character to review, or look up a player to fix their AP, RP XP or slots.', tone: 'info',
    fields: [{ name: `📥 Waiting for review (${waiting.length})`, value: waiting.length ? fitLines(p.items.map(line)) : 'Nobody. You\u2019re all caught up.' }] })], components: [
    p.items.length ? menu('stf:char', 'Review a character…', p.items.map(c => option(c.name, `${c.player_id}|${keyOf(c.name_key)}`, nameOf(ctx, c.player_id)))) : null,
    pager(p, n => `stf:home:${n}`), userMenu('stf:player', 'Look up a player…'),
    row(weatherOn(ctx.settings) && button('stf:weather', 'Weather', 'primary', { emoji: { name: '🌦️' } }), button('stf:home', 'Refresh'))].filter(Boolean) };
}
async function player(ctx, id, page = 0) {
  needPlayer(id);
  const { ledger, guildId } = ctx;
  const [s, slots, banks, list] = await Promise.all([ledger.status(guildId, id), ledger.characters.slots(guildId, id), ledger.rpxp.banks(guildId, id), ledger.characters.list(guildId, id)]), p = pageOf(list, page);
  return { embeds: [card({ title: `👤 ${clean(nameOf(ctx, id))}`, description: `<@${id}>`, tone: 'info', fields: [
    { name: 'AP today', value: `**${s.today}** / 4`, inline: true }, { name: 'Total AP', value: `**${s.total}**`, inline: true }, { name: 'Active days', value: `**${s.active_days}**`, inline: true },
    { name: 'Words toward next AP', value: `${s.remainder} / 300`, inline: true }, { name: 'Held AP', value: `${s.held}`, inline: true },
    { name: 'Character slots', value: `**${slots.approved}** / ${slots.unlocked} used${slots.bonus ? ` (${slots.bonus} from staff)` : ''}`, inline: true },
    { name: 'Characters', value: list.length ? fitLines(p.items.map(c => `• ${clean(c.name)}: ${characterLine(c).split('\n')[0]}`)) : 'None submitted.' },
    { name: 'Banked RP XP', value: banks.length ? fitLines(banks.map(b => `• ${clean(b.name)}: ${number(b.banked)}`)) : 'None.' }] })], components: [
    p.items.length ? menu('stf:char', 'Open a character…', p.items.map(c => option(c.name, `${id}|${keyOf(c.name_key)}`, characterLine(c).split('\n')[0].replace(/\*/g, '')))) : null,
    pager(p, n => `stf:player:${id}:${n}`),
    row(button(`stf:words:${id}`, 'Credit words', 'primary', { emoji: { name: '✍️' } }), button(`stf:ap:${id}`, 'Adjust AP', 'primary', { emoji: { name: '⚖️' } }), button(`stf:xp:${id}:0`, 'Adjust RP XP', 'primary', { emoji: { name: '🎟️' } }), button(`stf:slots:${id}`, 'Character slots', 'primary', { emoji: { name: '🎁' } })),
    row(button(`stf:history:${id}`, 'AP history'), back())].filter(Boolean) };
}
async function findCharacter(ctx, id, key) {
  const c = (await ctx.ledger.characters.list(ctx.guildId, needPlayer(id))).find(x => keyOf(x.name_key) === key);
  if (!c) throw new UserError('That character isn\u2019t on this player\u2019s account anymore.');
  return ctx.ledger.characters.review(ctx.guildId, id, c.name);
}
async function character(ctx, id, key) {
  if (key === undefined) [id, key] = String(id).split('|'); // from a menu
  const c = await findCharacter(ctx, id, key), to = d => `stf:decide:${id}:${key}:${d}:${c.revision}`;
  return { embeds: [await reviewCard(ctx.ledger, ctx.guildId, c, ctx.settings)], components: [
    row(c.status === 'pending' && button(to('approved'), 'Approve', 'success'), ['pending', 'approved'].includes(c.status) && button(to('rejected'), 'Request changes', 'danger'), button(`stf:player:${id}`, 'Player\u2019s page'), back('stf:home', '◀ Review list'))] };
}
// Names to adjust: every one the Ledger knows for the player, plus any bank left over from an old typo.
async function xpNames(ctx, id) {
  const [known, banks] = await Promise.all([knownNames(ctx.ledger, ctx.guildId, id), ctx.ledger.rpxp.banks(ctx.guildId, id)]), banked = new Map(banks.map(b => [b.key, b]));
  return [...[...known].map(([key, name]) => ({ key, name, xp: banked.get(key)?.banked ?? 0, known: true })), ...banks.filter(b => !known.has(b.key) && b.banked > 0).map(b => ({ key: b.key, name: b.name, xp: b.banked, known: false }))];
}
async function xp(ctx, id, page) {
  const names = await xpNames(ctx, needPlayer(id)), p = pageOf(names, page);
  return { embeds: [card({ title: '🎟️ Adjust RP XP', description: `<@${id}>\nChoose the name the XP is banked under. A form opens next.`, tone: 'info',
    fields: [{ name: 'Banked now', value: names.length ? fitLines(p.items.map(n => `• ${clean(n.name)}: ${number(n.xp)}${n.known ? '' : ' ⚠️ not one of their names'}`)) : 'No names on file yet.' }] })], components: [
    p.items.length ? menu(`stf:xpform:${id}`, 'Choose a name…', p.items.map(n => option(n.name, keyOf(n.key), `${number(n.xp)} XP banked${n.known ? '' : '. Not one of their names: remove only'}`))) : null,
    pager(p, n => `stf:xp:${id}:${n}`), row(button(`stf:xpother:${id}`, 'A name that isn\u2019t listed'), back(`stf:player:${id}`))].filter(Boolean) };
}
const history = async (ctx, id) => ({ embeds: [await apHistory(ctx.ledger, ctx.guildId, needPlayer(id))], components: [row(back(`stf:player:${id}`))] });
async function weather(ctx) {
  const { forced, embeds } = await weatherStatus(ctx.guildId, needWeather(ctx));
  return { embeds, components: [menu('stf:wform', 'Force the weather…', Object.entries(TYPES).map(([key, [emoji, label]]) => ({ ...option(label, key), emoji: { name: emoji } }))),
    row(forced && button('stf:wclear', 'End the forced weather', 'danger'), back())] };
}
const PAGES = { home, player, char: character, xp, history, weather };

// ---- Forms (a form has to be the first reply, so these never defer) ----
const REASON = { custom_id: 'reason', label: 'Reason (saved with your name)', long: true, min_length: 5, max_length: 300 };
const title = (ctx, what, id) => `${what}: ${nameOf(ctx, needPlayer(id))}`;
const xpInputs = [{ custom_id: 'change', label: 'XP to add, or remove with a minus', max_length: 12, placeholder: 'e.g. 250 or -250' }, REASON];
const FORMS = {
  words: async (ctx, ix, id) => form(`stf:worded:${id}`, title(ctx, 'Credit words', id), [{ custom_id: 'words', label: 'Words to credit toward today', max_length: 5, placeholder: '1 to 3,000, e.g. from a held post' }, REASON]),
  ap: async (ctx, ix, id) => form(`stf:apped:${id}`, title(ctx, 'Adjust AP', id), [{ custom_id: 'change', label: 'AP to add, or remove with a minus', max_length: 3, placeholder: '-4 to 4' },
    { custom_id: 'day', label: 'Day (blank = today, UTC)', required: false, max_length: 10, placeholder: 'YYYY-MM-DD' }, REASON]),
  slots: async (ctx, ix, id) => form(`stf:slotted:${id}`, title(ctx, 'Slots', id), [{ custom_id: 'change', label: 'Slots to add, or remove with a minus', max_length: 3, placeholder: '-2 to 2' }, REASON]),
  xpform: async (ctx, ix, id) => form(`stf:xped:${needPlayer(id)}:${ix.values?.[0]}`, 'Adjust RP XP', xpInputs),
  xpother: async (ctx, ix, id) => form(`stf:xped:${needPlayer(id)}`, title(ctx, 'RP XP', id), [{ custom_id: 'name', label: 'Exact Tupper name', max_length: 80 }, ...xpInputs,
    { custom_id: 'confirm', label: 'New to the Ledger? Type NEW', required: false, max_length: 3, placeholder: 'Leave blank to have the name checked for typos' }]),
  // The name isn't looked up here: Discord allows 3 seconds to open a form, and the card is right above it.
  decide: async (ctx, ix, id, key, decision, revision) => form(`stf:decided:${id}:${key}:${decision}:${revision}`, decision === 'approved' ? 'Approve character' : 'Request character changes', [
    { ...REASON, custom_id: 'note', label: decision === 'approved' ? 'Review note (the player sees it)' : 'Changes needed (the player sees it)' },
    ...(decision === 'approved' ? [{ custom_id: 'confirm', label: 'Checked everything? Type APPROVE', max_length: 7 }] : [])]),
  wform: async (ctx, ix) => { needWeather(ctx); const type = ix.values?.[0]; if (!Object.hasOwn(TYPES, type ?? '')) throw new UserError('Pick a weather type from the list.');
    return form(`stf:wset:${type}`, `Force the weather: ${TYPES[type][1]}`, [{ custom_id: 'hours', label: 'How many hours, from now?', max_length: 3, value: '6', placeholder: '1 to 168. Rounds up to 6-hour periods.' }, { custom_id: 'reason', label: 'Note for the staff log (optional)', required: false, max_length: 200 }]); }
};

// ---- Actions: do something, then show the result above the page it belongs to ----
const field = (ix, k) => String(ix.fields.getTextInputValue(k) ?? '').trim();
// Reads 250, +250, -250, 1,000 and 12.5. Anything else, like 1,5, is refused instead of guessed at.
function amount(text, what, { decimals = false } = {}) {
  text = text.replace('−', '-').replace(/^([+-])\s+/, '$1');
  if (!/^[+-]?(\d+|\d{1,3}(,\d{3})+)(\.\d+)?$/.test(text) || (!decimals && text.includes('.'))) throw new UserError(`${what} has to be a ${decimals ? '' : 'whole '}number, like 2 or -2.`);
  return Number(text.replaceAll(',', ''));
}
const who = (ctx, ix, id) => ({ playerId: needPlayer(id), moderatorId: ctx.userId, requestId: ix.id });
const toPlayer = (ctx, id) => player(ctx, id);
const ACTIONS = {
  worded: [(ctx, ix, id) => creditWords(ctx.ledger, ctx.guildId, { ...who(ctx, ix, id), words: amount(field(ix, 'words'), 'The word count'), reason: field(ix, 'reason') }), toPlayer],
  apped: [(ctx, ix, id) => adjustAP(ctx.ledger, ctx.guildId, { ...who(ctx, ix, id), change: amount(field(ix, 'change'), 'The AP change'), day: field(ix, 'day'), reason: field(ix, 'reason') }), toPlayer],
  slotted: [(ctx, ix, id) => grantSlots(ctx.ledger, ctx.guildId, { ...who(ctx, ix, id), change: amount(field(ix, 'change'), 'The slot change'), reason: field(ix, 'reason') }), toPlayer],
  xped: [async (ctx, ix, id, key) => {
    const change = amount(field(ix, 'change'), 'The XP change', { decimals: true });
    const character = key ? (await xpNames(ctx, needPlayer(id))).find(n => keyOf(n.key) === key)?.name : field(ix, 'name');
    if (!character) throw new UserError('That name isn\u2019t on this player\u2019s account anymore. Go back and choose again.');
    return adjustXP(ctx.ledger, ctx.guildId, { ...who(ctx, ix, id), character, change, reason: field(ix, 'reason'), newName: !key && field(ix, 'confirm').toUpperCase() === 'NEW' });
  }, toPlayer],
  decided: [async (ctx, ix, id, key, decision, revision) => {
    if (decision === 'approved' && field(ix, 'confirm').toUpperCase() !== 'APPROVE') throw new UserError('Check the sheet, stat rolls, starting equipment or gold, and magic item, then type APPROVE to confirm. Nothing was changed.');
    const c = await findCharacter(ctx, id, key);
    return decideCharacter(ctx.ledger, ctx.guildId, { ...who(ctx, ix, id), name: c.name, decision, note: field(ix, 'note'), revision: Number(revision), client: ctx.client, settings: ctx.settings });
  }, ctx => home(ctx)],
  wset: [(ctx, ix, type) => forceWeather(ctx.guildId, { ...needWeather(ctx), type, hours: amount(field(ix, 'hours'), 'Hours'), reason: field(ix, 'reason') }), weather],
  wclear: [ctx => clearWeather(ctx.guildId, needWeather(ctx)), weather]
};
// Where "Back" goes when something fails.
function homeOf(action, a, b) {
  if (['worded', 'apped', 'slotted', 'words', 'ap', 'slots', 'xp', 'history'].includes(action) && a) return `stf:player:${a}`;
  if (/^xp/.test(action) && a) return `stf:xp:${a}:0`;
  if (/^decide/.test(action) && b) return `stf:char:${a}:${b}`;
  return /^w(set|form|clear)$/.test(action) ? 'stf:weather' : 'stf:home';
}

// context: { ledger, guildId, settings, weather: { store, name, report, refreshPost } }
export async function handleStaffPanel(interaction, context) {
  const ctx = { ...context, guild: interaction.guild, client: interaction.client, userId: interaction.user.id }, command = interaction.isChatInputCommand();
  const [, action, ...args] = command ? ['stf', 'home'] : interaction.customId.split(':');
  const show = p => interaction.editReply({ ...message(fitEmbeds(p.embeds)), components: p.components });
  let saved = false;
  try {
    if (!canReview(interaction, ctx.settings.staff_roles)) throw new UserError('Only administrators and this server\u2019s staff roles can use this.');
    if (!interaction.isModalSubmit() && Object.hasOwn(FORMS, action)) return void await interaction.showModal(await FORMS[action](ctx, interaction, ...args));
    if (command) await interaction.deferReply({ flags: EPHEMERAL }); else await interaction.deferUpdate();
    if (action === 'player' && interaction.users?.get?.(interaction.values?.[0])?.bot) throw new UserError('Choose a player, not a bot.');
    // A menu's choice is the page's first detail; a button carries it in its id.
    if (Object.hasOwn(PAGES, action)) return void await show(interaction.values?.length ? await PAGES[action](ctx, interaction.values[0]) : await PAGES[action](ctx, ...args));
    if (!Object.hasOwn(ACTIONS, action)) throw new UserError('That button is out of date. Run `/ledger-staff` again.');
    const [run, then] = ACTIONS[action], done = await run(ctx, interaction, ...args);
    saved = true;
    const next = await then(ctx, args[0]);
    await show({ embeds: [done, ...next.embeds], components: next.components });
  } catch (error) {
    if (!(error instanceof UserError)) console.error(`Ledger staff panel action did not complete (${action}): ${error?.code ? `Discord ${error.code} ${error.message}` : (error?.message ?? 'unknown')}`);
    const p = notice(saved ? 'Saved, but the page couldn\u2019t be shown' : 'Not done', error instanceof UserError ? error.message : saved ? 'Go back to see the change.' : 'That couldn\u2019t be confirmed. Go back to see what was saved before trying again.');
    const typed = saved ? null : typedBack(interaction);
    if (typed) p.embeds.push(typed);
    const reply = { ...p, embeds: fitEmbeds(p.embeds), components: [row(back(homeOf(action, args[0], args[1])))] };
    await (interaction.deferred || interaction.replied ? interaction.editReply(reply) : interaction.reply({ ...reply, flags: EPHEMERAL })).catch(() => {});
  }
}
