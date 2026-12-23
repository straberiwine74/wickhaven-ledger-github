import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { SETTINGS, SETTING, normalizeSetting, missingForMode, settingsFromEnv, importFromEnv, GuildConfigStore, SettingError, THALERYN_LEGACY, serverSettings, staffRoles } from '../src/guild-settings.js';

const G = '1544310744571711558', A = '1553505636803813420', B = '1553523287412449310', C = '1568748181104107580';
const setup = async () => {
  const db = new PGlite();
  const pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
  const store = new GuildConfigStore(pool); await store.init();
  return { db, pool, store };
};

test('every setting has a unique key, a known type, a group and help text', () => {
  assert.equal(new Set(SETTINGS.map(s => s.key)).size, SETTINGS.length);
  for (const s of SETTINGS) {
    assert.ok(['channel', 'channels', 'role', 'roles', 'text', 'number', 'choice', 'form'].includes(s.type), s.key);
    assert.ok(s.label && s.group && s.help, s.key);
    if (s.type.startsWith('channel')) assert.ok(s.channelTypes?.length, `${s.key} needs channelTypes`);
    if (s.type === 'number' || s.type === 'choice') assert.ok(s.default !== undefined, `${s.key} needs a default`);
  }
  for (const key of Object.keys(THALERYN_LEGACY)) assert.ok(SETTING[key], `legacy ${key} is a real setting`);
});

test('values are checked and normalized; blanks clear', () => {
  assert.equal(normalizeSetting('log_channel', ` ${C} `), C);
  assert.throws(() => normalizeSetting('log_channel', 'ap-log'), SettingError);
  assert.deepEqual(normalizeSetting('staff_roles', `${A}, ${B},${A}`), [A, B]);
  assert.throws(() => normalizeSetting('staff_roles', `${A}, mods`), /aren’t Discord IDs: mods/);
  assert.equal(normalizeSetting('staff_roles', ''), null);
  assert.equal(normalizeSetting('display_name', ' Wickhaven '), 'Wickhaven');
  assert.throws(() => normalizeSetting('display_name', 'a\nb'), SettingError);
  assert.throws(() => normalizeSetting('directory_template_url', 'https://example.com/x'), /Discord message or channel link/);
  assert.equal(normalizeSetting('directory_template_url', `https://discord.com/channels/${G}/${C}/${A}`), `https://discord.com/channels/${G}/${C}/${A}`);
  assert.throws(() => normalizeSetting('nope', 'x'), /Unknown setting/);
});

test('required settings depend on the mode, and quest settings only count where quests are on', () => {
  const empty = { settings: {} };
  assert.deepEqual(missingForMode(empty, 'off'), []);
  assert.ok(!SETTING.test_channel, 'test mode and its channel are retired');
  assert.deepEqual(missingForMode(empty, 'live').sort(), ['log_channel', 'review_channel', 'review_ping_role']);
  assert.ok(missingForMode(empty, 'live', { quests: true }).includes('quest_test_channel'));
});

test('unknown servers read as off; settings save with an audit row each and the cache refreshes', async () => {
  const { store } = await setup();
  assert.deepEqual(await store.get(G), { guildId: G, mode: 'off', settings: {}, exists: false });
  let c = await store.update(G, { log_channel: C, staff_roles: `${A},${B}` }, 'u1');
  assert.equal(c.exists, true); assert.equal(c.settings.log_channel, C); assert.deepEqual(c.settings.staff_roles, [A, B]);
  c = await store.set(G, 'log_channel', C, 'u1'); // no change, no audit row
  c = await store.clear(G, 'staff_roles', 'u2');
  assert.equal(c.settings.staff_roles, undefined);
  const h = await store.history(G);
  assert.deepEqual(h.map(r => [r.setting, r.changed_by]).sort(), [['log_channel', 'u1'], ['staff_roles', 'u1'], ['staff_roles', 'u2']]);
  await assert.rejects(store.set(G, 'log_channel', 'oops', 'u1'), SettingError);
  assert.equal((await store.get(G)).settings.log_channel, C);
  assert.deepEqual(await store.guilds(), [G]);
});

