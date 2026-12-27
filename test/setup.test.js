import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PermissionFlagsBits as P } from 'discord.js';
import { GuildConfigStore, SETTINGS, SETTING } from '../src/guild-settings.js';
import { setupCheck, canSetup, settingStatus } from '../src/setup.js';
import { ADMIN_PAGES, adminCommand, handleAdminPanel } from '../src/admin-panel.js';
import { OptinStore } from '../src/reaction-roles.js';
import { TicketStore } from '../src/tickets.js';
import { commandsFor } from '../src/commands.js';
import { fakeInteraction, checkCommand, checkForm, checkMessage, ids, labels, parts } from './fixtures/interactions.js';

const G = '1566203164464513104', TEXT = '1566205495742570686', FORUM = '1566463751274758184', CAT = '1566204441198203080', LOG = '1568748181104107580';
const MOD = '1553523287412449310', ADV = '1553524532873134210', BOT = '1553524532873134299', ADMIN = '1111111111111111111';
const perms = bits => ({ has: b => bits.includes(typeof b === 'string' ? P[b] : b) });
const ALL = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ManageWebhooks, P.ManageRoles, P.CreatePrivateThreads, P.SendMessagesInThreads, P.ManageThreads, P.ReadMessageHistory, P.MentionEveryone];
const channel = (id, type, name, bits = ALL) => ({ id, type, name, guildId: G, permissionsFor: () => perms(bits) });
function guild({ meBits = ALL, top = 50 } = {}) {
  const roles = [{ id: G, name: '@everyone', position: 0 }, { id: MOD, name: 'Mods', position: 10, mentionable: true }, { id: ADV, name: 'Adventurer', position: 5 }, { id: BOT, name: 'Bot', position: 6, managed: true }];
  return { id: G, name: 'Moonfall', iconURL: () => null, channels: { cache: new Map([channel(TEXT, 0, 'hall'), channel(FORUM, 15, 'directory'), channel(CAT, 4, 'OOC'), channel(LOG, 0, 'log')].map(c => [c.id, c])) },
    roles: { cache: new Map(roles.map(r => [r.id, { ...r, permissions: perms([]) }])) }, members: { me: { permissions: perms(meBits), roles: { highest: { position: top } } } } };
}
const db = new PGlite(), pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
const store = new GuildConfigStore(pool), optin = new OptinStore(pool), tickets = new TicketStore(pool);
await store.init(); await optin.init(); await tickets.init();
test.after(() => db.close());
const rebuilt = [], posts = [];
test.beforeEach(async () => { await pool.query('DELETE FROM ledger_guild_config'); await pool.query('DELETE FROM ledger_guild_config_audit'); store.cache.clear(); rebuilt.length = 0; posts.length = 0; });

let g = guild();
const posted = { id: '1570000000000000001', react: async e => posts.push(['react', e]) };
const client = { guilds: { fetch: async () => g }, channels: { fetch: async id => { const c = g.channels.cache.get(id); return c && { ...c, send: async p => { posts.push([id, p]); return posted; }, messages: { fetch: async m => { if (m !== posted.id) throw new Error('gone'); return posted; } } }; } } };
async function run(kind, customId, o = {}, ctx = {}) {
  const ix = fakeInteraction(kind, { customId, user: ADMIN, guildId: G, guild: g, client, member: { displayName: 'Admin', user: { id: ADMIN, username: 'admin' } }, memberPermissions: perms([P.ManageGuild]), ...o });
  await handleAdminPanel(ix, { store, optin, tickets, quests: false, live: true, memberEvents: true, onChange: async id => rebuilt.push(id), ...ctx });
  return ix;
}
const click = (id, o, ctx) => run('button', id, o, ctx), pick = (id, values, o, ctx) => run('menu', id, { values: [values].flat(), ...o }, ctx), submit = (id, fields, o, ctx) => run('form', id, { fields, ...o }, ctx);
const saved = async () => (await store.get(G)).settings;

