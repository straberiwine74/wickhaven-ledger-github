// Daily weather: each server picks a climate, and the Ledger posts the day's weather
// in its weather channel at midnight UTC (four 6-hour periods, high and low).
// The weather is worked out from the date with plain integer math, so the Avrae
// weather module (avrae/weather-module.py, built from the same data) gets exactly the
// same answer without talking to the Ledger. Keep the two in step: change the data in
// weather-climates.js, then run `node avrae/build-weather-module.mjs`.
// Staff can force the weather for a story event with /ledger-weather set; Avrae learns
// about it from the !svar command the Ledger gives them.
import { UserError, staffAllowed } from './admin.js';
import { serverSettings, staffRoles, settingValue } from './guild-settings.js';
import { TYPES, BRIEF, TEMP_SHIFT, CLIMATES, CLIMATE_KEYS, FROZEN, FREEZING } from './weather-climates.js';
import { card, message, clean } from './ui.js';

export const PERIOD_SECONDS = 21600; // 6 hours
export const SLOTS = [['🌙', 'Night', '00:00–06:00'], ['🌅', 'Morning', '06:00–12:00'], ['🌞', 'Afternoon', '12:00–18:00'], ['🌆', 'Evening', '18:00–24:00']];
const MOD = 2147483647;
const fdiv = (a, b) => Math.floor(a / b);

// ---- The weather math (mirrored line for line in avrae/weather-module.py) ----
export const periodOf = (time = Date.now()) => fdiv(fdiv(time, 1000), PERIOD_SECONDS);
// Each server gets its own weather from its Discord ID.
export const saltFor = guildId => /^\d+$/.test(String(guildId ?? '')) ? Number(BigInt(guildId) % 1000003n) : 0;
// A number from 0 to 9999 for (period, server, purpose).
export function draw(p, salt, k) {
  let x = (p * 7919 + salt * 104729 + k * 15485863 + 12345) % MOD;
  if (x === 0) x = 1;
  for (let i = 0; i < 3; i++) x = (x * 48271) % MOD;
  return x % 10000;
}
// Day number (days since 1970-01-01) → [year, month 1-12, day of month].
export function civil(day) {
  const z = day + 719468, era = fdiv(z, 146097), doe = z - era * 146097;
  const yoe = fdiv(doe - fdiv(doe, 1460) + fdiv(doe, 36524) - fdiv(doe, 146096), 365);
  const doy = doe - (365 * yoe + fdiv(yoe, 4) - fdiv(yoe, 100)), mp = fdiv(5 * doy + 2, 153);
  const d = doy - fdiv(153 * mp + 2, 5) + 1, m = mp < 10 ? mp + 3 : mp - 9;
  return [yoe + era * 400 + (m <= 2 ? 1 : 0), m, d];
}
const weightsAt = (c, p) => c.seasons[c.months[civil(fdiv(p, 4))[1] - 1]];
export function pick(list, r) {
  let total = 0;
  for (const e of list) total += e[1];
  let t = r % total;
  for (const e of list) { if (t < e[1]) return e[0]; t -= e[1]; }
  return list[list.length - 1][0];
}
const weightOf = (list, key) => { for (const e of list) if (e[0] === key) return e[1]; return 0; };
const climateOf = key => CLIMATES[key] ?? CLIMATES.temperate;
// Weather chains run in 7-day blocks so any period can be worked out in at most 28 steps.
function natural(p, c, salt) {
  const anchor = p - (p % 28);
  let state = pick(weightsAt(c, anchor), draw(anchor, salt, 1));
  for (let q = anchor + 1; q <= p; q++) {
    const list = weightsAt(c, q);
    if (!BRIEF.includes(state) && weightOf(list, state) > 0 && draw(q, salt, 2) % 100 < c.keep) continue;
    state = pick(list, draw(q, salt, 1));
  }
  return state;
}
// override: { type, from, to } (periods, inclusive) or null.
export const covers = (override, p) => Boolean(override?.type && override.from <= p && p <= override.to);
export const typeAt = (p, climate, salt, override = null) => covers(override, p) ? override.type : natural(p, climateOf(climate), salt);
function blend(arr, m, dom) {
  const i = m - 1;
  if (dom >= 15) return arr[i] + fdiv((arr[(i + 1) % 12] - arr[i]) * (dom - 15), 30);
  return arr[i] + fdiv((arr[(i + 11) % 12] - arr[i]) * (15 - dom), 30);
}
export const toC = f => fdiv(10 * (f - 32) + 9, 18);
// The whole day: four periods, high and low (°F), and the temperature in each period.
export function dayWeather(day, climate, salt, override = null) {
  const c = climateOf(climate), [y, m, d] = civil(day);
  const types = [0, 1, 2, 3].map(s => typeAt(day * 4 + s, climate, salt, override));
  const dev = draw(day * 4, salt, 3) % 13 - 6;
  let low = blend(c.low, m, d) + dev + TEMP_SHIFT[types[0]][1];
  let high = blend(c.high, m, d) + dev + TEMP_SHIFT[types[2]][0];
  let frozen = 0, freezing = 0;
  for (const t of types) { if (FROZEN.includes(t)) frozen = 1; if (FREEZING.includes(t)) freezing = 1; }
  if (frozen) { if (high > 36) high = 36; if (low > 30) low = 30; }
  if (freezing && low > 30) low = 30;
  if (high < low + 2) high = low + 2;
  const temps = [low, low + fdiv(high - low, 3), high, low + fdiv(2 * (high - low), 3)];
  return { day, date: [y, m, d], climate: CLIMATES[climate] ? climate : 'temperate', types, high, low, temps };
}

