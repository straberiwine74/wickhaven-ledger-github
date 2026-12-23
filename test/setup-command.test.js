import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PermissionFlagsBits as P } from 'discord.js';
import { GuildConfigStore } from '../src/guild-settings.js';
import { setupCommand, handleSetup, saveApprovalForm, setupView, setupCheck, canSetup, settingStatus } from '../src/setup-command.js';
import { SETTING } from '../src/guild-settings.js';

const G = '1566203164464513104', TEXT = '1566205495742570686', FORUM = '1566463751274758184', CAT = '1566204441198203080', LOG = '1568748181104107580';
const MOD = '1553523287412449310', ADV = '1553524532873134210', ADMIN_USER = '1111111111111111111';
// Like Discord's permissions: accepts a flag or a flag name.
const perms = bits => ({ has: b => bits.includes(typeof b === 'string' ? P[b] : b) });
const ALL = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.ManageWebhooks, P.ManageRoles, P.CreatePrivateThreads, P.SendMessagesInThreads, P.ManageThreads, P.ReadMessageHistory, P.MentionEveryone];
const channel = (id, type, bits = ALL) => ({ id, type, permissionsFor: () => perms(bits) });
function guild({ meBits = ALL, top = 50 } = {}) {
  const channels = new Map([[TEXT, channel(TEXT, 0)], [FORUM, channel(FORUM, 15)], [CAT, channel(CAT, 4)], [LOG, channel(LOG, 0)]]);
  const roles = new Map([[MOD, { id: MOD, position: 10, mentionable: true }], [ADV, { id: ADV, position: 5 }]]);
  return { id: G, name: 'Moonfall', channels: { cache: channels }, roles: { cache: roles }, members: { me: { permissions: perms(meBits), roles: { highest: { position: top } } } } };
}
async function setup() {
  const db = new PGlite();
  const pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
  const store = new GuildConfigStore(pool); await store.init();
  return store;
}
// A fake slash command interaction.
function ix(sub, opts = {}, { admin = true, g = guild() } = {}) {
  return {
    guildId: G, guild: g, user: { id: ADMIN_USER },
    memberPermissions: perms(admin ? [P.ManageGuild] : []),
    options: {
      getSubcommand: () => sub,
      getString: k => opts[k] ?? null,
      getChannel: k => opts[k] ?? null,
      getRole: k => opts[k] ?? null
    }
  };
}
const text = payload => JSON.stringify(payload.embeds);

test('only Administrators or Manage Server can use setup; the command is hidden from others by default', async () => {
  const store = await setup();
  assert.equal(canSetup({ memberPermissions: perms([P.Administrator]) }), true);
  assert.equal(canSetup({ memberPermissions: perms([P.ManageGuild]) }), true);
  assert.equal(canSetup({ memberPermissions: perms([P.ManageMessages]) }), false);
  await assert.rejects(handleSetup(ix('view', {}, { admin: false }), { store }), /Only administrators or members with Manage Server/);
  assert.equal(setupCommand().default_member_permissions, String(P.ManageGuild));
});

test('quest settings only appear in quest servers', () => {
  const names = cmd => cmd.options.find(o => o.name === 'channel').options[0].choices.map(c => c.value);
  assert.ok(!names(setupCommand()).includes('quest_channel'));
  assert.ok(names(setupCommand({ quests: true })).includes('quest_channel'));
  for (const sub of setupCommand({ quests: true }).options) for (const o of sub.options ?? []) if (o.choices) assert.ok(o.choices.length <= 25, `${sub.name} has too many choices`);
});

test('RP XP settings save through rewards and reset to their defaults', async () => {
  const store = await setup();
  let r = await handleSetup(ix('rewards', { setting: 'rpxp_per_word', value: '0.1' }), { store });
  assert.match(text(r), /RP XP per word\*\* → 0\.1/);
  assert.equal((await store.get(G)).settings.rpxp_per_word, 0.1);
  await assert.rejects(handleSetup(ix('rewards', { setting: 'rpxp_claim_anytime', value: 'maybe' }), { store }), /must be one of/);
  await assert.rejects(handleSetup(ix('rewards', { setting: 'log_channel', value: '1' }), { store }), /isn\u2019t an RP XP setting/);
  r = await handleSetup(ix('rewards', { setting: 'rpxp_per_word', value: 'default' }), { store });
  assert.match(text(r), /back to its default \(0\.08\)/);
  assert.equal((await store.get(G)).settings.rpxp_per_word, undefined);
});

test('scene and ticket options save through option, not rewards', async () => {
  const store = await setup();
  let r = await handleSetup(ix('option', { setting: 'scene_turn_hours', value: '12' }), { store });
  assert.match(text(r), /Scene turn reminder \(hours\)\*\* → 12/);
  r = await handleSetup(ix('option', { setting: 'ticket_cleanup', value: 'delete' }), { store });
  assert.equal((await store.get(G)).settings.ticket_cleanup, 'delete');
  await assert.rejects(handleSetup(ix('option', { setting: 'rpxp_per_word', value: '1' }), { store }), /isn\u2019t a scene, alert, ticket or weather option/);
  await assert.rejects(handleSetup(ix('rewards', { setting: 'scene_stale_days', value: '1' }), { store }), /isn\u2019t an RP XP setting/);
  r = await handleSetup(ix('option', { setting: 'scene_turn_hours', value: 'default' }), { store });
  assert.match(text(r), /back to its default \(24\)/);
});

