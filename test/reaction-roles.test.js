import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { PermissionFlagsBits as P } from 'discord.js';
import { parseEmoji, reactionKey, messageLinkParts, roleProblem, rolesFor, OptinStore, handleReaction, handleOptin, ANY } from '../src/reaction-roles.js';

const G = '1566203164464513104', CH = '1566205495742570686', MSG = '1570000000000000001', NSFW = '1570000000000000002', ERP = '1570000000000000003', U = '1111111111111111111';
const perms = bits => ({ has: b => bits.includes(b) });
async function setup() {
  const db = new PGlite();
  const pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
  const store = new OptinStore(pool); await store.init();
  return { db, store };
}

test('emoji, links and roles are checked', () => {
  assert.equal(parseEmoji('').key, ANY);
  assert.equal(parseEmoji('any').key, ANY);
  assert.equal(parseEmoji('🔞').key, '🔞');
  assert.equal(parseEmoji('⛔️').key, reactionKey({ name: '⛔' }));
  assert.equal(parseEmoji('<:underage:1570000000000000009>').key, '1570000000000000009');
  assert.equal(reactionKey({ id: '1570000000000000009', name: 'underage' }), '1570000000000000009');
  assert.throws(() => parseEmoji(':underage:'), /one emoji/);
  assert.throws(() => parseEmoji('hello'), /one emoji/);
  assert.deepEqual(messageLinkParts(`https://discord.com/channels/${G}/${CH}/${MSG}`, G), { channelId: CH, messageId: MSG });
  assert.throws(() => messageLinkParts(`https://discord.com/channels/1999999999999999999/${CH}/${MSG}`, G), /different server/);
  assert.throws(() => messageLinkParts('nope', G), /message link/);
  const guild = { id: G, members: { me: { permissions: perms([P.ManageRoles]), roles: { highest: { position: 10 } } } } };
  assert.equal(roleProblem({ id: NSFW, position: 5, permissions: perms([]) }, guild), null);
  assert.match(roleProblem({ id: G, position: 0, permissions: perms([]) }, guild), /@everyone/);
  assert.match(roleProblem({ id: NSFW, position: 5, permissions: perms([P.Administrator]) }, guild), /staff powers/);
  assert.match(roleProblem({ id: NSFW, position: 12, permissions: perms([]) }, guild), /above/);
  assert.match(roleProblem({ id: NSFW, position: 5, managed: true, permissions: perms([]) }, guild), /bot or integration/);
  assert.deepEqual(rolesFor([{ emoji: '🔞', role_id: NSFW }, { emoji: '⛔', role_id: ERP }], '⛔'), [ERP]);
  assert.deepEqual(rolesFor([{ emoji: ANY, role_id: NSFW }], 'anything'), [NSFW]);
});

// A fake member, message and reaction.
function world(rules) {
  const roles = new Set();
  const reports = [];
  const member = { roles: { cache: { has: id => roles.has(id) }, add: async id => roles.add(id), remove: async id => roles.delete(id) } };
  const reactions = new Map();
  const msg = { id: MSG, channelId: CH, guild: { id: G, name: 'Kemsira', members: { fetch: async () => member } }, reactions: { cache: reactions } };
  const reaction = (name, users = []) => { const r = { emoji: { name }, message: msg, users: { fetch: async () => { const m = new Map(users.map(u => [u, {}])); m.lastKey = () => users.at(-1); return m; } } }; reactions.set(name, r); return r; };
  return { roles, reports, msg, reaction, report: p => { reports.push(p); return Promise.resolve(); } };
}

test('reacting gives the role, un-reacting takes it back, and each change is recorded', async () => {
  const { db, store } = await setup();
  try {
    await store.add({ guildId: G, channelId: CH, messageId: MSG, emoji: parseEmoji('🔞'), roleId: NSFW, by: U });
    await store.add({ guildId: G, channelId: CH, messageId: MSG, emoji: parseEmoji('⛔'), roleId: ERP, by: U });
    const w = world();
    const user = { id: U, bot: false };
    await handleReaction(w.reaction('🔞'), user, true, store, w.report);
    assert.ok(w.roles.has(NSFW)); assert.ok(!w.roles.has(ERP));
    await handleReaction(w.reaction('😀'), user, true, store, w.report);
    assert.equal(w.roles.size, 1);
    await handleReaction(w.reaction('⛔️'), user, true, store, w.report);
    assert.ok(w.roles.has(ERP));
    await handleReaction(w.reaction('🔞'), user, false, store, w.report);
    assert.ok(!w.roles.has(NSFW)); assert.ok(w.roles.has(ERP));
    await handleReaction(w.reaction('🔞'), { id: '2222222222222222222', bot: true }, true, store, w.report);
    assert.equal(w.reports.length, 3);
    assert.equal(w.reports[0].embeds[0].title, '📌 Opted in');
    const events = (await db.query('SELECT action FROM ledger_reaction_role_events ORDER BY created_at')).rows.map(r => r.action);
    assert.deepEqual(events, ['added', 'added', 'removed']);
    assert.equal((await store.list(G)).length, 2);
    assert.equal(await store.remove({ guildId: G, messageId: MSG, emoji: parseEmoji('⛔') }), 1);
    assert.equal((await store.rules(G, MSG)).length, 1);
  } finally { await db.close(); }
});

test('with any-reaction rules, the role stays while another reaction still earns it', async () => {
  const { db, store } = await setup();
  try {
    await store.add({ guildId: G, channelId: CH, messageId: MSG, emoji: parseEmoji(''), roleId: NSFW, by: U });
    const w = world();
    const user = { id: U, bot: false };
    await handleReaction(w.reaction('👍'), user, true, store, w.report);
    w.reaction('❤️', [U]);
    await handleReaction(w.reaction('👍'), user, false, store, w.report);
    assert.ok(w.roles.has(NSFW));
    w.reactions = null; w.msg.reactions.cache.delete('❤️');
    await handleReaction(w.reaction('👍'), user, false, store, w.report);
    assert.ok(!w.roles.has(NSFW));
  } finally { await db.close(); }
});

test('only server admins can set up opt-ins', async () => {
  const { db, store } = await setup();
  try {
    const ix = { user: { id: U }, guild: { id: G }, memberPermissions: perms([]), options: { getSubcommand: () => 'list' } };
    await assert.rejects(handleOptin(ix, store, G), /Manage Server/);
    const ok = await handleOptin({ ...ix, memberPermissions: perms([P.ManageGuild]) }, store, G);
    assert.match(ok.embeds[0].description, /None yet/);
  } finally { await db.close(); }
});
