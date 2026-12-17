import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { RpxpStore, rpxpRules, postXP, claimOpen, parseAliasReply, handleAliasReply, runReminder, characterKey, CODE } from '../src/rpxp.js';
import { normalizeSetting, settingValue, SettingError } from '../src/guild-settings.js';
import { settingStatus } from '../src/setup-command.js';
import { SETTING } from '../src/guild-settings.js';

const SUNDAY = Date.parse('2026-12-20T12:00:00Z'), MONDAY = Date.parse('2026-12-21T12:00:00Z');
const P = '1111111111111111111', Q = '2222222222222222222', CH = '1553519169595646104', G = '1544310744571711558';
async function setup() {
  const db = new PGlite();
  const pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
  const store = new RpxpStore(pool); await store.init();
  return { db, store };
}

test('defaults match Alluria and settings validate', () => {
  const r = rpxpRules({});
  assert.deepEqual([r.perWord, r.perPost, r.dailyCap, r.minClaim, r.maxClaim, r.anytime, r.claimDay, r.on], [0.08, 1.5, 1000, 100, 0, false, 'sunday', true]);
  assert.equal(postXP(300, r), 25.5);
  assert.equal(postXP(0, r), 0);
  assert.equal(postXP(300, rpxpRules({ rpxp_per_word: 0, rpxp_per_post: 0 })), 0);
  assert.equal(normalizeSetting('rpxp_per_word', '0.1'), 0.1);
  assert.equal(normalizeSetting('rpxp_claim_anytime', 'ON'), 'on');
  assert.throws(() => normalizeSetting('rpxp_daily_cap', '10.5'), SettingError);
  assert.throws(() => normalizeSetting('rpxp_per_word', '-1'), SettingError);
  assert.throws(() => normalizeSetting('rpxp_reminder_day', 'funday'), SettingError);
  assert.equal(settingValue({}, 'rpxp_min_claim'), 100);
  assert.match(settingStatus(SETTING.rpxp_per_word, null), /0\.08 \(default\)/);
  assert.match(settingStatus(SETTING.rpxp_reminder_day, 'friday'), /Friday/);
  assert.equal(claimOpen(r, SUNDAY), true);
  assert.equal(claimOpen(r, MONDAY), false);
  assert.equal(claimOpen(rpxpRules({ rpxp_claim_anytime: 'on' }), MONDAY), true);
  assert.equal(characterKey('  Lira  **Moonclaw** '), 'lira moonclaw');
});

test('banking dedupes posts, caps per player per day, and tracks characters', async () => {
  const { db, store } = await setup();
  try {
    const post = (id, words, name = 'Lira Moonclaw', time = SUNDAY, settings = {}) => store.bank({ guildId: G, playerId: P, characterName: name, postId: id, words, time, settings });
    assert.equal((await post('a', 300)).credited, 25.5);
    assert.equal((await post('a', 300)).duplicate, true);
    await post('b', 300, 'Aura');
    let banks = await store.banks(G, P);
    assert.deepEqual(banks.map(b => [b.name, b.banked]), [['Aura', 25.5], ['Lira Moonclaw', 25.5]]);
    const capped = await post('c', 5000, 'Aura', SUNDAY, { rpxp_daily_cap: 100 });
    assert.equal(capped.credited, 49); assert.equal(capped.capped, true);
    assert.equal((await post('d', 300, 'Aura', SUNDAY, { rpxp_daily_cap: 100 })).credited, 0);
    assert.equal((await post('e', 300, 'Aura', MONDAY, { rpxp_daily_cap: 100 })).credited, 25.5);
    assert.equal(await store.today(G, P, SUNDAY), 100);
  } finally { await db.close(); }
});

test('claims respect the window, minimum and maximum, and can be cancelled', async () => {
  const { db, store } = await setup();
  try {
    await store.adjust({ guildId: G, playerId: P, character: 'Lira Moonclaw', delta: 215.6, moderatorId: Q, requestId: 'r1', reason: 'seed for test' });
    await assert.rejects(store.claim({ guildId: G, playerId: P, time: MONDAY }), /Sundays/);
    const c = await store.claim({ guildId: G, playerId: P, time: SUNDAY });
    assert.equal(c.amount, 215); assert.match(c.code, CODE); assert.equal(c.remaining, 0.6);
    const again = await store.claim({ guildId: G, playerId: P, character: 'lira moonclaw', time: SUNDAY });
    assert.equal(again.existing, true); assert.equal(again.code, c.code);
    const back = await store.cancel({ guildId: G, playerId: P });
    assert.equal(back[0].amount, 215);
    assert.equal((await store.banks(G, P))[0].banked, 215.6);
    const capped = await store.claim({ guildId: G, playerId: P, time: SUNDAY, settings: { rpxp_max_claim: 150 } });
    assert.equal(capped.amount, 150);
    await store.cancel({ guildId: G, playerId: P });
    await assert.rejects(store.claim({ guildId: G, playerId: P, time: SUNDAY, settings: { rpxp_min_claim: 500 } }), /minimum claim/);
    await assert.rejects(store.claim({ guildId: G, playerId: Q, time: SUNDAY }), /any RP XP banked/);
    await assert.rejects(store.adjust({ guildId: G, playerId: P, character: 'Lira Moonclaw', delta: -1000, moderatorId: Q, requestId: 'r2', reason: 'too much' }), /below 0/);
    assert.equal((await store.adjust({ guildId: G, playerId: P, character: 'Lira Moonclaw', delta: 5, moderatorId: Q, requestId: 'r1', reason: 'seed for test' })).duplicate, true);
  } finally { await db.close(); }
});

