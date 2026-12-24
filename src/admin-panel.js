// /ledger-admin: one private panel for everything a server admin sets up. Pages and settings come
// from the registry in guild-settings.js, so a new setting only needs a line there (and a page here
// if its group is new). Saving and checking is in setup.js. customIds start with "adm:".
// Only Administrators and members with Manage Server get past the check at the top of the handler,
// which runs for the command and for every button, menu and form.
import { PermissionFlagsBits as P } from 'discord.js';
import { UserError } from './admin.js';
import { SETTING, missingForMode } from './guild-settings.js';
import { needSetup, visible, settingStatus, setupCheck, greetingState, settingFor, changeSetting, setMode, saveApprovalForm, saveGreetingForm } from './setup.js';
import { approvalForm, approvalPreview } from './approval-welcome.js';
import { GREETINGS, greetingForm, greetingPreview } from './greetings.js';
import { CLIMATES } from './weather-climates.js';
import { roleProblem, optinList, ruleLabel, saveOptin, removeOptins } from './reaction-roles.js';
import { MAX_TYPES, DEFAULT_TYPE, ticketTypesCard, checkPingRole, saveTicketType, removeTicketType, postTicketPanel } from './tickets.js';
import { card, message, notice, clean } from './ui.js';
import { EPHEMERAL, row, button, option, menu, roleMenu, channelMenu, form, pageOf, pager, fitEmbeds, isPanel, typedBack } from './panel.js';

export const adminCommand = { name: 'ledger-admin', description: 'Admins: set up the Ledger for this server', default_member_permissions: String(P.ManageGuild), dm_permission: false };
export const isAdminPanel = interaction => isPanel(interaction, 'adm:');

// groups: the registry groups shown on each page.
export const ADMIN_PAGES = {
  home: { label: 'Overview', emoji: '📒', about: 'On or off, what\u2019s missing, permission check', groups: [] },
  staff: { label: 'Staff & logs', emoji: '🛡️', about: 'Staff roles, review ping, staff log, display name', groups: ['Core'] },
  characters: { label: 'Characters', emoji: '🧙', about: 'Reviews, roles, directory, approval DM', groups: ['Characters'] },
  ap: { label: 'AP & RP XP', emoji: '✍️', about: 'No-AP, hunting and mining channels, RP XP', groups: ['AP', 'RP rewards'] },
  welcome: { label: 'Welcome & goodbye', emoji: '👋', about: 'Messages when someone joins or leaves', groups: ['Welcome and goodbye'] },
  community: { label: 'Community', emoji: '🎉', about: 'Birthdays, quest feedback, opt-in posts, alerts', groups: ['Community', 'Alerts'] },
  scenes: { label: 'Scenes & tickets', emoji: '🎭', about: 'Scene reminders, ticket settings, types and panel', groups: ['Scenes', 'Tickets'] },
  events: { label: 'Events', emoji: '📅', about: 'Channel, host roles, time zone', groups: ['Events'] },
  weather: { label: 'Weather', emoji: '🌦️', about: 'Channel and climate', groups: ['Weather'] },
  quests: { label: 'Quests', emoji: '⚔️', about: 'Quest channels', groups: ['Quests'], quests: true }
};
const pageOfSetting = s => Object.keys(ADMIN_PAGES).find(p => ADMIN_PAGES[p].groups.includes(s.group));
// Clearing one of these turns the whole feature off.
const TURNS_OFF = new Set(['welcome_channel', 'goodbye_channel', 'birthday_channel', 'quest_feedback_forum', 'event_channel', 'weather_channel', 'ticket_channel']);
const greetingOf = key => Object.keys(GREETINGS).find(k => GREETINGS[k].message === key);
const back = (id, label = '◀ Back') => button(id, label);
const strip = t => clean(t).slice(0, 90) || '—';
const needLive = ctx => { if (!ctx.live) throw new UserError('Turn the Ledger on first (Overview page). This needs it running.'); };

function pageMenu(ctx, current) {
  return menu('adm:page', 'Go to a page…', Object.entries(ADMIN_PAGES).filter(([, p]) => ctx.quests || !p.quests)
    .map(([id, p]) => ({ ...option(p.label, id, p.about), emoji: { name: p.emoji }, default: id === current })));
}
const config = ctx => ctx.store.get(ctx.guildId);
const status = (ctx, c, s) => settingStatus(s, c.settings[s.key], ctx.guild, ctx.guild?.members?.me, c.mode);

