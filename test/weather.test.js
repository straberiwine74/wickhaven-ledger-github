import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { draw, civil, saltFor, periodOf, typeAt, dayWeather, summary, toC, weatherCard, WeatherStore, runWeather, handleWeather, svarCommand, weatherOn, weatherOptions } from '../src/weather.js';
import { handleStaff } from '../src/staff-command.js';
import { TYPES, CLIMATES, CLIMATE_KEYS, TEMP_SHIFT } from '../src/weather-climates.js';
import { moduleText } from '../avrae/build-weather-module.mjs';
import { normalizeSetting, settingValue, SettingError, SETTING } from '../src/guild-settings.js';
import { settingStatus } from '../src/setup-command.js';

const THALERYN = '1544310744571711558', STAFF = '3333333333333333333', P1 = '1111111111111111111';
const DAY = t => Math.floor(Date.parse(t) / 86400000);
const salt = saltFor(THALERYN);

test('the climate data is complete and consistent', () => {
  for (const [key, c] of Object.entries(CLIMATES)) {
    assert.equal(c.months.length, 12, key);
    assert.equal(c.high.length, 12, key); assert.equal(c.low.length, 12, key);
    c.high.forEach((h, i) => assert.ok(h > c.low[i], `${key} month ${i + 1}`));
    for (const s of c.months) assert.ok(c.seasons[s], `${key} season ${s}`);
    for (const list of Object.values(c.seasons)) for (const [t, w] of list) { assert.ok(TYPES[t], `${key}: ${t}`); assert.ok(Number.isInteger(w) && w > 0); }
  }
  for (const t of Object.keys(TYPES)) assert.ok(TEMP_SHIFT[t], t);
  assert.deepEqual(CLIMATE_KEYS, ['temperate', 'desert', 'maritime', 'mediterranean', 'tropical', 'steppe', 'boreal', 'arctic', 'alpine']);
});

test('dates, numbers and temperatures', () => {
  for (let day = -800; day < 40000; day += 37) {
    const d = new Date(day * 86400000);
    assert.deepEqual(civil(day), [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]);
  }
  assert.equal(periodOf(Date.parse('2026-12-19T00:00:00Z')) % 4, 0);
  assert.equal(periodOf(Date.parse('2026-12-19T13:00:00Z')) % 4, 2);
  assert.equal(draw(100, 5, 1), draw(100, 5, 1));
  assert.notEqual(draw(100, 5, 1), draw(101, 5, 1));
  assert.deepEqual([toC(32), toC(33), toC(212), toC(0), toC(-40)], [0, 1, 100, -18, -40]);
  assert.equal(saltFor('not a number'), 0);
});

test('the same period always gives the same weather, and it changes gradually', () => {
  const start = DAY('2026-01-01') * 4;
  let changes = 0;
  for (let p = start; p < start + 400; p++) {
    assert.equal(typeAt(p, 'temperate', salt), typeAt(p, 'temperate', salt));
    if (typeAt(p, 'temperate', salt) !== typeAt(p - 1, 'temperate', salt)) changes++;
  }
  assert.ok(changes > 100 && changes < 300, `changes ${changes}`);
});

test('seasons: snow in a Thaleryn winter, never in Kemsira, no summer snow', () => {
  const count = (climate, from, days, types) => { let n = 0; for (let d = DAY(from); d < DAY(from) + days; d++) for (const t of dayWeather(d, climate, salt).types) if (types.includes(t)) n++; return n; };
  assert.ok(count('temperate', '2026-12-01', 90, ['snow', 'frost', 'ice_storm']) > 30);
  assert.equal(count('temperate', '2026-06-01', 92, ['snow', 'frost', 'ice_storm', 'blizzard']), 0);
  assert.equal(count('desert', '2026-01-01', 365 * 3, ['snow', 'frost', 'ice_storm', 'blizzard']), 0);
  assert.ok(count('desert', '2026-06-01', 92, ['heat']) > 120);
  assert.ok(count('arctic', '2026-01-01', 60, ['snow', 'blizzard']) > 60);
  const july = dayWeather(DAY('2026-07-15'), 'desert', salt), jan = dayWeather(DAY('2026-01-15'), 'desert', salt);
  assert.ok(july.high > jan.high + 10, `${july.high} vs ${jan.high}`);
  for (let d = DAY('2026-01-01'); d < DAY('2027-01-01'); d++) {
    const w = dayWeather(d, 'temperate', salt);
    assert.ok(w.high >= w.low + 2);
    if (w.types.some(t => ['snow', 'ice_storm'].includes(t))) assert.ok(w.high <= 36 && w.low <= 30);
  }
});

