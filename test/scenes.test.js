import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { SceneStore, sceneState, runSceneReminders, namesMatch, characterKey, handleScene, sceneCommand, reminderCard } from '../src/scenes.js';

const G = '1566203164464513104', CH = '1570000000000000100', CH2 = '1570000000000000101';
const A = '1111111111111111111', B = '2222222222222222222', C = '3333333333333333333';
const H = 3600000, D = 24 * H, T0 = Date.parse('2026-12-01T12:00:00Z');
async function setup() {
  const db = new PGlite();
  const pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
  const store = new SceneStore(pool); await store.init();
  return store;
}

test('names match exactly or by first name', () => {
  assert.equal(characterKey('  Waeren   Faelax '), 'waeren faelax');
  assert.ok(namesMatch('Waeren Faelax', 'waeren'));
  assert.ok(namesMatch('Lira', 'Lira Moonclaw'));
  assert.ok(!namesMatch('Lir', 'Lira Moonclaw'));
  assert.ok(!namesMatch('', 'Lira'));
});

test('joining starts a scene, posts move the turn, leaving ends an empty scene', async () => {
  const store = await setup();
  let r = await store.join({ guildId: G, channelId: CH, title: 'tavern-thread', playerId: A, characterName: 'Lira Moonclaw', now: T0 });
  assert.ok(r.created);
  assert.ok(store.isActiveChannel(CH));
  r = await store.join({ guildId: G, channelId: CH, playerId: B, characterName: 'Waeren Faelax', now: T0 });
  assert.ok(!r.created);
  assert.ok((await store.join({ guildId: G, channelId: CH, playerId: B, characterName: 'waeren faelax', now: T0 })).already);
  await assert.rejects(store.join({ guildId: G, channelId: CH, playerId: C, characterName: 'Lira Moonclaw', now: T0 }), /Someone else/);

  // Non-members don't count.
  assert.equal(await store.recordPost({ guildId: G, channelId: CH, playerId: C, messageId: '1', time: T0 + H }), false);
  // A posts; it's B's turn.
  assert.ok(await store.recordPost({ guildId: G, channelId: CH, playerId: A, messageId: '1570000000000000200', time: T0 + H }));
  let scene = await store.inChannel(G, CH);
  let st = sceneState(scene, T0 + 2 * H);
  assert.deepEqual(st.map(s => [s.playerId, s.isTurn]), [[A, false], [B, true]]);
  // B posts by Tupper name only (short name); now A's turn.
  assert.ok(await store.recordByName({ guildId: G, channelId: CH, name: 'Waeren', messageId: '1570000000000000201', time: T0 + 3 * H }));
  // An older post arriving late doesn't take the turn back.
  await store.recordPost({ guildId: G, channelId: CH, playerId: A, messageId: 'old', time: T0 + 2 * H });
  scene = await store.inChannel(G, CH);
  assert.equal(scene.last_post_player, B);
  assert.equal(scene.last_message_id, '1570000000000000201');
  st = sceneState(scene, T0 + 4 * H);
  assert.deepEqual(st.map(s => [s.playerId, s.isTurn]), [[A, true], [B, false]]);

  assert.equal((await store.forPlayer(G, A)).length, 1);
  r = await store.leave({ guildId: G, channelId: CH, playerId: A });
  assert.deepEqual(r.removed, ['Lira Moonclaw']);
  assert.ok(!r.ended);
  await assert.rejects(store.leave({ guildId: G, channelId: CH, playerId: A }), /don’t have a character/);
  r = await store.leave({ guildId: G, channelId: CH, playerId: B, characterName: 'Waeren Faelax' });
  assert.ok(r.ended);
  assert.ok(!store.isActiveChannel(CH));
  assert.equal(await store.inChannel(G, CH), null);
});