test('servers that are off get only /ledger-admin; live ones lose the old setup commands', () => {
  checkCommand(adminCommand); assert.equal(adminCommand.default_member_permissions, String(P.ManageGuild)); assert.equal(adminCommand.options, undefined);
  assert.deepEqual(commandsFor({ mode: 'off', settings: { event_channel: TEXT }, quests: true }), [adminCommand]);
  const all = commandsFor({ mode: 'live', quests: true, settings: { event_channel: TEXT, weather_channel: TEXT, ticket_channel: TEXT, ticket_archive_channel: TEXT, quest_feedback_forum: FORUM } });
  assert.deepEqual(all.map(c => c.name).sort(), ['ledger', 'ledger-admin', 'ledger-event', 'ledger-staff', 'quest', 'scene', 'ticket', 'weather']);
  all.forEach(checkCommand);
});
test('only Administrators or Manage Server get in, on the command and every button, menu and form', async () => {
  assert.equal(canSetup({ memberPermissions: perms([P.Administrator]) }), true); assert.equal(canSetup({ memberPermissions: perms([P.ManageMessages]) }), false); assert.equal(canSetup({}), false);
  const no = { memberPermissions: perms([P.ManageMessages]) };
  const tries = [run('command', undefined, no), click('adm:page:staff', no), click('adm:live', no), click('adm:off', no), click('adm:clear:staff_roles', no), click('adm:type:display_name', no), click('adm:dmedit', no), click('adm:gedit:welcome', no), click('adm:tdel:help', no),
    pick('adm:add:staff_roles', MOD, no), pick('adm:put:log_channel', LOG, no), pick('adm:optdel', 'x|*', no), pick(`adm:optform:${TEXT}`, ADV, no), submit('adm:typed:display_name', { value: 'Hacked' }, no), submit('adm:dmsaved', { title: 'a', body: 'b' }, no),
    submit('adm:gsaved:welcome', { title: 'a', body: 'b', image: '' }, no), submit(`adm:optsaved:${TEXT}:${ADV}`, { text: 'x', emoji: '' }, no), submit('adm:tsaved:0', { name: 'x', emoji: '', description: '' }, no), submit(`adm:tposted:${TEXT}`, { text: '' }, no)];
  for (const ix of await Promise.all(tries)) { assert.match(ix.text(), /Only administrators or members with Manage Server/); assert.ok(!ix.log.some(([n]) => n === 'showModal')); }
  assert.deepEqual([await saved(), posts, rebuilt], [{}, [], []]);
});
test('the setup check names player roles that can\u2019t see the review channel', async () => {
  const APP = '1553525639661752390', w = guild(); w.roles.cache.set(APP, { id: APP, name: 'Applicant', position: 4 });
  const c = { mode: 'live', settings: { review_channel: TEXT, applicant_role: APP, adventurer_role: ADV } };
  assert.match(JSON.stringify(setupCheck(c, w, w.members.me)), /players keep access before and after approval/);
  w.channels.cache.set(TEXT, { ...channel(TEXT, 0, 'hall'), permissionsFor: who => perms(who.id === ADV ? ALL.filter(b => b !== P.ViewChannel) : ALL) });
  const bad = JSON.stringify(setupCheck(c, w, w.members.me));
  assert.match(bad, new RegExp(`<@&${ADV}> needs: View Channel\\.`)); assert.ok(!bad.includes(`<@&${APP}> needs`)); assert.ok(!bad.includes('players keep access'));
});
test('every setting is on exactly one page, and can be opened and cleared', async () => {
  for (const s of SETTINGS) assert.equal(Object.values(ADMIN_PAGES).filter(p => p.groups.includes(s.group)).length, 1, s.key);
  const ctx = { quests: true };
  for (const [id, p] of Object.entries(ADMIN_PAGES)) {
    const ix = await click(`adm:page:${id}`, {}, ctx), choices = parts(ix.last()).find(c => c.custom_id === 'adm:edit')?.options.map(o => o.value) ?? [];
    assert.deepEqual(choices, SETTINGS.filter(s => p.groups.includes(s.group)).map(s => s.key), id);
    assert.equal(parts(ix.last()).find(c => c.custom_id === 'adm:page').options.length, 10);
  }
  for (const s of SETTINGS) {
    const ix = await pick('adm:edit', s.key, {}, ctx), all = ids(ix.last());
    assert.ok(all.includes(`adm:clear:${s.key}`), s.key);
    assert.ok(all.some(i => [`adm:put:${s.key}`, `adm:add:${s.key}`, `adm:type:${s.key}`].includes(i) || /^adm:(dmedit|gedit)/.test(i)), s.key);
  }
});
test('quest settings only exist in quest servers', async () => {
  assert.ok(!JSON.stringify((await run('command')).last()).includes('Quest channels'));
  for (const ix of [await click('adm:page:quests'), await click('adm:edit:quest_channel'), await pick('adm:put:quest_channel', TEXT)]) assert.match(ix.text(), /isn\u2019t available in this server/);
  await pick('adm:put:quest_channel', TEXT, {}, { quests: true }); assert.equal((await saved()).quest_channel, TEXT);
});
test('channels and roles save with who changed them, and wrong kinds are refused', async () => {
  assert.match((await pick('adm:put:log_channel', LOG)).text(), /Staff log channel\*\* → <#1568748181104107580>.*Still needed to go live/);
  assert.match((await pick('adm:put:directory_forum', TEXT)).text(), /needs a forum/);
  assert.match((await pick('adm:put:log_channel', '1999999999999999999')).text(), /can\u2019t find that/);
  await pick('adm:put:adventurer_role', ADV);
  for (const bad of [G, BOT]) assert.match((await pick('adm:put:adventurer_role', bad)).text(), /not @everyone or a bot/);
  await pick('adm:add:staff_roles', [MOD]); await pick('adm:add:staff_roles', [MOD, ADV]);
  assert.match((await pick('adm:add:staff_roles', [BOT])).text(), /not @everyone or a bot/);
  await pick('adm:add:ap_excluded', [CAT, TEXT]); await pick('adm:drop:ap_excluded', [TEXT]);
  await pick('adm:add:hunting_channel', [TEXT, CAT]);
  assert.match((await pick('adm:add:mining_channel', [FORUM])).text(), /text channel or a category/);
  assert.deepEqual(await saved(), { log_channel: LOG, adventurer_role: ADV, staff_roles: [MOD, ADV], ap_excluded: [CAT], hunting_channel: [TEXT, CAT] });
  await pick('adm:drop:staff_roles', [MOD, ADV]); await click('adm:clear:hunting_channel'); await click('adm:clear:adventurer_role');
  assert.deepEqual(await saved(), { log_channel: LOG, ap_excluded: [CAT] });
  assert.match((await pick('adm:put:staff_roles', MOD)).text(), /can\u2019t be changed that way/);
  const history = await store.history(G, 50); assert.ok(history.length === 10 && history.every(h => h.changed_by === ADMIN)); assert.equal(rebuilt.length, 10);
});
test('text, numbers and choices: checked, prefilled, and reset to default', async () => {
  const f = (await click('adm:type:rpxp_per_word')).last(); checkForm(f); assert.equal(f.components[0].components[0].value, '0.08');
  for (const s of SETTINGS.filter(x => ['text', 'number'].includes(x.type))) { const ix = await click(`adm:type:${s.key}`, {}, { quests: true }); assert.equal(ix.log[0][0], 'showModal'); checkForm(ix.last()); }
  await submit('adm:typed:rpxp_per_word', { value: '0.1' }); await submit('adm:typed:scene_turn_hours', { value: '12' }); await pick('adm:put:ticket_cleanup', 'delete'); await submit('adm:typed:display_name', { value: 'Moonfall Keep' });
  assert.deepEqual(await saved(), { rpxp_per_word: 0.1, scene_turn_hours: 12, ticket_cleanup: 'delete', display_name: 'Moonfall Keep' });
  assert.match((await submit('adm:typed:rpxp_per_word', { value: 'lots' })).text(), /must be a number.*What you wrote.*lots/s);
  assert.match((await pick('adm:put:rpxp_claim_anytime', 'maybe')).text(), /must be one of/);
  assert.match((await submit('adm:typed:directory_template_url', { value: 'https://example.com' })).text(), /Discord message or channel link/);
  assert.match((await submit('adm:typed:event_timezone', { value: 'Mars' })).text(), /must be a time zone/);
  await submit('adm:typed:event_timezone', { value: 'america/new_york' }); assert.equal((await saved()).event_timezone, 'America/New_York');
  assert.match((await click('adm:clear:rpxp_per_word')).text(), /back to its default \(0\.08\)/); assert.equal((await saved()).rpxp_per_word, undefined);
});
test('going live needs the required settings; turning off asks first', async () => {
  let ix = await run('command'); assert.deepEqual(ix.log[0], ['deferReply', { flags: 64 }]);
  assert.match(ix.text(), /Missing.*Review ping role.*Staff log channel.*Character review channel/s); assert.equal(parts(ix.last()).find(c => c.custom_id === 'adm:live').disabled, true);
  assert.match((await click('adm:live')).text(), /Set these first: Review ping role, Staff log channel, Character review channel/); assert.deepEqual(rebuilt, []);
  await store.update(G, { log_channel: LOG, review_channel: TEXT, review_ping_role: MOD }, 'u');
  assert.match((await click('adm:live', {}, { quests: true })).text(), /Quest test channel/);
  assert.match((await click('adm:live')).text(), /The Ledger is live/); assert.deepEqual(rebuilt, [G]);
  assert.match((await click('adm:offask')).text(), /Turn the Ledger off\?/); assert.equal((await store.get(G)).mode, 'live');
  await click('adm:off'); assert.equal((await store.get(G)).mode, 'off');
  assert.equal((await store.history(G, 50)).filter(h => h.setting === 'mode').length, 2);
});
test('a single hunting channel saved long ago becomes a list on startup', async () => {
  await pool.query('INSERT INTO ledger_guild_config (guild_id,settings) VALUES ($1,$2)', [G, JSON.stringify({ hunting_channel: TEXT, mining_channel: LOG })]);
  await store.init(); store.cache.clear();
  await pick('adm:add:hunting_channel', [CAT]); assert.deepEqual(await saved(), { hunting_channel: [TEXT, CAT], mining_channel: [LOG] });
});
test('statuses and the permission check name what\u2019s wrong', async () => {
  await store.update(G, { log_channel: LOG, review_channel: TEXT, review_ping_role: MOD, adventurer_role: ADV, ap_excluded: [CAT, '1999999999999999999'] }, 'u');
  const c = await store.get(G), all = p => JSON.stringify(p.embeds);
  assert.match((await click('adm:page:ap')).text(), /⚠️ \*\*No-AP channels\*\*: 2 channels\/categories \(1 no longer exist\)/);
  assert.match((await click('adm:edit:ap_excluded')).text(), /no longer exists/);
  const w = guild(); w.channels.cache.set(LOG, channel(LOG, 0, 'log', [P.ViewChannel]));
  assert.match(settingStatus(SETTING.log_channel, LOG, w, w.members.me), /⚠️ .*Ledger needs Send Messages, Embed Links/);
  assert.match(settingStatus(SETTING.directory_forum, TEXT, w, w.members.me), /wrong kind of channel/);
  assert.match(all(setupCheck(c, guild(), guild().members.me)), /1 thing to fix/);
  const weak = guild({ meBits: [P.ViewChannel, P.SendMessages, P.EmbedLinks], top: 3 }), bad = all(setupCheck(c, weak, weak.members.me));
  assert.match(bad, /Manage Webhooks/); assert.match(bad, /Manage Roles/); assert.match(bad, /above\*\* <@&1553524532873134210>/);
});
test('approval DM: edit, preview and reset', async () => {
  const f = await click('adm:dmedit'); assert.equal(f.log[0][0], 'showModal'); assert.equal(f.last().custom_id, 'adm:dmsaved'); checkForm(f.last());
  const ix = await submit('adm:dmsaved', { title: 'Hail {character}', body: 'Line one\r\n\r\nWelcome to {server}' });
  assert.deepEqual((await saved()).approval_dm, { title: 'Hail {character}', body: 'Line one\n\nWelcome to {server}' });
  assert.equal(ix.last().embeds[1].title, 'Hail Lira Moonclaw'); assert.match(ix.last().embeds[1].description, /Welcome to Moonfall/);
  assert.match((await submit('adm:dmsaved', { title: 'T', body: 'x'.repeat(4001) })).text(), /too long.*What you wrote/s);
  assert.equal((await click('adm:look:approval_dm')).last().embeds[1].title, 'Hail Lira Moonclaw');
  await click('adm:clear:approval_dm'); assert.equal((await saved()).approval_dm, undefined);
  assert.equal((await store.history(G)).length, 2, 'the old wording stays in the history');
});
test('welcome and goodbye: channel, edit, preview, turn off and reset; turning off keeps the wording', async () => {
  assert.match((await pick('adm:edit', 'welcome_message')).text(), /It\u2019s \*\*off\*\*/);
  await pick('adm:put:goodbye_channel', TEXT); checkForm((await click('adm:gedit:goodbye')).last()); checkForm((await click('adm:gedit:welcome')).last());
  assert.match((await submit('adm:gsaved:goodbye', { body: 'Farewell {username}' })).text(), /once the Ledger is live.*Farewell admin/s);
  assert.match((await click('adm:look:goodbye_message')).text(), /Farewell admin/);
  assert.ok(labels((await click('adm:edit:goodbye_channel')).last()).includes('Turn off'));
  await click('adm:clear:goodbye_channel'); assert.deepEqual(await saved(), { goodbye_message: { body: 'Farewell {username}' } });
  await click('adm:clear:goodbye_message'); assert.deepEqual(await saved(), {});
  assert.match((await submit('adm:gsaved:constructor', { body: 'x' })).text(), /out of date/);
  await pick('adm:put:welcome_channel', TEXT); assert.match((await click('adm:edit:welcome_message', {}, { memberEvents: false })).text(), /Server Members Intent/);
});
test('opt-in posts: post, attach, list by page and remove', async () => {
  assert.match((await click('adm:optnew', {}, { live: false })).text(), /Turn the Ledger on first/);
  assert.match((await pick('adm:optrole', TEXT)).text(), /Posting in <#1566205495742570686>/);
  const f = await pick(`adm:optform:${TEXT}`, ADV); assert.equal(f.log[0][0], 'showModal'); assert.equal(f.last().custom_id, `adm:optsaved:${TEXT}:${ADV}`); checkForm(f.last());
  g.roles.cache.get(MOD).permissions = perms([P.BanMembers]);
  assert.match((await pick(`adm:optform:${TEXT}`, MOD)).text(), /staff powers/); assert.match((await submit(`adm:optsaved:${TEXT}:${MOD}`, { text: 'x', emoji: '' })).text(), /staff powers/); assert.deepEqual(posts, []);
  g = guild();
  assert.match((await submit(`adm:optsaved:${TEXT}:${ADV}`, { text: 'React!', emoji: '🔞' })).text(), /Opt-in ready/);
  assert.deepEqual(posts, [[TEXT, { content: 'React!', allowedMentions: { parse: [] } }], ['react', '🔞']]);
  assert.match((await submit(`adm:optsaved:0:${ADV}`, { link: `https://discord.com/channels/${G}/${TEXT}/${posted.id}`, emoji: '' })).text(), /any emoji/);
  assert.match((await submit(`adm:optsaved:0:${ADV}`, { link: 'nope', emoji: '' })).text(), /Paste a message link.*nope/s);
  assert.equal((await optin.list(G)).length, 2);
  for (let i = 0; i < 40; i++) await optin.add({ guildId: G, channelId: TEXT, messageId: `15800000000000000${10 + i}`, emoji: { key: '1570000000000000009', label: '<:under:1570000000000000009>' }, roleId: ADV, by: ADMIN });
  const last = await click('adm:opt:1'); assert.match(last.text(), /Page 2 of 2/); assert.match(last.text(), /:under: → @Adventurer in #hall/);
  await pick('adm:optdel', [`${posted.id}|🔞`, `${posted.id}|*`]); assert.equal((await optin.rules(G, posted.id)).length, 0); assert.equal((await optin.list(G)).length, 40);
});
test('ticket types and the panel', async () => {
  assert.match((await click('adm:tix')).text(), /General help/);
  assert.match((await click('adm:tdel:help')).text(), /already removed/);
  assert.equal((await click('adm:tform:-:0')).last().custom_id, 'adm:tsaved:0'); assert.match((await pick('adm:tform:-', BOT)).text(), /not @everyone or a bot/);
  await submit(`adm:tsaved:${MOD}`, { name: 'Harassment report', emoji: '🚨', description: 'Private' }); await submit('adm:tsaved:0', { name: 'Suggestion', emoji: '', description: '' });
  assert.match((await submit('adm:tsaved:0', { name: 'Bad', emoji: 'words', description: '' })).text(), /one emoji/);
  assert.deepEqual((await tickets.types(G)).map(t => [t.type_key, t.ping_role]), [['harassment-report', MOD], ['suggestion', null]]);
  assert.match((await pick('adm:ttype', 'harassment-report')).text(), /Edit details/);
  const f = (await click('adm:tkeep:harassment-report')).last(); checkForm(f); assert.equal(f.custom_id, `adm:tsaved:${MOD}`); assert.equal(f.components[0].components[0].value, 'Harassment report');
  await submit(`adm:tposted:${TEXT}`, { text: '' }); assert.equal(posts[0][0], TEXT); assert.match(JSON.stringify(posts[0][1].components), /ticket:new:suggestion/);
  assert.match((await submit(`adm:tposted:${TEXT}`, { text: '' }, {}, { live: false })).text(), /Turn the Ledger on first/);
  await click('adm:tdel:suggestion'); assert.equal((await tickets.types(G)).length, 1);
});
test('full lists page, and every page fits even with everything set', async () => {
  const many = Array.from({ length: 50 }, (_, i) => String(1600000000000000000n + BigInt(i)));
  await store.update(G, { ap_excluded: many, hunting_channel: many, mining_channel: many, staff_roles: many, event_host_roles: many }, 'u');
  for (const id of Object.keys(ADMIN_PAGES)) await click(`adm:page:${id}`, {}, { quests: true });
  const ix = await click('adm:list:ap_excluded:1'); assert.match(ix.text(), /Page 2 of 2/); assert.equal(parts(ix.last()).find(c => c.custom_id === 'adm:drop:ap_excluded').options.length, 25);
  assert.match((await pick('adm:add:ap_excluded', [TEXT])).text(), /at most 50/);
});