test('channels, roles, staff, no-AP list, text and clear save with who changed them', async () => {
  const store = await setup();
  let r = await handleSetup(ix('channel', { setting: 'log_channel', channel: { id: LOG, type: 0 } }), { store });
  assert.match(text(r), /Staff log channel\*\* → <#1568748181104107580>/);
  assert.match(text(r), /Still needed to go live/);
  await assert.rejects(handleSetup(ix('channel', { setting: 'directory_forum', channel: { id: TEXT, type: 0 } }), { store }), /needs a forum/);
  await assert.rejects(handleSetup(ix('channel', { setting: 'quest_channel', channel: { id: TEXT, type: 0 } }), { store }), /isn’t available in this server/);
  await handleSetup(ix('role', { setting: 'adventurer_role', role: { id: ADV } }), { store });
  await assert.rejects(handleSetup(ix('role', { setting: 'adventurer_role', role: { id: G } }), { store }), /not @everyone/);
  await handleSetup(ix('staff-add', { role: { id: MOD } }), { store });
  await handleSetup(ix('staff-add', { role: { id: MOD } }), { store });
  await handleSetup(ix('exclude-add', { channel: { id: CAT, type: 4 } }), { store });
  r = await handleSetup(ix('exclude-add', { channel: { id: TEXT, type: 0 } }), { store });
  assert.match(text(r), /No-AP entries: 2/);
  await handleSetup(ix('exclude-remove', { channel: { id: TEXT, type: 0 } }), { store });
  await handleSetup(ix('text', { setting: 'display_name', value: 'Moonfall Keep' }), { store });
  await assert.rejects(handleSetup(ix('text', { setting: 'directory_template_url', value: 'https://example.com' }), { store }), /Discord message or channel link/);
  let c = await store.get(G);
  assert.deepEqual(c.settings, { log_channel: LOG, adventurer_role: ADV, staff_roles: [MOD], ap_excluded: [CAT], display_name: 'Moonfall Keep' });
  await handleSetup(ix('staff-remove', { role: { id: MOD } }), { store });
  await handleSetup(ix('clear', { setting: 'display_name' }), { store });
  c = await store.get(G);
  assert.equal(c.settings.staff_roles, undefined); assert.equal(c.settings.display_name, undefined);
  assert.ok((await store.history(G, 50)).every(h => h.changed_by === ADMIN_USER));
});

test('gathering-add and gathering-remove manage several hunting and mining channels', async () => {
  const store = await setup();
  await handleSetup(ix('gathering-add', { kind: 'hunting', channel: { id: TEXT, type: 0 } }), { store });
  let r = await handleSetup(ix('gathering-add', { kind: 'hunting', channel: { id: CAT, type: 4 } }), { store });
  assert.match(text(r), /every channel in that category/);
  assert.match(text(r), /Hunting channels: <#1566205495742570686>, <#1566204441198203080>/);
  await handleSetup(ix('gathering-add', { kind: 'hunting', channel: { id: TEXT, type: 0 } }), { store });
  await handleSetup(ix('gathering-add', { kind: 'mining', channel: { id: LOG, type: 0 } }), { store });
  await assert.rejects(handleSetup(ix('gathering-add', { kind: 'mining', channel: { id: FORUM, type: 15 } }), { store }), /text channel or a category/);
  let c = await store.get(G);
  assert.deepEqual([c.settings.hunting_channel, c.settings.mining_channel], [[TEXT, CAT], [LOG]]);
  const v = text(setupView(c, guild(), guild().members.me));
  assert.match(v, /✅ \*\*Hunting channels\*\*: <#1566205495742570686>, <#1566204441198203080> \(category\)/);
  await assert.rejects(handleSetup(ix('gathering-remove', { kind: 'mining', channel: { id: TEXT, type: 0 } }), { store }), /isn’t in Mining channels/);
  await handleSetup(ix('gathering-remove', { kind: 'hunting', channel: { id: TEXT, type: 0 } }), { store });
  r = await handleSetup(ix('gathering-remove', { kind: 'mining', channel: { id: LOG, type: 0 } }), { store });
  assert.match(text(r), /none \(mining AP is off\)/);
  c = await store.get(G);
  assert.deepEqual([c.settings.hunting_channel, c.settings.mining_channel], [[CAT], undefined]);
});

test('a single hunting channel saved before the change becomes a list on startup', async () => {
  const store = await setup();
  await store.pool.query(`INSERT INTO ledger_guild_config (guild_id,settings) VALUES ($1,$2)`, [G, JSON.stringify({ hunting_channel: TEXT, mining_channel: LOG })]);
  await store.init();
  store.cache.clear();
  const c = await store.get(G);
  assert.deepEqual([c.settings.hunting_channel, c.settings.mining_channel], [[TEXT], [LOG]]);
  await handleSetup(ix('gathering-add', { kind: 'hunting', channel: { id: CAT, type: 4 } }), { store });
  assert.deepEqual((await store.get(G)).settings.hunting_channel, [TEXT, CAT]);
});

test('going live is refused until required settings are set, then the server rebuilds', async () => {
  const store = await setup();
  const rebuilt = [];
  const onChange = async g => rebuilt.push(g);
  await assert.rejects(handleSetup(ix('mode', { value: 'live' }), { store, onChange }), /Can’t switch to live. Set these first: Review ping role, Staff log channel, Character review channel/);
  assert.deepEqual(rebuilt, []);
  for (const [setting, ch] of [['log_channel', LOG], ['review_channel', TEXT]]) await handleSetup(ix('channel', { setting, channel: { id: ch, type: 0 } }), { store, onChange });
  await handleSetup(ix('role', { setting: 'review_ping_role', role: { id: MOD } }), { store, onChange });
  const r = await handleSetup(ix('mode', { value: 'live' }), { store, onChange });
  assert.match(text(r), /The Ledger is live/);
  assert.equal((await store.get(G)).mode, 'live');
  assert.equal(rebuilt.length, 4);
  await assert.rejects(handleSetup(ix('mode', { value: 'live' }), { store, quests: true }), /Quest test channel/);
});

test('view shows each setting’s status and what is left; check names permission problems', async () => {
  const store = await setup();
  await store.update(G, { log_channel: LOG, review_channel: TEXT, review_ping_role: MOD, adventurer_role: ADV, ap_excluded: [CAT, '1999999999999999999'] }, 'u');
  let v = text(setupView(await store.get(G), guild(), guild().members.me));
  assert.match(v, /Off\.\*\* Everything required is set/);
  assert.match(v, /✅ \*\*Staff log channel\*\*: <#1568748181104107580>/);
  assert.match(v, /⚠️ \*\*No-AP channels\*\*: 2 channels\/categories \(1 no longer exist\)/);
  assert.match(v, /➖ \*\*Hunting channels\*\*: not set/);
  assert.ok(!v.includes('Quest channel'), 'no quest settings outside quest servers');
  assert.match(text(setupView({ mode: 'off', settings: {} }, guild(), null)), /❌ \*\*Character review channel\*\*: not set/);
  // Wrong channel type and missing send permission are flagged.
  const g = guild(); g.channels.cache.set(LOG, channel(LOG, 0, [P.ViewChannel]));
  assert.match(settingStatus(SETTING.log_channel, LOG, g, g.members.me), /⚠️ .*Ledger needs Send Messages, Embed Links/);
  assert.match(settingStatus(SETTING.directory_forum, TEXT, g, g.members.me), /wrong kind of channel/);
  const ok = text(setupCheck(await store.get(G), guild(), guild().members.me));
  assert.match(ok, /1 thing to fix/); // the deleted no-AP channel
  const bad = text(setupCheck(await store.get(G), guild({ meBits: [P.ViewChannel, P.SendMessages, P.EmbedLinks], top: 3 }), guild({ meBits: [P.ViewChannel, P.SendMessages, P.EmbedLinks], top: 3 }).members.me));
  assert.match(bad, /Manage Webhooks/); assert.match(bad, /Manage Roles/); assert.match(bad, /above\*\* <@&1553524532873134210>/);
});

test('approval DM: saved from the form, previewed, reset, and admins only', async () => {
  const store = await setup(), rebuilt = [];
  const client = { guilds: { fetch: async () => guild() } };
  const form = (body, admin = true) => ({ ...ix('x', {}, { admin }), client, fields: { getTextInputValue: k => k === 'title' ? 'Hail {character}' : body } });
  await assert.rejects(saveApprovalForm(form('hi', false), { store }), /Only administrators/);
  let r = await saveApprovalForm(form('Line one\r\n\r\nWelcome to {server}'), { store, onChange: async g => rebuilt.push(g) });
  assert.deepEqual((await store.get(G)).settings.approval_dm, { title: 'Hail {character}', body: 'Line one\n\nWelcome to {server}' });
  assert.deepEqual(rebuilt, [G]);
  assert.equal(r.embeds[1].title, 'Hail Lira Moonclaw'); assert.match(r.embeds[1].description, /Welcome to Moonfall/);
  assert.match(text(setupView(await store.get(G), guild(), guild().members.me)), /Approval DM\*\*: custom message/);
  await assert.rejects(saveApprovalForm(form('x'.repeat(4001)), { store }), /too long/);
  r = await handleSetup({ ...ix('approval-dm', { action: 'preview' }), client }, { store });
  assert.equal(r.embeds[1].title, 'Hail Lira Moonclaw');
  await handleSetup({ ...ix('approval-dm', { action: 'reset' }), client }, { store });
  assert.equal((await store.get(G)).settings.approval_dm, undefined);
  assert.equal((await store.history(G)).length, 2, 'the old wording stays in the history');
});