test('forced weather replaces only the periods it covers', () => {
  const day = DAY('2026-12-19'), o = { type: 'blue_lights', from: day * 4 + 1, to: day * 4 + 2 };
  const w = dayWeather(day, 'desert', salt, o), plain = dayWeather(day, 'desert', salt);
  assert.deepEqual(w.types, [plain.types[0], 'blue_lights', 'blue_lights', plain.types[3]]);
});

test('post wording', () => {
  assert.equal(summary(['frost', 'frost', 'clear', 'clear']), 'A hard frost through the morning, then clear skies into the evening.');
  assert.equal(summary(['rain', 'rain', 'rain', 'rain']), 'Rain all day.');
  const c = weatherCard(dayWeather(DAY('2026-12-19'), 'temperate', salt), { name: 'Wickhaven', now: 2 });
  assert.match(c.title, /Wickhaven weather: Saturday, Dec 19/);
  assert.match(c.description, /🌞 \*\*Afternoon\*\* \(now\)/);
  assert.match(c.fields[0].value, /°F \(-?\d+°C\)/);
  assert.match(c.footer.text, /Times are UTC/);
});

test('the Avrae module matches the Ledger exactly and is up to date', (t) => {
  assert.equal(readFileSync(new URL('../avrae/weather-module.py', import.meta.url), 'utf8'), moduleText(), 'Run: node avrae/build-weather-module.mjs');
  const cases = [];
  for (const climate of CLIMATE_KEYS) for (let i = 0; i < 40; i++) {
    const day = DAY('2025-11-03') + i * 23, s = (i * 7919) % 1000003;
    cases.push({ day, climate, salt: s, override: i % 9 === 0 ? { type: 'storm', from: day * 4 + 1, to: day * 4 + 6 } : null });
  }
  const script = `import json,sys\nexec(open(sys.argv[1],encoding='utf-8').read())\nout=[day_weather(c['day'],c['climate'],c['salt'],c['override']) for c in json.loads(sys.stdin.read())]\nprint(json.dumps(out))`;
  let out;
  try { out = execFileSync('python3', ['-c', script, fileURLToPath(new URL('../avrae/weather-module.py', import.meta.url))], { input: JSON.stringify(cases), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }); }
  catch (e) { if (e.code === 'ENOENT' || e.status === 9009 || !/Traceback/.test(String(e.stderr ?? ''))) return t.skip('python3 not available, so the Avrae match was not checked'); throw e; }
  const py = JSON.parse(out);
  cases.forEach((c, i) => { const js = dayWeather(c.day, c.climate, c.salt, c.override); delete js.climate; assert.deepEqual(py[i], js, `${c.climate} day ${c.day}`); });
});

test('settings: climate choice and weather channel', () => {
  assert.equal(settingValue({}, 'weather_climate'), 'temperate');
  assert.equal(normalizeSetting('weather_climate', 'Desert'), 'desert');
  assert.throws(() => normalizeSetting('weather_climate', 'swamp'), SettingError);
  assert.match(settingStatus(SETTING.weather_climate, 'desert'), /Desert/);
  assert.equal(weatherOn({}), false);
  assert.equal(weatherOn({ weather_channel: '1553519169595646104' }), true);
  assert.ok(weatherOptions[0].options[0].choices.length <= 25);
});

async function setup() {
  const db = new PGlite();
  const pool = { query: db.query.bind(db), connect: async () => ({ query: db.query.bind(db), release() {} }) };
  const store = new WeatherStore(pool); await store.init();
  return { db, store };
}