// ---- Pages: each returns { embeds, components } ----
async function home(ctx) {
  const c = await config(ctx), live = c.mode === 'live', missing = missingForMode(c, 'live', ctx);
  const state = live ? '🟢 **On.** AP, characters and staff tools are running.' : missing.length ? '⚪ **Off.** Set what\u2019s missing below, then turn it on.' : '⚪ **Off.** Everything required is set, so you can turn it on.';
  const embed = card({ title: `⚙️ Ledger setup: ${clean(ctx.guild?.name ?? 'this server')}`, description: `${state}\n\nPick a page from the menu to change something. Changes save right away.`, tone: live ? 'success' : 'info',
    fields: missing.length ? [{ name: '❌ Missing (needed to go live)', value: missing.map(k => `**${SETTING[k].label}** • ${ADMIN_PAGES[pageOfSetting(SETTING[k])].label} page`).join('\n') }] : [] });
  return { embeds: [embed, setupCheck(c, ctx.guild, ctx.guild?.members?.me, ctx).embeds[0]], components: [pageMenu(ctx, 'home'),
    row(live ? button('adm:offask', 'Turn off', 'danger') : button('adm:live', 'Turn on', 'success', { disabled: missing.length > 0 }), button('adm:page:home', 'Check again'))] };
}
async function page(ctx, id) {
  const p = Object.hasOwn(ADMIN_PAGES, id ?? '') ? ADMIN_PAGES[id] : null;
  if (!p || (p.quests && !ctx.quests)) throw new UserError('That page isn\u2019t available in this server.');
  if (id === 'home') return home(ctx);
  const c = await config(ctx), list = visible(ctx.quests).filter(s => p.groups.includes(s.group));
  const blocks = p.groups.map(g => list.filter(s => s.group === g).map(s => status(ctx, c, s)).join('\n'));
  const extra = id === 'community' ? button('adm:opt:0', 'Opt-in posts', 'primary') : id === 'scenes' ? button('adm:tix', 'Ticket types and panel', 'primary') : null;
  return { embeds: [card({ title: `${p.emoji} ${p.label}`, description: `${blocks.join('\n\n')}\n\n✅ set · ⚠️ needs attention · ❌ required · ➖ optional`, tone: 'info' })],
    components: [menu('adm:edit', 'Change a setting…', list.map(s => option(s.label, s.key, s.help))), ...(extra ? [row(extra)] : []), pageMenu(ctx, id)] };
}
async function edit(ctx, key, at = 0) {
  const s = settingFor(key, ctx.quests), c = await config(ctx), value = c.settings[key] ?? null, home = pageOfSetting(s);
  const list = s.type === 'channels' || s.type === 'roles', isRole = s.type.startsWith('role'), greeting = greetingOf(key);
  const rows = [], buttons = [];
  let detail = status(ctx, c, s);
  if (list) {
    const ids = [value ?? []].flat(), p = pageOf(ids, at), cache = ctx.guild?.[isRole ? 'roles' : 'channels']?.cache;
    const name = id => cache?.get(id)?.name ?? `Deleted ${isRole ? 'role' : 'channel'} (${id})`;
    detail = ids.length ? `**${ids.length}** set:\n${p.items.map(id => `• ${isRole ? `<@&${id}>` : `<#${id}>`}${cache?.get(id) ? '' : ' ⚠️ no longer exists'}`).join('\n')}` : '➖ None yet.';
    rows.push(isRole ? roleMenu(`adm:add:${key}`, 'Add roles…', { min_values: 1, max_values: 25 }) : channelMenu(`adm:add:${key}`, 'Add channels…', s.channelTypes, { min_values: 1, max_values: 25 }));
    if (ids.length) rows.push(menu(`adm:drop:${key}`, 'Remove…', p.items.map(id => option(`${isRole ? '@' : '#'}${name(id)}`, id)), { min_values: 1, max_values: p.items.length }));
    rows.push(pager(p, n => `adm:list:${key}:${n}`));
  } else if (s.type === 'channel') rows.push(channelMenu(`adm:put:${key}`, 'Pick a channel…', s.channelTypes));
  else if (s.type === 'role') rows.push(roleMenu(`adm:put:${key}`, 'Pick a role…'));
  else if (s.type === 'choice') rows.push(menu(`adm:put:${key}`, 'Pick one…', s.choices.map(v => ({ ...option(v.charAt(0).toUpperCase() + v.slice(1), v, key === 'weather_climate' ? `Like ${CLIMATES[v].basedOn}` : v === s.default ? 'Default' : ''), default: v === (value ?? s.default) }))));
  else if (s.type === 'form') buttons.push(button(greeting ? `adm:gedit:${greeting}` : 'adm:dmedit', 'Edit', 'primary'), button(`adm:look:${key}`, 'Preview'));
  else buttons.push(button(`adm:type:${key}`, value === null ? 'Set' : 'Change', 'primary'));
  if (greeting) detail += `\n${greetingState(greeting, c, ctx.guild, ctx.guild?.members?.me, ctx.memberEvents)}`;
  const label = s.type === 'form' ? 'Reset to standard' : s.default !== undefined ? 'Reset to default' : TURNS_OFF.has(key) ? 'Turn off' : list ? 'Clear all' : 'Clear';
  buttons.push(button(`adm:clear:${key}`, label, 'danger', { disabled: value === null }), back(`adm:page:${home}`));
  return { embeds: [card({ title: `⚙️ ${s.label}`, description: `${s.help}\n\n${detail}`, tone: 'info', fields: s.default !== undefined ? [{ name: 'Default', value: String(s.default) }] : [] })], components: [...rows, row(...buttons)].filter(Boolean) };
}
// Previews: what players would see.
async function look(ctx, key) {
  const s = settingFor(key, ctx.quests), kind = greetingOf(key), c = await config(ctx), view = await edit(ctx, key), which = c.settings[key] ? 'custom' : 'standard';
  if (s.type !== 'form') throw new UserError('There\u2019s nothing to preview for that setting.');
  const shown = kind ? greetingPreview(kind, { member: ctx.member, guild: ctx.guild, settings: c.settings }) : await approvalPreview(ctx.client, ctx.guildId, c.settings, ctx.userId);
  return { embeds: [card({ title: `👀 ${s.label} preview`, tone: 'info', description: kind ? `This is the ${which} message, shown as if it were for you.\n${greetingState(kind, c, ctx.guild, ctx.guild?.members?.me, ctx.memberEvents)}`
    : `This is the ${which} message, shown for a character named Lira Moonclaw. The real one also links the player\u2019s review thread.` }), shown], components: view.components };
}
const offAsk = async () => ({ embeds: [card({ title: 'Turn the Ledger off?', description: 'Posts stop earning AP, and every command except `/ledger-admin` disappears. Saved AP, characters and settings are kept, and you can turn it back on here.', tone: 'warning' })],
  components: [row(button('adm:off', 'Turn off', 'danger'), back('adm:page:home', 'Cancel'))] });

