import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { characterSchema } from '../src/character-store.js';
import { commandsFor, handleCommand } from '../src/commands.js';
import { SETTING, SETTINGS } from '../src/guild-settings.js';
import { MentorStore, mentorAutocomplete, mentorCommand, playerText } from '../src/mentor.js';
import { PROFICIENCIES, findProficiency } from '../src/proficiencies.js';
import { checkCommand } from './fixtures/interactions.js';

const G = '1566203164464513104', ROLE = '1553524532873134211', MOD = '1553523287412449310';
const MENTOR = '1111111111111111111', MENTOR2 = '2222222222222222222', PLAYER = '3333333333333333333';
const db = new PGlite();
const pool = { query: db.query.bind(db) };
await db.exec('CREATE TABLE ledger_ap_awards (x int)');
for (const sql of characterSchema) await db.query(sql);
const store = new MentorStore(pool); await store.init(); await store.init();
for (const [player, name, status] of [[PLAYER, 'Lira Moonclaw', 'approved'], [PLAYER, 'Kale', 'pending'], [PLAYER, 'Old Tom', 'retired'], [MENTOR, 'Waeren', 'approved']])
  await db.query(`INSERT INTO ledger_test_characters (guild_id,player_id,name_key,name,sheet_id,sheet_url,stats_url,sample_url,stat_set,resources,status) VALUES ($1,$2,$3,$4,$4,'','','',1,'',$5)`, [G, player, name.toLowerCase(), name, status]);

function setup({ settings = { mentor_role: ROLE, staff_roles: [MOD] }, staffNotice } = {}) {
  const log = [];
  return { log, ledger: { mentors: store, guildConfig: { get: async () => ({ settings }) }, staffNotice: staffNotice ?? (async p => { log.push(p); }) } };
}
const call = ({ mentor = MENTOR, roles = [ROLE], admin = false, player = PLAYER, bot = false, character = 'Lira Moonclaw', proficiency = "Thieves' Tools" } = {}) => ({
  commandName: 'mentor', guildId: G, user: { id: mentor }, member: { roles: { cache: new Map(roles.map(r => [r, {}])) }, permissions: { has: () => admin } },
  options: { getUser: () => ({ id: player, bot }), getString: k => ({ character, proficiency })[k] } });
const run = (ix, ledger) => handleCommand(ix, ledger, G);
const rows = async () => (await db.query('SELECT * FROM ledger_mentor_proficiencies')).rows;
const clear = () => db.query('DELETE FROM ledger_mentor_proficiencies');
const text = p => JSON.stringify(p.embeds);

test('the setting is an optional Characters role, and the command exists only when it is set', () => {
  const s = SETTING.mentor_role;
  assert.deepEqual([s.group, s.type, s.required], ['Characters', 'role', undefined]);
  assert.ok(SETTINGS.includes(s));
  const has = (mode, settings) => commandsFor({ mode, settings }).some(c => c.name === 'mentor');
  assert.ok(has('live', { mentor_role: ROLE })); assert.ok(!has('live', {})); assert.ok(!has('off', { mentor_role: ROLE }));
  checkCommand(mentorCommand);
  assert.equal(mentorCommand.default_member_permissions, undefined);
});