test('daily post goes out once, and again after a failed send', async () => {
  const { db, store } = await setup();
  try {
    const settings = { weather_channel: '1553519169595646104', weather_climate: 'temperate' }, time = Date.parse('2026-12-19T00:03:00Z');
    const sent = [];
    const send = async (ch, p) => { sent.push([ch, p]); return { id: '9999999999999999999' }; };
    assert.equal(await runWeather({ guildId: THALERYN, settings: {}, store, send, name: 'Wickhaven', time }), false);
    await assert.rejects(runWeather({ guildId: THALERYN, settings, store, name: 'Wickhaven', time, send: async () => { throw new Error('Missing Access'); } }));
    assert.equal(await runWeather({ guildId: THALERYN, settings, store, send, name: 'Wickhaven', time }), true);
    assert.equal(await runWeather({ guildId: THALERYN, settings, store, send, name: 'Wickhaven', time: time + 3600000 }), false);
    assert.equal(sent.length, 1);
    assert.match(sent[0][1].embeds[0].title, /Wickhaven weather: Saturday, Dec 19/);
    assert.deepEqual(await store.post(THALERYN, DAY('2026-12-19')), { channel_id: '1553519169595646104', message_id: '9999999999999999999' });
    assert.equal(await runWeather({ guildId: THALERYN, settings, store, send, name: 'Wickhaven', time: Date.parse('2026-12-20T00:01:00Z') }), true);
  } finally { await db.close(); }
});

const fakeInteraction = ({ command, sub = null, opts = {}, admin = false, roles = [] }) => ({
  commandName: command, user: { id: STAFF },
  options: { getSubcommandGroup: () => 'weather', getSubcommand: () => sub, getString: (k) => opts[k] ?? null, getInteger: (k) => opts[k] ?? null },
  guild: { members: { fetch: async () => ({ permissions: { has: () => admin }, roles: { cache: new Set(roles) } }) } }
});

test('/weather, and staff forcing and clearing the weather', async () => {
  const { db, store } = await setup();
  try {
    const settings = { weather_channel: '1553519169595646104', weather_climate: 'desert', staff_roles: ['4444444444444444444'] };
    const ledger = { guildConfig: { get: async () => ({ settings }) } };
    const time = Date.parse('2026-12-19T13:00:00Z'), p = periodOf(time), reports = [], refreshed = [];
    const ctx = { store, settings, time, name: 'Kemsira', report: async x => reports.push(x), refreshPost: async d => refreshed.push(d) };
    const shown = await handleWeather(fakeInteraction({ command: 'weather' }), THALERYN, ctx);
    assert.match(shown.embeds[0].title, /Kemsira weather: today, Saturday, Dec 19/);
    assert.match(shown.embeds[0].description, /Afternoon\*\* \(now\)/);
    await assert.rejects(handleStaff(fakeInteraction({ command: 'ledger-staff', sub: 'set', opts: { type: 'snow' } }), ledger, THALERYN, { weather: ctx }), /Only administrators/);
    const set = await handleStaff(fakeInteraction({ command: 'ledger-staff', sub: 'set', opts: { type: 'snow', hours: 13, reason: 'Freak storm' }, roles: ['4444444444444444444'] }), ledger, THALERYN, { weather: ctx });
    const o = { type: 'snow', from: p, to: p + 2 };
    assert.ok(set.embeds[0].description.includes(svarCommand(o)));
    assert.match(set.embeds[0].fields[0].value, /never happens naturally/);
    assert.deepEqual(refreshed, [Math.floor(p / 4), Math.floor(p / 4) + 1]);
    assert.equal(reports.length, 1);
    const w = (await handleWeather(fakeInteraction({ command: 'weather' }), THALERYN, ctx)).embeds[0];
    assert.match(w.description, /Afternoon\*\* \(now\) · 🌨️ Snow/);
    assert.match(w.description, /Evening\*\* · 🌨️ Snow/);
    const status = await handleStaff(fakeInteraction({ command: 'ledger-staff', sub: 'status', admin: true }), ledger, THALERYN, { weather: ctx });
    assert.match(status.embeds[0].fields[0].value, /Desert \(like Egypt\)/);
    assert.match(status.embeds[0].fields[1].value, /Snow/);
    assert.equal((await store.override(THALERYN, p + 3)), null, 'ends after its last period');
    const cleared = await handleStaff(fakeInteraction({ command: 'ledger-staff', sub: 'clear', admin: true }), ledger, THALERYN, { weather: ctx });
    assert.ok(cleared.embeds[0].description.includes('!svar weather_override {}'));
    assert.equal(await store.override(THALERYN, p), null);
    const again = await handleStaff(fakeInteraction({ command: 'ledger-staff', sub: 'clear', admin: true }), ledger, THALERYN, { weather: ctx });
    assert.match(again.embeds[0].title, /Nothing to clear/);
  } finally { await db.close(); }
});