test('mode changes refuse until required settings are set', async () => {
  const { store } = await setup();
  await store.ensure(G);
  await assert.rejects(store.setMode(G, 'live', 'u1'), /Can’t switch to live. Set these first: Review ping role, Staff log channel, Character review channel/);
  await assert.rejects(store.setMode(G, 'party', 'u1'), /Mode must be one of: off, live/);
  await assert.rejects(store.setMode(G, 'test', 'u1'), /Mode must be one of: off, live/);
  await store.update(G, { log_channel: C, review_channel: C, review_ping_role: B }, 'u1');
  assert.equal((await store.setMode(G, 'live', 'u1')).mode, 'live');
  await assert.rejects(store.setMode(G, 'live', 'u1', { quests: true }), /Quest test channel/);
  assert.equal((await store.setMode(G, 'off', 'u1')).mode, 'off');
  assert.deepEqual((await store.history(G)).filter(r => r.setting === 'mode').map(r => r.new_value), ['off', 'live']);
});

test('settingsFromEnv maps the old .env, keeps code defaults, and reports bad values', () => {
  const env = { LEDGER_LIVE: 'true', MODERATOR_ROLE_IDS: `${B}, ${A}`, AP_LOG_CHANNEL_ID: C, AP_EXCLUDED_IDS: `${A},${B}`, HUNTING_CHANNEL_ID: 'not-an-id', BIRTHDAY_CHANNEL_ID: C };
  const { settings, mode, skipped } = settingsFromEnv(env);
  assert.equal(mode, 'live');
  assert.deepEqual(settings.staff_roles, [B, A]);
  assert.equal(settings.review_ping_role, B);
  assert.equal(settings.log_channel, C);
  assert.equal(settings.birthday_channel, C, '.env wins over the code default');
  assert.equal(settings.applicant_role, THALERYN_LEGACY.applicant_role);
  assert.equal(settings.display_name, 'Wickhaven');
  assert.equal(settings.lfg_channel, THALERYN_LEGACY.lfg_channel);
  assert.equal(settings.hunting_channel, undefined);
  assert.deepEqual(skipped, [{ key: 'hunting_channel', source: 'HUNTING_CHANNEL_ID' }]);
  assert.equal(settingsFromEnv({ AP_TEST_MODE: 'true' }).mode, 'off', 'old AP test mode imports as off');
  assert.equal(settingsFromEnv({}).mode, 'off');
});

test('the import runs once and never overwrites later changes', async () => {
  const { pool, store } = await setup();
  const env = { LEDGER_LIVE: 'true', MODERATOR_ROLE_IDS: B, AP_LOG_CHANNEL_ID: C, CHARACTERS_CHANNEL_ID: C };
  const first = await importFromEnv(pool, G, env);
  assert.equal(first.imported, true); assert.equal(first.mode, 'live');
  const c = await store.get(G);
  assert.equal(c.mode, 'live'); assert.equal(c.settings.review_channel, C);
  assert.ok((await store.history(G, 50)).every(r => r.changed_by === 'env-import'));
  await store.set(G, 'log_channel', A, 'admin');
  assert.deepEqual(await importFromEnv(pool, G, { ...env, AP_LOG_CHANNEL_ID: B }), { imported: false, reason: 'exists' });
  store.cache.clear();
  assert.equal((await store.get(G)).settings.log_channel, A);
  assert.deepEqual(await importFromEnv(pool, undefined, env), { imported: false, reason: 'no-guild' });
});

test('staff roles and settings come from the store; a missing store or database error means admins only', async () => {
  const { store } = await setup();
  await store.set(G, 'staff_roles', `${B},${A}`, 'u1');
  assert.deepEqual(await staffRoles({ guildConfig: store }, G), [B, A]);
  assert.deepEqual(await staffRoles({ guildConfig: store }, '1566203164464513104'), [], 'other server: nothing configured');
  assert.deepEqual(await staffRoles({}, G), []);
  assert.deepEqual(await staffRoles(undefined, G), []);
  assert.deepEqual(await serverSettings({ guildConfig: { get: async () => { throw new Error('db down'); } } }, G), {});
});

test('a server left in the retired test mode is switched off when the bot starts', async () => {
  const { db, store } = await setup();
  await db.query(`INSERT INTO ledger_guild_config (guild_id,mode) VALUES ($1,'test')`, [G]);
  await store.init();
  assert.equal((await store.get(G)).mode, 'off');
});