// Opt-in posts
async function opt(ctx, at) {
  const rows = await ctx.optin.list(ctx.guildId), p = pageOf(rows, at);
  const label = r => { const role = ctx.guild?.roles?.cache?.get(r.role_id)?.name ?? 'deleted role', ch = ctx.guild?.channels?.cache?.get(r.channel_id)?.name ?? 'deleted channel'; return `${ruleLabel(r).replace(/^<a?:(\w+):\d+>$/, ':$1:')} → @${role} in #${ch}`; };
  return { embeds: [optinList(ctx.guildId, p.items, rows.length)], components: [
    rows.length ? menu('adm:optdel', 'Remove rules…', p.items.map(r => option(label(r), `${r.message_id}|${r.emoji}`, `Message ${r.message_id}`)), { min_values: 1, max_values: p.items.length }) : null, pager(p, n => `adm:opt:${n}`),
    row(button('adm:optnew', 'Post a new message', 'primary'), button('adm:optrole:0', 'Use an existing message'), back('adm:page:community'))].filter(Boolean) };
}
const optNew = async ctx => { needLive(ctx); return { embeds: [card({ title: '📌 New opt-in post: 1 of 3', description: 'Where should the Ledger post it?', tone: 'info' })], components: [channelMenu('adm:optrole', 'Pick a channel…', [0, 5]), row(back('adm:opt:0'))] }; };
const optRole = async (ctx, channelId = '0') => { needLive(ctx); return { embeds: [card({ title: `📌 Opt-in role: ${channelId === '0' ? '1 of 2' : '2 of 3'}`, description: `${channelId === '0' ? '' : `Posting in <#${channelId}>. `}Which role do players get for reacting? A form opens next.\n\nRoles with staff powers can\u2019t be given this way, and the Ledger\u2019s own role has to be above it.`, tone: 'info' })],
  components: [roleMenu(`adm:optform:${channelId}`, 'Pick a role…'), row(back('adm:opt:0'))] }; };

// Ticket types and the ticket panel
async function tix(ctx) {
  const types = await ctx.tickets.types(ctx.guildId), custom = types[0] !== DEFAULT_TYPE;
  return { embeds: [ticketTypesCard(types)], components: [custom ? menu('adm:ttype', 'Change or remove a type…', types.map(t => option(strip(t.name), t.type_key, t.description ?? ''))) : null,
    row(button('adm:tnew', 'Add a type', 'primary', { disabled: custom && types.length >= MAX_TYPES }), button('adm:tpanel', 'Post a ticket panel', 'success'), back('adm:page:scenes'))].filter(Boolean) };
}
async function ownType(ctx, key) {
  const t = (await ctx.tickets.types(ctx.guildId)).find(x => x.type_key === key && x !== DEFAULT_TYPE);
  if (!t) throw new UserError('That ticket type was already removed.');
  return t;
}
async function ticketType(ctx, key) {
  const t = await ownType(ctx, key);
  return { embeds: [card({ title: `🎫 ${clean(t.name)}`, description: `${t.description ? `${clean(t.description)}\n\n` : ''}Pings ${t.ping_role ? `<@&${t.ping_role}>` : 'the Review ping role'}. Pick a role to change who\u2019s pinged, or edit the name, emoji and description.`, tone: 'info' })],
    components: [roleMenu(`adm:tform:${key}`, 'Change the role it pings…'), row(button(`adm:tkeep:${key}`, 'Edit details', 'primary'), ...(t.ping_role ? [button(`adm:tform:${key}:0`, 'Ping the review role')] : []), button(`adm:tdel:${key}`, 'Remove', 'danger'), back('adm:tix'))] };
}
const ticketNew = async () => ({ embeds: [card({ title: '🎫 New ticket type', description: 'Who gets pinged for this type? A form opens next.', tone: 'info' })],
  components: [roleMenu('adm:tform:-', 'Pick a role…'), row(button('adm:tform:-:0', 'Use the review ping role', 'primary'), back('adm:tix'))] });
const ticketPanel = async ctx => { needLive(ctx); return { embeds: [card({ title: '🎫 Post a ticket panel', description: 'Where should it go? A form opens next, where you can write your own text.', tone: 'info' })], components: [channelMenu('adm:tpform', 'Pick a channel…', [0, 5]), row(back('adm:tix'))] }; };

const PAGES = { page, edit, list: edit, look, offask: offAsk, opt, optnew: optNew, optrole: optRole, tix, ttype: ticketType, tnew: ticketNew, tpanel: ticketPanel };

// ---- Forms (a form has to be the first reply, so these never defer) ----
const typeForm = (role, t) => form(`adm:tsaved:${role ?? 0}`, t ? 'Edit ticket type' : 'New ticket type', [
  { custom_id: 'name', label: t ? 'Name (a new name adds a new type)' : 'Name', max_length: 40, ...(t ? { value: t.name } : { placeholder: 'e.g. Suggestion' }) },
  { custom_id: 'emoji', label: 'Emoji for the button (optional)', required: false, max_length: 60, ...(t?.emoji ? { value: t.emoji } : {}) },
  { custom_id: 'description', label: 'Short description (optional)', required: false, max_length: 100, ...(t?.description ? { value: t.description } : {}) }]);
const FORMS = {
  type: async (ctx, ix, key) => {
    const s = settingFor(key, ctx.quests), value = (await config(ctx)).settings[key];
    if (s.type !== 'text' && s.type !== 'number') throw new UserError(`${s.label} can\u2019t be typed in.`);
    const hint = s.type === 'number' ? `${s.integer ? 'A whole number' : 'A number'} from ${s.min} to ${s.max}. Default ${s.default}.` : s.timezone ? 'e.g. America/Chicago or Europe/London' : s.url ? 'https://discord.com/channels/…' : '';
    return form(`adm:typed:${key}`, s.label, [{ custom_id: 'value', label: s.label, max_length: s.type === 'number' ? 20 : s.max ?? 100, ...(hint ? { placeholder: hint.slice(0, 100) } : {}), ...(value != null || s.default !== undefined ? { value: String(value ?? s.default) } : {}) }]);
  },
  dmedit: async ctx => approvalForm(ctx.client, ctx.guild, (await config(ctx)).settings),
  gedit: async (ctx, ix, kind) => { if (!Object.hasOwn(GREETINGS, kind ?? '')) throw new UserError('That button is out of date.'); return greetingForm(kind, ctx.guild, (await config(ctx)).settings); },
  optform: async (ctx, ix, channelId) => {
    needLive(ctx);
    const roleId = ix.values?.[0], problem = roleProblem(ctx.guild.roles?.cache?.get(roleId), ctx.guild);
    if (problem) throw new UserError(problem);
    return form(`adm:optsaved:${channelId}:${roleId}`, 'Opt-in post', [channelId === '0' ? { custom_id: 'link', label: 'Message link', max_length: 200, placeholder: 'Right-click the message → Copy Message Link' } : { custom_id: 'text', label: 'Message', long: true, max_length: 2000 },
      { custom_id: 'emoji', label: 'Emoji (blank = any reaction)', required: false, max_length: 80, placeholder: 'e.g. 🔞' }]);
  },
  tform: async (ctx, ix, key, none) => { const role = none === '0' ? null : ix.values?.[0]; if (role !== null) checkPingRole(ctx.guild.roles?.cache?.get(role), ctx.guildId); return typeForm(role, key === '-' ? null : await ownType(ctx, key)); },
  tkeep: async (ctx, ix, key) => { const t = await ownType(ctx, key); return typeForm(t.ping_role, t); },
  tpform: async (ctx, ix) => { needLive(ctx); return form(`adm:tposted:${ix.values?.[0]}`, 'Post a ticket panel', [{ custom_id: 'text', label: 'Your own text (optional)', long: true, required: false, max_length: 1000, placeholder: 'Leave blank for the standard text' }]); }
};

// ---- Actions: do something, then show the result above the page it belongs to ----
const field = (ix, k) => ix.fields.getTextInputValue(k) ?? '';
const finder = (ctx, ix) => id => ix.channels?.get?.(id) ?? ix.roles?.get?.(id) ?? ctx.guild?.channels?.cache?.get(id) ?? ctx.guild?.roles?.cache?.get(id);
const change = op => [(ctx, ix, key) => changeSetting(ctx, key, op, ix.values ?? [], finder(ctx, ix)), (ctx, key) => edit(ctx, key)];
const ACTIONS = {
  put: change('set'), add: change('add'), drop: change('remove'), clear: change('clear'),
  typed: [(ctx, ix, key) => changeSetting(ctx, key, 'set', [field(ix, 'value')]), (ctx, key) => edit(ctx, key)],
  live: [ctx => setMode(ctx, 'live'), home], off: [ctx => setMode(ctx, 'off'), home],
  dmsaved: [(ctx, ix) => saveApprovalForm(ctx, ix.fields, ctx.client), ctx => edit(ctx, 'approval_dm'), true],
  gsaved: [(ctx, ix, kind) => { if (!Object.hasOwn(GREETINGS, kind ?? '')) throw new UserError('That form is out of date.'); return saveGreetingForm(ctx, kind, ix.fields, ctx.member); }, (ctx, kind) => edit(ctx, GREETINGS[kind].message), true],
  optsaved: [(ctx, ix, channelId, roleId) => { needLive(ctx); return saveOptin(ctx, ctx.optin, { roleId, emoji: field(ix, 'emoji'), ...(channelId === '0' ? { link: field(ix, 'link') } : { channelId, text: field(ix, 'text') }) }); }, ctx => opt(ctx, 0)],
  optdel: [(ctx, ix) => removeOptins(ctx.optin, ctx.guildId, ix.values ?? []), ctx => opt(ctx, 0)],
  tsaved: [(ctx, ix, role) => { const pingRole = role === '0' ? null : role; if (pingRole) checkPingRole(ctx.guild.roles?.cache?.get(pingRole), ctx.guildId);
    return saveTicketType(ctx.tickets, { guildId: ctx.guildId, name: field(ix, 'name'), emoji: field(ix, 'emoji'), description: field(ix, 'description'), pingRole, by: ctx.userId }); }, tix],
  tdel: [(ctx, ix, key) => removeTicketType(ctx.tickets, ctx.guildId, key), tix],
  tposted: [(ctx, ix, channelId) => { needLive(ctx); return postTicketPanel(ctx.client, ctx.tickets, { guildId: ctx.guildId, channelId, text: field(ix, 'text') }); }, tix]
};
// Where "Back" goes when something fails.
function homeOf(action, arg) {
  if (/^opt/.test(action)) return 'adm:opt:0';
  if (/^t(ix|type|new|panel|form|keep|pform|saved|del|posted)$/.test(action)) return 'adm:tix';
  if (/^dm/.test(action)) return 'adm:edit:approval_dm';
  if (/^g/.test(action) && Object.hasOwn(GREETINGS, arg ?? '')) return `adm:edit:${GREETINGS[arg].message}`;
  if (Object.hasOwn(SETTING, arg ?? '') && action !== 'edit') return `adm:edit:${arg}`;
  return 'adm:page:home';
}

// context: { store, quests, live, memberEvents, onChange(guildId), optin, tickets }
export async function handleAdminPanel(interaction, context) {
  const ctx = { ...context, guildId: interaction.guildId, guild: interaction.guild, client: interaction.client, member: interaction.member, userId: interaction.user.id };
  const command = interaction.isChatInputCommand();
  const [, action, a, b] = command ? ['adm', 'page', 'home'] : interaction.customId.split(':');
  const show = p => interaction.editReply({ ...message(fitEmbeds(p.embeds)), components: p.components });
  let saved = false;
  try {
    needSetup(interaction);
    if (!interaction.isModalSubmit() && Object.hasOwn(FORMS, action)) return void await interaction.showModal(await FORMS[action](ctx, interaction, a, b));
    if (command) await interaction.deferReply({ flags: EPHEMERAL }); else await interaction.deferUpdate();
    // A menu's choice is the page's first detail; a button carries it in its id.
    if (Object.hasOwn(PAGES, action)) return void await show(interaction.values?.length ? await PAGES[action](ctx, interaction.values[0]) : await PAGES[action](ctx, a, b));
    if (!Object.hasOwn(ACTIONS, action)) throw new UserError('That button is out of date. Run `/ledger-admin` again.');
    const [run, then, alone] = ACTIONS[action], done = [await run(ctx, interaction, a, b)].flat();
    saved = true;
    const next = await then(ctx, a);
    await show({ embeds: alone ? done : [...done, ...next.embeds], components: next.components });
  } catch (error) {
    if (!(error instanceof UserError)) console.error(`Ledger admin panel action did not complete (${action}): ${error?.code ? `Discord ${error.code} ${error.message}` : (error?.message ?? 'unknown')}`);
    const p = notice(saved ? 'Saved, but the page couldn\u2019t be shown' : 'Not saved', error instanceof UserError ? error.message : saved ? 'Go back to see the change.' : 'The change couldn\u2019t be confirmed. Go back to see what was saved before trying again.');
    const typed = saved ? null : typedBack(interaction);
    if (typed) p.embeds.push(typed);
    const reply = { ...p, embeds: fitEmbeds(p.embeds), components: [row(back(homeOf(action, a)))] };
    await (interaction.deferred || interaction.replied ? interaction.editReply(reply) : interaction.reply({ ...reply, flags: EPHEMERAL })).catch(() => {});
  }
}
