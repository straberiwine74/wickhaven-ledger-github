import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { TestLedger } from '../src/store.js';
import { RpxpStore } from '../src/rpxp.js';
import { SceneStore } from '../src/scenes.js';
import { AlertStore, AlertWatcher } from '../src/alerts.js';
import { Birthdays } from '../src/birthdays.js';
import { RespecStore, respecSchema } from '../src/respecs.js';
import { handlePlayerPanel, ledgerCommand } from '../src/player-panel.js';
import { questCommandFor, handleQuest } from '../src/quest-command.js';
import { keyOf, pageOf, fitEmbeds } from '../src/panel.js';
import { fakeInteraction, checkMessage, checkForm, checkCommand, ids, labels, parts } from './fixtures/interactions.js';

const G = '1566203164464513104', P1 = 'p1', P2 = 'p2';
const db = new PGlite(), pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
const ledger = new TestLedger(pool, { requireApproval: true }); await ledger.init();
ledger.rpxp = new RpxpStore(pool); await ledger.rpxp.init();
ledger.scenes = new SceneStore(pool); await ledger.scenes.init();
const alertStore = new AlertStore(pool); await alertStore.init();
ledger.alerts = new AlertWatcher({ store: alertStore, send: async () => {} });
for (const sql of respecSchema) await pool.query(sql);
ledger.respecs = { store: new RespecStore(pool), publish: async () => 'thread link' };
const notices = []; ledger.staffNotice = async p => notices.push(p);
const birthdays = new Birthdays(pool, {}, { guildId: G, channelId: '1' }); await birthdays.init();
test.after(() => db.close());

const base = { ledger, guildId: G, settings: { rpxp_claim_anytime: 'on' }, birthdays };
async function run(kind, customId, o = {}, ctx = {}) { const ix = fakeInteraction(kind, { customId, guild: { name: 'Moonfall' }, ...o }); await handlePlayerPanel(ix, { ...base, ...ctx }); return ix; }
const click = (id, o, ctx) => run('button', id, o, ctx), choose = (id, value, o) => run('menu', id, { values: [value], ...o }), submit = (id, fields, o, ctx) => run('form', id, { fields, ...o }, ctx);
const link = `https://discord.com/channels/${G}/1566206538563981483/1566255808382238942`;
let request = 0;
const decide = (name, player = P1, decision = 'approved') => ledger.characters.decide({ guildId: G, playerId: player, name, moderatorId: 'm', requestId: `d${++request}`, decision, note: 'Checked the rules', now: new Date('2026-01-01') });
const send = (name, id, o) => submit('me:submitted', { name, sheet: `https://www.dndbeyond.com/characters/${id}`, stats: link, set: '2' }, o);