// ---- Wording ----
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Thursday', 'Friday', 'Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday']; // day 0 was a Thursday
const UNTIL = ['overnight', 'through the morning', 'through the afternoon', 'into the evening'];
export const deg = f => `${f}°F (${toC(f)}°C)`;
export const typeName = key => TYPES[key] ? `${TYPES[key][0]} ${TYPES[key][1]}` : key;
export const dateLabel = w => `${WEEKDAYS[((w.day % 7) + 7) % 7]}, ${MONTHS[w.date[1] - 1]} ${w.date[2]}`;
// "A hard frost through the morning, then clear skies into the evening."
export function summary(types) {
  const groups = [];
  types.forEach((t, i) => { if (groups.length && groups.at(-1).type === t) groups.at(-1).end = i; else groups.push({ type: t, end: i }); });
  const phrase = t => TYPES[t]?.[2] ?? t;
  if (groups.length === 1) { const p = phrase(groups[0].type); return `${p.charAt(0).toUpperCase()}${p.slice(1)} all day.`; }
  const text = groups.map(g => `${phrase(g.type)} ${UNTIL[g.end]}`).join(', then ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}
export function weatherCard(w, { name = 'Today', heading = null, now = null } = {}) {
  const lines = w.types.map((t, s) => `${SLOTS[s][0]} **${SLOTS[s][1]}**${now === s ? ' (now)' : ''} · ${typeName(t)} · ${deg(w.temps[s])}`);
  return card({
    title: `${TYPES[w.types[2]]?.[0] ?? '🌤️'} ${clean(name)} weather: ${heading ?? dateLabel(w)}`,
    description: `${summary(w.types)}\n\n${lines.join('\n')}`,
    tone: 'info',
    fields: [{ name: 'High', value: deg(w.high), inline: true }, { name: 'Low', value: deg(w.low), inline: true }],
    footer: 'Times are UTC'
  });
}

// ---- Storage ----
export const weatherSchema = [
  `CREATE TABLE IF NOT EXISTS ledger_weather_posts (
    guild_id text NOT NULL, day integer NOT NULL, channel_id text, message_id text,
    posted_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (guild_id, day))`,
  `CREATE TABLE IF NOT EXISTS ledger_weather_overrides (
    id bigserial PRIMARY KEY, guild_id text NOT NULL, type text NOT NULL, from_period integer NOT NULL, to_period integer NOT NULL,
    set_by text NOT NULL, reason text, created_at timestamptz NOT NULL DEFAULT now(), cleared_at timestamptz, cleared_by text)`,
  `CREATE INDEX IF NOT EXISTS ledger_weather_overrides_guild ON ledger_weather_overrides (guild_id, cleared_at)`
];
export class WeatherStore {
  constructor(pool) { this.pool = pool; }
  async init() { for (const sql of weatherSchema) await this.pool.query(sql); }
  // The server's one active override (a new one replaces the old), or null once it has ended.
  async override(guildId, p = periodOf()) {
    const r = (await this.pool.query('SELECT * FROM ledger_weather_overrides WHERE guild_id=$1 AND cleared_at IS NULL ORDER BY id DESC LIMIT 1', [guildId])).rows[0];
    return r && r.to_period >= p ? { type: r.type, from: r.from_period, to: r.to_period, by: r.set_by, reason: r.reason } : null;
  }
  async setOverride(guildId, { type, from, to, by, reason = null }) {
    await this.pool.query("UPDATE ledger_weather_overrides SET cleared_at=now(), cleared_by=$2 WHERE guild_id=$1 AND cleared_at IS NULL", [guildId, by]);
    await this.pool.query('INSERT INTO ledger_weather_overrides (guild_id,type,from_period,to_period,set_by,reason) VALUES ($1,$2,$3,$4,$5,$6)', [guildId, type, from, to, by, reason]);
    return { type, from, to, by, reason };
  }
  async clearOverride(guildId, by) {
    return (await this.pool.query('UPDATE ledger_weather_overrides SET cleared_at=now(), cleared_by=$2 WHERE guild_id=$1 AND cleared_at IS NULL RETURNING id', [guildId, by])).rows.length > 0;
  }
  // Claims the day's post so only one copy goes out. Returns false if it's already posted.
  async reserve(guildId, day) {
    return (await this.pool.query('INSERT INTO ledger_weather_posts (guild_id,day) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING day', [guildId, day])).rows.length > 0;
  }
  async saved(guildId, day, channelId, messageId) { await this.pool.query('UPDATE ledger_weather_posts SET channel_id=$3, message_id=$4 WHERE guild_id=$1 AND day=$2', [guildId, day, channelId, messageId]); }
  async release(guildId, day) { await this.pool.query('DELETE FROM ledger_weather_posts WHERE guild_id=$1 AND day=$2', [guildId, day]); }
  async post(guildId, day) { return (await this.pool.query('SELECT channel_id,message_id FROM ledger_weather_posts WHERE guild_id=$1 AND day=$2', [guildId, day])).rows[0] ?? null; }
}

// ---- Server helpers ----
export const weatherOn = settings => Boolean(settings?.weather_channel);
export const serverClimate = settings => settingValue(settings, 'weather_climate');
export async function serverWeather(store, guildId, settings, day) {
  return dayWeather(day, serverClimate(settings), saltFor(guildId), await store.override(guildId, day * 4));
}
// Posts the day's weather once (at or after midnight UTC). send(channelId, payload) returns the message.
export async function runWeather({ guildId, settings, store, send, name, time = Date.now() }) {
  if (!weatherOn(settings)) return false;
  const day = fdiv(periodOf(time), 4);
  if (!(await store.reserve(guildId, day))) return false;
  try {
    const w = await serverWeather(store, guildId, settings, day);
    const msg = await send(settings.weather_channel, message(weatherCard(w, { name })));
    await store.saved(guildId, day, settings.weather_channel, msg?.id ?? null);
  } catch (e) { await store.release(guildId, day).catch(() => {}); throw e; }
  return true;
}

// ---- Commands ----
const typeChoices = Object.entries(TYPES).map(([key, [, label]]) => ({ name: label, value: key }));
export const weatherCommand = { name: 'weather', description: 'See today\u2019s weather (or tomorrow\u2019s)', dm_permission: false, options: [
  { type: 3, name: 'day', description: 'Which day', required: false, choices: [{ name: 'Today', value: 'today' }, { name: 'Tomorrow', value: 'tomorrow' }] }] };
export const ledgerWeatherCommand = { name: 'ledger-weather', description: 'Staff: set the weather for a story event', default_member_permissions: '0', dm_permission: false, options: [
  { type: 1, name: 'set', description: 'Force the weather, starting with the current 6-hour period', options: [
    { type: 3, name: 'type', description: 'Weather', required: true, choices: typeChoices },
    { type: 4, name: 'hours', description: 'How long (rounded up to 6-hour periods). Default 6.', required: false, min_value: 1, max_value: 168 },
    { type: 3, name: 'reason', description: 'Note for the staff log', required: false, max_length: 200 }] },
  { type: 1, name: 'clear', description: 'End the forced weather and go back to the normal weather' },
  { type: 1, name: 'status', description: 'Show this server\u2019s climate, today\u2019s weather and any forced weather' }] };
export const WEATHER_COMMANDS = new Set(['weather', 'ledger-weather']);

const periodTime = p => `<t:${p * PERIOD_SECONDS}:f>`;
export const svarCommand = override => `!svar weather_override ${override ? JSON.stringify({ type: override.type, from: override.from, to: override.to }) : '{}'}`;
const climateLine = settings => { const k = serverClimate(settings), c = CLIMATES[k]; return `${c.label} (like ${c.basedOn})`; };

// ctx: { store, report(payload), refreshPost(day), name, time }
export async function handleWeather(interaction, ledger, guildId, ctx) {
  const settings = await serverSettings(ledger, guildId), time = ctx.time ?? Date.now();
  const p = periodOf(time), today = fdiv(p, 4), name = ctx.name;
  if (interaction.commandName === 'weather') {
    const tomorrow = interaction.options.getString('day') === 'tomorrow';
    const w = await serverWeather(ctx.store, guildId, settings, today + (tomorrow ? 1 : 0));
    return message(weatherCard(w, { name, heading: `${tomorrow ? 'tomorrow' : 'today'}, ${dateLabel(w)}`, now: tomorrow ? null : p % 4 }));
  }
  const member = await interaction.guild.members.fetch(interaction.user.id);
  if (!staffAllowed(member, await staffRoles(ledger, guildId))) throw new UserError('Only administrators or configured moderator roles can change the weather.');
  const sub = interaction.options.getSubcommand(), by = interaction.user.id;
  if (sub === 'status') {
    const o = await ctx.store.override(guildId, p), w = await serverWeather(ctx.store, guildId, settings, today);
    return message([card({ title: '🌦️ Weather setup', tone: 'info', description: weatherOn(settings) ? `Posts daily at midnight UTC in <#${settings.weather_channel}>.` : 'Daily posts are off. Set the Weather channel with `/ledger-setup channel` to turn them on.', fields: [
      { name: 'Climate', value: climateLine(settings), inline: true },
      { name: 'Forced weather', value: o ? `${typeName(o.type)} from ${periodTime(o.from)} until ${periodTime(o.to + 1)} (set by <@${o.by}>)${o.reason ? `\n${clean(o.reason)}` : ''}` : 'None' },
      ...(o ? [{ name: 'Avrae', value: `If this server uses the \`!weather\` alias, it matches once this has been run:\n\`${svarCommand(o)}\`` }] : [])] }),
      weatherCard(w, { name, now: p % 4 })]);
  }
  if (sub === 'clear') {
    const had = await ctx.store.clearOverride(guildId, by);
    if (!had) return message(card({ title: 'Nothing to clear', description: 'The weather isn\u2019t forced right now.', tone: 'neutral' }));
    await ctx.refreshPost?.(today).catch(() => {});
    await ctx.report?.(message(card({ title: '🌦️ Forced weather cleared', description: `By <@${by}>. The normal weather is back.`, tone: 'neutral' }))).catch(() => {});
    return message(card({ title: '✅ Forced weather cleared', tone: 'success', description: `The normal weather is back, and today\u2019s post is updated.\n\nIf this server uses the \`!weather\` alias, run this so Avrae matches:\n\`${svarCommand(null)}\`` }));
  }
  const type = interaction.options.getString('type', true);
  if (!TYPES[type]) throw new UserError('Pick a weather type from the list.');
  const hours = interaction.options.getInteger('hours') ?? 6, reason = interaction.options.getString('reason')?.trim() || null;
  const o = await ctx.store.setOverride(guildId, { type, from: p, to: p + Math.ceil(hours / 6) - 1, by, reason });
  for (let d = today; d <= fdiv(o.to, 4); d++) await ctx.refreshPost?.(d).catch(() => {});
  await ctx.report?.(message(card({ title: '🌦️ Weather forced', description: `${typeName(type)} • by <@${by}>`, tone: 'pending', fields: [
    { name: 'From', value: periodTime(o.from), inline: true }, { name: 'Until', value: periodTime(o.to + 1), inline: true }, ...(reason ? [{ name: 'Reason', value: clean(reason) }] : [])] }))).catch(() => {});
  return message(card({ title: '✅ Weather set', tone: 'success', description: `${typeName(type)} from ${periodTime(o.from)} until ${periodTime(o.to + 1)}. Today\u2019s post is updated.\n\nIf this server uses the \`!weather\` alias, run this so Avrae matches:\n\`${svarCommand(o)}\``, fields: CLIMATES[serverClimate(settings)].seasons && !Object.values(CLIMATES[serverClimate(settings)].seasons).some(l => weightOf(l, type) > 0) ? [{ name: 'Heads up', value: `${TYPES[type][1]} never happens naturally in this server\u2019s climate (${climateLine(settings)}). Fine for a story event.` }] : [] }));
}
export { CLIMATE_KEYS };