test('turn and quiet reminders fire once, respect mute, and batch per player', async () => {
  const store = await setup();
  await store.join({ guildId: G, channelId: CH, title: 'Tavern', playerId: A, characterName: 'Lira', now: T0 });
  await store.join({ guildId: G, channelId: CH, playerId: B, characterName: 'Waeren', now: T0 });
  await store.join({ guildId: G, channelId: CH2, title: 'Docks', playerId: A, characterName: 'Sabine', now: T0 });
  await store.join({ guildId: G, channelId: CH2, playerId: C, characterName: 'Kale', now: T0 });
  await store.recordPost({ guildId: G, channelId: CH, playerId: A, messageId: '1570000000000000300', time: T0 + H });
  await store.recordPost({ guildId: G, channelId: CH2, playerId: C, messageId: '1570000000000000301', time: T0 + H });
  const settings = {};
  const sent = [];
  const send = async (id, p) => sent.push([id, p]);
  // Too soon for a turn reminder (default 24 h).
  await runSceneReminders({ guildId: G, serverName: 'Wickhaven', settings, store, send, now: T0 + 10 * H });
  assert.equal(sent.length, 0);
  await runSceneReminders({ guildId: G, serverName: 'Wickhaven', settings, store, send, now: T0 + 26 * H });
  assert.deepEqual(sent.map(s => s[0]).sort(), [A, B]);
  assert.equal(sent.find(s => s[0] === B)[1].embeds[0].title, '🕯️ Your scenes miss you');
  assert.match(sent.find(s => s[0] === B)[1].embeds[0].fields[0].value, /Your turn/);
  // Same turn: no repeat.
  sent.length = 0;
  await runSceneReminders({ guildId: G, serverName: 'Wickhaven', settings, store, send, now: T0 + 40 * H });
  assert.equal(sent.length, 0);
  // Quiet for 3 days: everyone in both scenes; A gets one DM listing two scenes.
  await store.setReminders(G, C, false);
  await runSceneReminders({ guildId: G, serverName: 'Wickhaven', settings, store, send, now: T0 + 3 * D + 2 * H });
  assert.deepEqual(sent.map(s => s[0]).sort(), [A, B]);
  assert.equal(sent.find(s => s[0] === A)[1].embeds[0].fields.length, 2);
  // Repeats only after another 3 quiet days.
  sent.length = 0;
  await runSceneReminders({ guildId: G, serverName: 'Wickhaven', settings, store, send, now: T0 + 4 * D });
  assert.equal(sent.length, 0);
  await runSceneReminders({ guildId: G, serverName: 'Wickhaven', settings, store, send, now: T0 + 6 * D + 3 * H });
  assert.deepEqual(sent.map(s => s[0]).sort(), [A, B]);
  // Both reminders off: nothing.
  sent.length = 0;
  await runSceneReminders({ guildId: G, serverName: 'W', settings: { scene_turn_hours: 0, scene_stale_days: 0 }, store, send, now: T0 + 20 * D });
  assert.equal(sent.length, 0);
  // A blocked DM still counts as reminded.
  await runSceneReminders({ guildId: G, serverName: 'W', settings, store, send: async () => { throw new Error('Cannot send messages to this user'); }, now: T0 + 20 * D });
  await runSceneReminders({ guildId: G, serverName: 'W', settings, store, send, now: T0 + 20 * D + H });
  assert.equal(sent.length, 0);
});

test('reminder card stays within Discord limits', () => {
  const scene = i => ({ scene_id: i, guild_id: G, channel_id: CH, title: `Scene ${i}`, created_at: new Date(T0), last_post_at: new Date(T0), last_post_player: B, last_message_id: null,
    characters: [{ player_id: A, character_name: 'Lira' }, { player_id: B, character_name: 'Waeren' }], players: [] });
  const items = Array.from({ length: 14 }, (_, i) => ({ scene: scene(i), state: { playerId: A, isTurn: true, idle: D, characters: ['Lira'] } }));
  const p = reminderCard('Wickhaven', items, T0 + D);
  assert.equal(p.embeds[0].fields.length, 10);
  assert.match(p.embeds[0].description, /\*\*14\*\* scenes/);
});

function ix(sub, opts = {}, { user = A, channel = CH, admin = false, staffRole = null } = {}) {
  return {
    guildId: G, channelId: channel, user: { id: user }, channel: { name: 'the-gilded-tankard', isTextBased: () => true },
    member: { permissions: { has: b => admin && b === 8n }, roles: { cache: new Map(staffRole ? [[staffRole, {}]] : []) } },
    options: { getSubcommand: () => sub, getString: (k) => opts[k] ?? null, getBoolean: k => opts[k] ?? null, getChannel: k => opts[k] ? { id: opts[k] } : null }
  };
}
test('slash command: start, join, info, list, end permissions', async () => {
  const store = await setup();
  const ledger = { scenes: store, guildConfig: { get: async () => ({ settings: { staff_roles: ['1570000000000000900'] } }) } };
  assert.equal(sceneCommand.options.length, 6);
  let r = await handleScene(ix('join', { character: 'Lira' }), ledger, G);
  assert.match(r.embeds[0].title, /Scene started: the-gilded-tankard/);
  r = await handleScene(ix('join', { character: 'Waeren' }, { user: B }), ledger, G);
  assert.match(r.embeds[0].title, /Joined/);
  r = await handleScene(ix('info'), ledger, G);
  assert.match(r.embeds[0].fields[0].value, /Lira/);
  r = await handleScene(ix('list', {}, { user: B }), ledger, G);
  assert.match(r.embeds[0].fields[0].value, /With: \*\*Lira\*\*/);
  await assert.rejects(handleScene(ix('list', { everyone: true }, { user: B }), ledger, G), /Only staff/);
  await assert.rejects(handleScene(ix('end', {}, { user: B }), ledger, G), /Only <@1111111111111111111>/);
  r = await handleScene(ix('end', {}, { user: C, staffRole: '1570000000000000900' }), ledger, G);
  assert.match(r.embeds[0].title, /Scene ended/);
  r = await handleScene(ix('reminders', { setting: 'off' }), ledger, G);
  assert.equal(await store.remindersOn(G, A), false);
});