test('the list has every proficiency once, with straight apostrophes', () => {
  const names = Object.values(PROFICIENCIES).flat();
  assert.equal(names.length, 108);
  assert.equal(new Set(names).size, 108);
  assert.ok(names.every(n => /^[A-Za-z' -]+$/.test(n)));
  assert.equal(findProficiency('thieves\u2019 tools').name, "Thieves' Tools");
});

test('only the Mentor role gets in: not players, staff or administrators', async () => {
  const { ledger, log } = setup();
  await assert.rejects(run(call({ roles: [] }), ledger), /Only members with/);
  await assert.rejects(run(call({ roles: [MOD] }), ledger), /Only members with/);
  await assert.rejects(run(call({ roles: [], admin: true }), ledger), /Only members with/);
  await assert.rejects(run(call({ admin: true }), setup({ settings: {} }).ledger), /Mentoring is off/);
  assert.deepEqual([await rows(), log], [[], []]);
});

test('refuses self-mentoring, bots, unapproved characters and unknown proficiencies', async () => {
  const { ledger, log } = setup();
  await assert.rejects(run(call({ player: MENTOR, character: 'Waeren' }), ledger), /your own character/);
  await assert.rejects(run(call({ bot: true }), ledger), /not a bot/);
  for (const character of ['Kale', 'Old Tom', 'Waeren', 'Nobody']) await assert.rejects(run(call({ character }), ledger), /no approved character/);
  await assert.rejects(run(call({ proficiency: 'Basket Weaving' }), ledger), /on the list/);
  assert.deepEqual([await rows(), log], [[], []]);
});

test('a success saves the record, posts the staff card and gives the player text', async () => {
  await clear();
  const { ledger, log } = setup();
  const reply = await run(call(), ledger);
  const [r, ...more] = await rows();
  assert.equal(more.length, 0);
  assert.deepEqual([r.guild_id, r.mentor_id, r.player_id, r.name, r.proficiency], [G, MENTOR, PLAYER, 'Lira Moonclaw', "Thieves' Tools"]);
  assert.ok(r.created_at);
  assert.ok(reply.embeds[0].fields[0].value.includes(`\n!tool pro "Thieves' Tools"\n`));
  assert.equal(log.length, 1);
  assert.deepEqual(log[0].embeds[0].fields.map(f => f.value), [`<@${MENTOR}>`, `<@${PLAYER}>`, 'Lira Moonclaw', "Thieves' Tools"]);
});

test('a repeat saves nothing, names the first mentor and shows the command again', async () => {
  await clear();
  const { ledger, log } = setup();
  await run(call(), ledger);
  const again = await run(call({ mentor: MENTOR2 }), ledger);
  assert.match(text(again), /Already recorded/);
  assert.match(again.embeds[0].description, new RegExp(`<@${MENTOR}> recorded .*<t:\\d+:D>`));
  assert.ok(again.embeds[0].fields[0].value.includes(`!tool pro "Thieves' Tools"`));
  assert.deepEqual([(await rows()).length, log.length], [1, 1]);
});

test('two mentors at the same moment leave one record and one staff card', async () => {
  await clear();
  const { ledger, log } = setup();
  const replies = await Promise.all([MENTOR, MENTOR2].map(mentor => run(call({ mentor, proficiency: 'Lute' }), ledger)));
  assert.equal(replies.filter(r => /Already recorded/.test(text(r))).length, 1);
  assert.deepEqual([(await rows()).length, log.length], [1, 1]);
});

test('a staff log failure still confirms the saved record', async () => {
  await clear();
  const { ledger } = setup({ staffNotice: async () => { throw new Error('No staff channel configured.'); } });
  assert.match(text(await run(call(), ledger)), /Proficiency recorded.*staff log card couldn/s);
  assert.equal((await rows()).length, 1);
});

test('each type gets the right player text', () => {
  const t = name => playerText('Lira', findProficiency(name));
  for (const [name, command] of [["Smith's Tools", `!tool pro "Smith's Tools"`], ['Pan Flute', '!tool pro "Pan Flute"'], ['Dice Set', '!tool pro "Dice Set"'], ['Deep Speech', '!manage lang learn Deep Speech']]) {
    assert.ok(t(name).split('\n').includes(command), name);
    assert.match(t(name), /active character in Avrae/); assert.match(t(name), /D&D Beyond.*!update/);
  }
  for (const name of ['Stealth', 'Longsword']) {
    assert.doesNotMatch(t(name), /!tool|!manage/);
    assert.match(t(name), /D&D Beyond.*!update/);
  }
});

test('autocomplete: approved characters of the chosen player, and at most 25 proficiencies', async () => {
  const settings = { mentor_role: ROLE };
  const ac = async (name, value, { player = PLAYER, roles = [ROLE] } = {}) => (await mentorAutocomplete({ ...call({ roles }),
    options: { getFocused: () => ({ name, value }), get: k => k === 'player' && player ? { value: player } : null } }, store, settings)).map(c => c.value);
  assert.deepEqual(await ac('character', ''), ['Lira Moonclaw']);
  assert.deepEqual(await ac('character', 'zzz'), []);
  assert.deepEqual(await ac('character', '', { player: null }), []);
  assert.equal((await ac('proficiency', '')).length, 25);
  assert.deepEqual(await ac('proficiency', 'thieves\u2019'), ["Thieves' Tools"]);
  assert.equal((await ac('proficiency', 'long'))[0], 'Longsword');
  assert.deepEqual(await ac('character', '', { roles: [] }), []);
});