const SIG = 'FffcFhkCllQV99iW0oIgmBW9zBxNwABVAAAAAAAAAAAAAAAAQg==.C73+EIzTHEVdXJppelerSc';
const footer = d => `LRX1 ${d.code} ${d.xp} ${d.gp} ${d.mult} ${SIG}`;
const aliasMsg = (data, id = '3333333333333333333') => ({ id, guildId: G, channelId: CH, embeds: [{ footer: { text: footer(data) } }], replies: [], reply(p) { this.replies.push(p); return Promise.resolve(); } });
const proof = (player = P) => async () => ({ scope: 'SERVER_ALIAS', user_data: 8, author_id: player, channel_id: CH, message_id: '4444444444444444444', timestamp: Date.now() / 1000 });

test('Avrae !ledgerxp results close claims and flag problems', async () => {
  const { db, store } = await setup();
  try {
    await store.adjust({ guildId: G, playerId: P, character: 'Lira Moonclaw', delta: 215, moderatorId: Q, requestId: 'r1', reason: 'seed for test' });
    const c = await store.claim({ guildId: G, playerId: P, time: SUNDAY });
    const data = { code: c.code, xp: 215, gp: 43, mult: 1 };
    assert.equal(parseAliasReply({ embeds: [{ footer: { text: 'Something else' } }] }), null);
    assert.deepEqual(parseAliasReply(aliasMsg({ ...data, mult: 1.5 })), { code: c.code, xp: 215, gp: 43, mult: 1.5, signature: SIG });
    assert.equal(parseAliasReply({ embeds: [{ footer: { text: 'LRX1 broken' } }] }).bad, 'invalid');
    const logs = [];
    const log = p => { logs.push(p); return Promise.resolve(); };
    const msg = aliasMsg(data);
    const ok = await handleAliasReply(msg, store, log, proof());
    assert.equal(ok.ok, true);
    assert.equal(logs[0].embeds[0].title, '🎟️ RP XP applied');
    assert.match(msg.replies[0].embeds[0].description, /0\*\* XP left/);
    // Same code run again from a new message: flagged as reused.
    assert.equal((await handleAliasReply(aliasMsg(data, '6666666666666666666'), store, log, proof())).problem, 'reused');
    assert.match(logs.at(-1).embeds[0].title, /needs a look/);
    // A personal alias copy (wrong scope) is flagged and changes nothing.
    assert.equal((await handleAliasReply(aliasMsg({ ...data, code: 'ZZZZZ' }), store, () => Promise.resolve(), async () => ({ scope: 'PERSONAL_ALIAS', user_data: 8 }))).problem, 'unverified');
    assert.equal((await handleAliasReply(aliasMsg({ ...data, code: 'ZZZZZ' }), store, () => Promise.resolve(), proof())).problem, 'unknown');
    await store.adjust({ guildId: G, playerId: P, character: 'Aura', delta: 300, moderatorId: Q, requestId: 'r3', reason: 'seed for test' });
    const c2 = await store.claim({ guildId: G, playerId: P, character: 'Aura', time: SUNDAY });
    // Someone else running another player's code, and an XP total that doesn't match the claim.
    assert.equal((await handleAliasReply(aliasMsg({ ...data, code: c2.code, xp: 300 }), store, () => Promise.resolve(), proof(Q))).problem, 'wrong-player');
    assert.equal((await handleAliasReply(aliasMsg({ ...data, code: c2.code, xp: 999 }), store, () => Promise.resolve(), proof())).problem, 'amount');
    // Level multiplier: 300 base x2 = 600.
    // Avrae's check being down still closes a matching claim, marked unverified.
    const down = async () => { throw Object.assign(new Error('down'), { unavailable: true }); };
    assert.equal((await handleAliasReply(aliasMsg({ ...data, code: c2.code, xp: 600, gp: 120, mult: 2 }), store, () => Promise.resolve(), down)).ok, true);
  } finally { await db.close(); }
});

test('reminder posts once on the claim day with an optional role ping', async () => {
  const { db, store } = await setup();
  try {
    const sent = [];
    const send = async (ch, p) => sent.push([ch, p]);
    const settings = { rpxp_channel: CH, rpxp_ping_role: Q };
    assert.equal(await runReminder(G, settings, store, send, MONDAY), false);
    assert.equal(await runReminder(G, settings, store, send, SUNDAY), true);
    assert.equal(await runReminder(G, settings, store, send, SUNDAY + 3600000), false);
    assert.equal(sent.length, 1);
    assert.equal(sent[0][1].content, `<@&${Q}>`);
    assert.deepEqual(sent[0][1].allowedMentions.roles, [Q]);
    assert.equal(await runReminder(G, {}, store, send, SUNDAY + 7 * 86400000), false);
  } finally { await db.close(); }
});