test('/ledger opens a private panel with the player\u2019s numbers', async () => {
  checkCommand(ledgerCommand); assert.equal(ledgerCommand.options, undefined);
  const ix = await run('command');
  assert.deepEqual(ix.log[0], ['deferReply', { flags: 64 }]);
  for (const s of ['AP today', 'Total AP', 'Words toward next AP', 'Held AP', 'Character slots', 'Banked RP XP', 'Scenes waiting on you']) assert.ok(ix.text().includes(s), s);
  assert.deepEqual(labels(ix.last()), ['Characters', 'Claim XP', 'Tuppers', 'Alerts', 'Birthday', 'Help']);
  assert.ok(ids(ix.last()).every(i => i.startsWith('me:')));
});
test('Alerts and Birthday disappear when they\u2019re off, and old buttons for them are refused', async () => {
  const off = { settings: { keyword_alerts: 'off' }, birthdays: null };
  const ix = await run('command', undefined, {}, off);
  assert.deepEqual(labels(ix.last()), ['Characters', 'Claim XP', 'Tuppers', 'Help']);
  assert.doesNotMatch((await click('me:help', {}, off)).text(), /birthday/i);
  for (const r of [await click('me:alerts', {}, off), await click('me:alertadd', {}, off), await submit('me:alerted', { word: 'Lira' }, {}, off)]) assert.match(r.text(), /turned off/);
  for (const r of [await click('me:bday', {}, off), await click('me:bdayset', {}, off), await submit('me:bdayed', { month: '3', day: '3' }, {}, off)]) assert.match(r.text(), /Birthdays are off/);
  assert.deepEqual(alertStore.list(G, P1), []); assert.equal(await birthdays.get(P1), null);
});
test('forms open as the first reply and stay inside Discord\u2019s limits', async () => {
  for (const id of ['me:submit', 'me:tupadd', 'me:alertadd', 'me:bdayset']) { const ix = await click(id); assert.equal(ix.log.length, 1); assert.equal(ix.log[0][0], 'showModal'); checkForm(ix.last()); }
});
test('characters: submit, publish, resubmit, respec and retire, each only on your own account', async () => {
  assert.match((await send('Lyra', 101)).text(), /Submitted: Lyra/);
  assert.match((await submit('me:submitted', { name: 'Bad', sheet: 'nope', stats: link, set: '1' })).text(), /character-sheet link.*What you wrote.*nope/s);
  const key = keyOf('lyra'), page = await click('me:chars:0');
  assert.match(page.text(), /Pending review/); assert.match(page.text(), /Your character slots/);
  assert.deepEqual(labels((await choose('me:charpick', key)).last()), ['Publish', '◀ Back']);
  await decide('Lyra', P1, 'rejected');
  assert.ok(labels((await click(`me:char:${key}`)).last()).includes('Resubmit'));
  for (const id of [`me:char:${key}`, `me:resubmit:${key}`, `me:respec:${key}`, `me:fate:${key}:retired`]) assert.match((await click(id, { user: P2 })).text(), /isn\u2019t on your account/);
  assert.match((await click(`me:resubmit:${key}`)).text(), /Resubmitted: Lyra/);
  await decide('Lyra');
  assert.deepEqual(labels((await click(`me:char:${key}`)).last()), ['Publish', 'Respec', 'Retire', '◀ Back']);
  checkForm((await click(`me:respec:${key}`)).last());
  assert.match((await submit(`me:respecced:${key}`, { changes: 'Swap one feat for another' })).text(), /Respec requested: Lyra/);
  assert.deepEqual(labels((await click(`me:retire:${key}`)).last()), ['Retired', 'Deceased', 'Cancel']);
  checkForm((await click(`me:fate:${key}:deceased`)).last());
  assert.match((await submit(`me:retired:${key}:retired`, { note: '', confirm: 'yes' })).text(), /Nothing was changed/);
  assert.equal((await ledger.characters.list(G, P1))[0].status, 'approved');
  assert.match((await submit(`me:retired:${key}:deceased`, { note: 'Lost at sea', confirm: 'retire' })).text(), /Deceased: Lyra/);
  assert.match(JSON.stringify(notices), /Lost at sea/);
  assert.deepEqual(labels((await click(`me:char:${key}`)).last()), ['◀ Back']);
});
test('claiming XP gives the !ledgerxp command, and open claims can be cancelled', async () => {
  await ledger.rpxp.adjust({ guildId: G, playerId: P1, character: 'Lira', delta: 250, moderatorId: 'm', requestId: 'x1', reason: 'Testing' });
  await ledger.rpxp.adjust({ guildId: G, playerId: P1, character: 'Bram', delta: 150, moderatorId: 'm', requestId: 'x2', reason: 'Testing' });
  assert.match((await choose('me:claim', keyOf('lira'), { user: P2 })).text(), /no RP XP banked/);
  const claimed = await choose('me:claim', keyOf('lira'));
  assert.match(claimed.text(), /!ledgerxp 250 [A-Z2-9]{5}/);
  const code = (await ledger.rpxp.openClaims(G, P1))[0].code;
  assert.match((await choose('me:cancel', code, { user: P2 })).text(), /Nothing to cancel/);
  assert.match((await choose('me:cancel', code)).text(), /Claim cancelled/);
  await choose('me:claim', keyOf('lira')); const two = await choose('me:claim', keyOf('bram'));
  assert.ok(labels(two.last()).includes('Cancel all claims'));
  await click('me:cancelall'); assert.equal((await ledger.rpxp.openClaims(G, P1)).length, 0);
  const closed = await click('me:xp:0', {}, { settings: { rpxp_reminder_day: ['sunday', 'monday'][new Date().getUTCDay() === 0 ? 1 : 0] } });
  assert.ok(!ids(closed.last()).includes('me:claim'), 'no claim menu on a day claims are closed');
});
test('Tuppers, alerts and birthday: add, see and remove', async () => {
  assert.match((await submit('me:tupped', { name: 'Ryder', prefix: 'R:', suffix: '' }, { user: P2 })).text(), /first character is approved/);
  await send('Mira', 102); await decide('Mira');
  assert.match((await submit('me:tupped', { name: 'Ryder', prefix: 'R:', suffix: '' })).text(), /Brackets registered/);
  assert.deepEqual((await ledger.registrations(G, P1)).map(r => r.name), ['Ryder']);
  assert.match((await choose('me:tuprm', keyOf('ryder'), { user: P2 })).text(), /isn\u2019t on your account/);
  assert.match((await choose('me:tuprm', keyOf('ryder'))).text(), /Registration removed/);
  assert.match((await submit('me:alerted', { word: 'Lira' })).text(), /Alert added/);
  assert.match((await choose('me:alertrm', keyOf('Lira'))).text(), /Alert removed/); assert.deepEqual(alertStore.list(G, P1), []);
  assert.match((await submit('me:bdayed', { month: 'Febuary', day: '3' })).text(), /name or number/);
  assert.match((await submit('me:bdayed', { month: 'feb', day: '30' })).text(), /doesn\u2019t have a day 30/);
  assert.match((await submit('me:bdayed', { month: 'March', day: '14' })).text(), /March 14/);
  assert.deepEqual(await birthdays.get(P1), { month: 3, day: 14 });
  assert.match((await click('me:bdayrm')).text(), /Birthday removed/);
});
test('long lists page, and every page fits', async () => {
  const many = 'p-many', long = 'x'.repeat(70);
  for (let i = 0; i < 60; i++) {
    await pool.query(`INSERT INTO ledger_test_characters(guild_id,player_id,name_key,name,sheet_id,sheet_url,stats_url,sample_url,stat_set,resources,status) VALUES($1,$2,$3,$3,$4,'u','u','',1,'equipment','rejected')`, [G, many, `${long}${i}`, `m${i}`]);
    await pool.query('INSERT INTO ledger_test_character_reviews(guild_id,request_id,player_id,name_key,moderator_id,decision,note) VALUES($1,$2,$3,$4,$5,$6,$7)', [G, `mr${i}`, many, `${long}${i}`, 'm', 'rejected', 'n'.repeat(300)]);
    await pool.query('INSERT INTO ledger_proxy_registrations(guild_id,player_id,name_key,name,prefix,suffix) VALUES($1,$2,$3,$3,$4,$5)', [G, many, `${long}${i}`, `${i}:`, 'z'.repeat(30)]);
    await pool.query('INSERT INTO ledger_rpxp_bank(guild_id,player_id,character_key,character_name,banked) VALUES($1,$2,$3,$3,500)', [G, many, `${long}${i}`]);
  }
  for (const page of ['chars', 'tups', 'xp']) for (const n of [0, 1, 2, 9]) {
    const ix = await click(`me:${page}:${n}`, { user: many });
    assert.match(ix.text(), new RegExp(`Page ${Math.min(n, 2) + 1} of 3`)); assert.ok(parts(ix.last()).some(c => c.type === 3));
  }
  assert.equal(pageOf([], 4).page, 0);
  const huge = fitEmbeds([{ title: 'a', fields: Array.from({ length: 25 }, () => ({ name: 'n', value: 'v'.repeat(1000) })) }, { description: 'd'.repeat(4000) }]);
  checkMessage({ embeds: huge });
});
test('an out-of-date button and an unexpected failure both leave a way back', async () => {
  assert.match((await click('me:nonsense')).text(), /out of date/);
  const errors = console.error; console.error = () => {};
  try { const ix = await click('me:tups:0', {}, { ledger: { ...ledger, registrations: async () => { throw new Error('secret detail'); } } }); assert.doesNotMatch(ix.text(), /secret/); assert.deepEqual(ids(ix.last()), ['me:home']); }
  finally { console.error = errors; }
});
test('/quest registers only the parts a server uses', async () => {
  const names = o => questCommandFor(o)?.options.map(x => x.name) ?? null;
  assert.equal(names({}), null); assert.deepEqual(names({ quests: true }), ['board', 'journal']); assert.deepEqual(names({ feedback: true }), ['rate']); assert.deepEqual(names({ quests: true, feedback: true }), ['board', 'journal', 'rate']);
  checkCommand(questCommandFor({ quests: true, feedback: true }));
  const ix = { options: { getSubcommand: () => 'board', getInteger: () => null } };
  assert.match(JSON.stringify(await handleQuest(ix, null, G, { quests: true, settings: {} })), /Wickhaven Quests/);
  await assert.rejects(handleQuest(ix, null, G, { quests: false, settings: {} }), /aren\u2019t available/);
});
