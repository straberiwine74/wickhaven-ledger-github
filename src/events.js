// Events (/ledger-event): a host posts an event, players sign up with buttons, and the
// Ledger keeps the roster and waitlist, gives everyone who's in a role made just for that
// event (so the host can ping only them), and posts one reminder before it starts.
// Signups lock at the start time; the role lasts until the host ends or deletes the event,
// because play-by-post events run long after they start.
import { randomBytes } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits as P } from 'discord.js';
import { UserError, staffAllowed } from './admin.js';
import { settingValue } from './guild-settings.js';
import { linkChannels, unlinkChannels } from './approval-welcome.js';
import { moveProblems, copyThread, addMembers, download } from './event-move.js';
import { card, message, notice, clean, fitLines } from './ui.js';

export const eventSchema = [
  `CREATE TABLE IF NOT EXISTS ledger_events (
    guild_id text NOT NULL, event_no integer NOT NULL, host_id text NOT NULL, title text NOT NULL,
    description text NOT NULL, location text, starts_at timestamptz NOT NULL, timezone text NOT NULL,
    max_players integer, channel_id text NOT NULL, message_id text, image_name text, role_id text,
    reminder_minutes integer, reminded_at timestamptz, reminder_tries integer NOT NULL DEFAULT 0,
    status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','ended','cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz, closed_by text,
    PRIMARY KEY (guild_id, event_no))`,
  `CREATE INDEX IF NOT EXISTS ledger_events_open ON ledger_events (status, starts_at)`,
  `CREATE TABLE IF NOT EXISTS ledger_event_signups (
    guild_id text NOT NULL, event_no integer NOT NULL, player_id text NOT NULL,
    response text NOT NULL CHECK (response IN ('going','waitlist','declined','tentative')),
    responded_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (guild_id, event_no, player_id),
    FOREIGN KEY (guild_id, event_no) REFERENCES ledger_events (guild_id, event_no) ON DELETE CASCADE)`,
  `CREATE TABLE IF NOT EXISTS ledger_event_hosts (player_id text PRIMARY KEY, timezone text NOT NULL)`
];

export const REMINDERS = [['No reminder', -1], ['When it starts', 0], ['15 minutes before', 15], ['30 minutes before', 30], ['1 hour before', 60], ['3 hours before', 180], ['12 hours before', 720], ['1 day before', 1440]];
export const DEFAULT_REMINDER = 60;
const MAX_PLAYERS = 100;
export const eventsOn = settings => Boolean(settings?.event_channel);

// ---- Dates and time zones ----
export function validZone(zone) {
  try { return new Intl.DateTimeFormat('en-US', { timeZone: String(zone).trim() }).resolvedOptions().timeZone; } catch { return null; }
}
function wallClock(ms, zone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', weekday: 'short' }).formatToParts(ms).map(p => [p.type, p.value]));
  return { y: +parts.year, mo: +parts.month, d: +parts.day, h: +parts.hour, mi: +parts.minute, wd: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday) };
}
// The moment a clock in `zone` shows this date and time (daylight saving included).
function toInstant({ y, mo, d, h, mi }, zone) {
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 2; i++) { const w = wallClock(t, zone); t += want - Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi); }
  return t;
}
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WHEN_HELP = 'Write the date and time like `12/28/2026 10:00 AM`, `Dec 28 7pm`, `tomorrow 7:30 pm` or `Friday 8pm`.';
// Dates are month/day/year. Without a year, the next time that date comes around is used.
export function parseWhen(input, zone, now = Date.now()) {
  const text = String(input ?? '').toLowerCase().replace(/,/g, ' ').replace(/\bat\b/g, ' ').replace(/\s+/g, ' ').trim();
  const fail = why => { throw new UserError(`${why} ${WHEN_HELP}`); };
  const time = /(?:^| )(\d{1,2})(?::(\d{2}))? ?([ap])\.?m\.?$/.exec(text) ?? /(?:^| )(\d{1,2}):(\d{2})$/.exec(text);
  if (!time) fail('The Ledger couldn\u2019t find a time in that (add AM or PM).');
  let h = +time[1]; const mi = +(time[2] ?? 0);
  if (time[3] ? h < 1 || h > 12 : h > 23) fail('That time isn\u2019t valid.');
  if (mi > 59) fail('That time isn\u2019t valid.');
  if (time[3]) h = h % 12 + (time[3] === 'p' ? 12 : 0);
  const datePart = text.slice(0, time.index).trim(), today = wallClock(now, zone);
  let y = null, mo, d, m;
  const plusDays = n => { const t = new Date(Date.UTC(today.y, today.mo - 1, today.d + n)); y = t.getUTCFullYear(); mo = t.getUTCMonth() + 1; d = t.getUTCDate(); };
  if (datePart === 'today' || datePart === 'tonight') plusDays(0);
  else if (datePart === 'tomorrow') plusDays(1);
  else if ((m = /^(sun|mon|tue|wed|thu|fri|sat)[a-z]*$/.exec(datePart))) {
    let ahead = (WEEKDAYS.indexOf(m[1]) - today.wd + 7) % 7;
    if (!ahead && h * 60 + mi <= today.h * 60 + today.mi) ahead = 7;
    plusDays(ahead);
  } else {
    const bare = datePart.replace(/^(sun|mon|tue|wed|thu|fri|sat)[a-z]* /, '');
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(bare))) [y, mo, d] = [+m[1], +m[2], +m[3]];
    else if ((m = /^(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}|\d{2}))?$/.exec(bare))) { mo = +m[1]; d = +m[2]; y = m[3] ? +m[3] + (m[3].length === 2 ? 2000 : 0) : null; }
    else if ((m = /^([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?(?: (\d{4}))?$/.exec(bare)) && MONTHS.includes(m[1].slice(0, 3))) { mo = MONTHS.indexOf(m[1].slice(0, 3)) + 1; d = +m[2]; y = m[3] ? +m[3] : null; }
    else fail(datePart ? 'The Ledger couldn\u2019t read that date.' : 'Add a date too.');
  }
  const real = year => { const t = new Date(Date.UTC(year, mo - 1, d)); return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d; };
  let when;
  if (y === null) {
    if (!real(today.y) && !real(today.y + 1)) fail('That date doesn\u2019t exist.');
    when = real(today.y) ? toInstant({ y: today.y, mo, d, h, mi }, zone) : -Infinity;
    if (when <= now && real(today.y + 1)) when = toInstant({ y: today.y + 1, mo, d, h, mi }, zone);
  } else {
    if (!real(y)) fail('That date doesn\u2019t exist.');
    when = toInstant({ y, mo, d, h, mi }, zone);
  }
  if (when <= now) fail(`That time has already passed (${zone}).`);
  if (when > now + 2 * 366 * 86400000) fail('Events can be at most 2 years away.');
  return new Date(when);
}
export function formatWhen(date, zone) {
  const w = wallClock(new Date(date).getTime(), zone);
  return `${w.mo}/${w.d}/${w.y} ${w.h % 12 || 12}:${String(w.mi).padStart(2, '0')} ${w.h < 12 ? 'AM' : 'PM'}`;
}
const unix = d => Math.floor(new Date(d).getTime() / 1000);

// ---- Database ----
export class EventStore {
  constructor(pool) { this.pool = pool; this.posts = new Set(); }
  async init() {
    for (const sql of eventSchema) await this.pool.query(sql);
    this.posts = new Set((await this.pool.query("SELECT message_id FROM ledger_events WHERE status='open' AND message_id IS NOT NULL")).rows.map(r => r.message_id));
  }
  async #tx(work) {
    const db = await this.pool.connect();
    try { await db.query('BEGIN'); const r = await work(db); await db.query('COMMIT'); return r; }
    catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
    finally { db.release(); }
  }
  async create(e) {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return (await this.pool.query(`INSERT INTO ledger_events (guild_id,event_no,host_id,title,description,location,starts_at,timezone,max_players,channel_id,image_name,reminder_minutes,reminded_at)
          VALUES ($1,(SELECT COALESCE(MAX(event_no),0)+1 FROM ledger_events WHERE guild_id=$1),$2,$3,$4,$5,$6::timestamptz,$7,$8,$9,$10,$11,$12::timestamptz) RETURNING *`,
        [e.guildId, e.hostId, e.title, e.description, e.location, e.startsAt.toISOString(), e.timezone, e.max, e.channelId, e.imageName ?? null, e.reminder, e.skipReminder ? new Date().toISOString() : null])).rows[0];
      } catch (err) { if (err.code !== '23505' || attempt === 4) throw err; }
    }
  }
  async edit(guildId, no, e) {
    return (await this.pool.query(`UPDATE ledger_events SET title=$3, description=$4, location=$5, starts_at=$6::timestamptz, timezone=$7, max_players=$8, reminder_minutes=$9, image_name=COALESCE($10,image_name),
      reminder_tries=0, reminded_at=CASE WHEN $11 THEN now() WHEN starts_at IS DISTINCT FROM $6::timestamptz OR reminder_minutes IS DISTINCT FROM $9 THEN NULL ELSE reminded_at END
      WHERE guild_id=$1 AND event_no=$2 AND status='open' RETURNING *`,
    [guildId, no, e.title, e.description, e.location, e.startsAt.toISOString(), e.timezone, e.max, e.reminder, e.imageName ?? null, Boolean(e.skipReminder)])).rows[0] ?? null;
  }
  async setPost(ev, messageId) { await this.pool.query('UPDATE ledger_events SET message_id=$3 WHERE guild_id=$1 AND event_no=$2', [ev.guild_id, ev.event_no, messageId]); this.posts.add(messageId); }
  // Points an open event at its new post, but only if it still has the old one. Everything else about
  // the event stays as it is. `posts` changes with it, so deleting the old post can't cancel the event.
  async movePost(ev, { channelId, messageId, imageName = ev.image_name }) {
    const moved = (await this.pool.query("UPDATE ledger_events SET channel_id=$4, message_id=$5, image_name=$6 WHERE guild_id=$1 AND event_no=$2 AND message_id=$3 AND status='open' RETURNING *", [ev.guild_id, ev.event_no, ev.message_id, channelId, messageId, imageName])).rows[0] ?? null;
    if (moved) { this.posts.add(messageId); this.posts.delete(ev.message_id); }
    return moved;
  }
  async setRole(ev, roleId) { await this.pool.query('UPDATE ledger_events SET role_id=$3 WHERE guild_id=$1 AND event_no=$2', [ev.guild_id, ev.event_no, roleId]); }
  async discard(ev) { await this.pool.query('DELETE FROM ledger_events WHERE guild_id=$1 AND event_no=$2 AND message_id IS NULL', [ev.guild_id, ev.event_no]); }
  async get(guildId, no) { return (await this.pool.query('SELECT * FROM ledger_events WHERE guild_id=$1 AND event_no=$2', [guildId, no])).rows[0] ?? null; }
  async open(guildId) { return (await this.pool.query("SELECT * FROM ledger_events WHERE guild_id=$1 AND status='open' AND message_id IS NOT NULL ORDER BY starts_at", [guildId])).rows; }
  async byPost(messageId) { return (await this.pool.query("SELECT * FROM ledger_events WHERE message_id=$1 AND status='open'", [messageId])).rows[0] ?? null; }
  async signups(ev) { return (await this.pool.query('SELECT player_id,response FROM ledger_event_signups WHERE guild_id=$1 AND event_no=$2 ORDER BY responded_at, player_id', [ev.guild_id, ev.event_no])).rows; }
  async signedUpTo(guildId, playerId) {
    return (await this.pool.query(`SELECT e.* FROM ledger_events e JOIN ledger_event_signups s USING (guild_id,event_no) WHERE e.guild_id=$1 AND s.player_id=$2 AND e.status='open'`, [guildId, playerId])).rows;
  }
  // Saves one player's answer and moves the waitlist up. want: going | declined | tentative | null (off the list).
  // Locks the event first, so two players can't both take the last spot. force: a host adding
  // someone, which skips the limit and the start-time lock.
  async respond({ guildId, no, playerId, want, toggle = false, force = false, now = new Date() }) {
    return this.#tx(async db => {
      const ev = (await db.query('SELECT * FROM ledger_events WHERE guild_id=$1 AND event_no=$2 FOR UPDATE', [guildId, no])).rows[0];
      if (!ev || ev.status !== 'open') return { closed: true };
      const started = new Date(ev.starts_at) <= now;
      const before = (await db.query('SELECT response FROM ledger_event_signups WHERE guild_id=$1 AND event_no=$2 AND player_id=$3', [guildId, no, playerId])).rows[0]?.response ?? null;
      let after = want;
      if (toggle && (before === want || (want === 'going' && before === 'waitlist'))) after = null;
      if (after === 'going' && before !== 'going' && !force) {
        if (started) return { event: ev, before, after: before, locked: true, promoted: [] };
        const going = (await db.query("SELECT count(*)::integer AS n FROM ledger_event_signups WHERE guild_id=$1 AND event_no=$2 AND response='going'", [guildId, no])).rows[0].n;
        if (ev.max_players && going >= ev.max_players) after = 'waitlist';
      }
      if (after === null) await db.query('DELETE FROM ledger_event_signups WHERE guild_id=$1 AND event_no=$2 AND player_id=$3', [guildId, no, playerId]);
      else if (after !== before) await db.query(`INSERT INTO ledger_event_signups (guild_id,event_no,player_id,response,responded_at) VALUES ($1,$2,$3,$4,clock_timestamp())
        ON CONFLICT (guild_id,event_no,player_id) DO UPDATE SET response=EXCLUDED.response, responded_at=EXCLUDED.responded_at`, [guildId, no, playerId, after]);
      return { event: ev, before, after, promoted: started ? [] : await this.#promote(db, ev) };
    });
  }
  async promote(guildId, no, now = new Date()) {
    return this.#tx(async db => {
      const ev = (await db.query('SELECT * FROM ledger_events WHERE guild_id=$1 AND event_no=$2 FOR UPDATE', [guildId, no])).rows[0];
      return !ev || ev.status !== 'open' || new Date(ev.starts_at) <= now ? [] : this.#promote(db, ev);
    });
  }
  async #promote(db, ev) {
    const args = [ev.guild_id, ev.event_no];
    const going = (await db.query("SELECT count(*)::integer AS n FROM ledger_event_signups WHERE guild_id=$1 AND event_no=$2 AND response='going'", args)).rows[0].n;
    const room = ev.max_players ? Math.max(0, ev.max_players - going) : 1000;
    if (!room) return [];
    const next = (await db.query(`SELECT player_id FROM ledger_event_signups WHERE guild_id=$1 AND event_no=$2 AND response='waitlist' ORDER BY responded_at, player_id LIMIT ${room}`, args)).rows.map(r => r.player_id);
    for (const id of next) await db.query("UPDATE ledger_event_signups SET response='going' WHERE guild_id=$1 AND event_no=$2 AND player_id=$3", [...args, id]);
    return next;
  }
  // Only the first caller gets the event back, so an event can't be closed twice.
  async close(guildId, no, status, by) {
    const ev = (await this.pool.query("UPDATE ledger_events SET status=$3, closed_by=$4, closed_at=now() WHERE guild_id=$1 AND event_no=$2 AND status='open' RETURNING *", [guildId, no, status, by])).rows[0] ?? null;
    if (ev?.message_id) this.posts.delete(ev.message_id);
    return ev;
  }
  async due(guildId, now = new Date()) {
    return (await this.pool.query(`SELECT * FROM ledger_events WHERE guild_id=$1 AND status='open' AND message_id IS NOT NULL AND reminder_minutes IS NOT NULL AND reminded_at IS NULL
      AND starts_at - make_interval(mins => reminder_minutes) <= $2::timestamptz ORDER BY starts_at`, [guildId, now.toISOString()])).rows;
  }
  async claimReminder(ev) { return ((await this.pool.query('UPDATE ledger_events SET reminded_at=now(), reminder_tries=reminder_tries+1 WHERE guild_id=$1 AND event_no=$2 AND reminded_at IS NULL RETURNING reminder_tries', [ev.guild_id, ev.event_no])).rows[0]?.reminder_tries) ?? null; }
  async releaseReminder(ev) { await this.pool.query('UPDATE ledger_events SET reminded_at=NULL WHERE guild_id=$1 AND event_no=$2', [ev.guild_id, ev.event_no]); }
  async zone(playerId) { return (await this.pool.query('SELECT timezone FROM ledger_event_hosts WHERE player_id=$1', [playerId])).rows[0]?.timezone ?? null; }
  async saveZone(playerId, zone) { await this.pool.query('INSERT INTO ledger_event_hosts (player_id,timezone) VALUES ($1,$2) ON CONFLICT (player_id) DO UPDATE SET timezone=EXCLUDED.timezone', [playerId, zone]); }
}

// ---- The event post ----
export const jump = ev => `https://discord.com/channels/${ev.guild_id}/${ev.channel_id}/${ev.message_id}`;
export function eventPayload(ev, signups) {
  const who = r => signups.filter(s => s.response === r).map(s => `<@${s.player_id}>`);
  const going = who('going'), declined = who('declined'), tentative = who('tentative'), waitlist = who('waitlist');
  const list = ids => ids.length ? fitLines(ids) : '—';
  const open = ev.status === 'open';
  const embed = card({
    title: `${open ? '📅' : ev.status === 'ended' ? '🏁 Ended:' : '🚫 Cancelled:'} ${ev.title}`, description: ev.description, tone: open ? 'warning' : 'neutral',
    fields: [
      { name: 'Time', value: `<t:${unix(ev.starts_at)}:F>${open ? `\n🕙 <t:${unix(ev.starts_at)}:R>` : ''}` },
      { name: 'Location', value: ev.location },
      { name: `✅ Accepted (${going.length}${ev.max_players ? `/${ev.max_players}` : ''})`, value: list(going), inline: true },
      { name: `❌ Declined (${declined.length})`, value: list(declined), inline: true },
      { name: `❔ Tentative (${tentative.length})`, value: list(tentative), inline: true },
      ...(waitlist.length ? [{ name: `⏳ Waitlist (${waitlist.length})`, value: list(waitlist) }] : []),
      { name: 'Host', value: `<@${ev.host_id}>`, inline: true },
      ...(open && ev.role_id ? [{ name: 'Party role', value: `<@&${ev.role_id}>`, inline: true }] : [])
    ], footer: `Event ${ev.event_no}`
  });
  if (ev.image_name) embed.image = { url: `attachment://${ev.image_name}` };
  const button = (action, emoji, style, label) => { const b = new ButtonBuilder().setCustomId(`event:${action}:${ev.event_no}`).setStyle(style); if (emoji) b.setEmoji(emoji); if (label) b.setLabel(label); return b; };
  const components = open ? [new ActionRowBuilder().addComponents(button('going', '✅', ButtonStyle.Secondary), button('declined', '❌', ButtonStyle.Secondary), button('tentative', '❔', ButtonStyle.Secondary),
    button('edit', null, ButtonStyle.Primary, 'Edit'), button('delete', null, ButtonStyle.Danger, 'Delete'))] : [];
  return { embeds: [embed], components, allowedMentions: { parse: [] } };
}

// ---- Slash command and form ----
const eventOpt = { type: 4, name: 'event', description: 'Pick the event', required: true, autocomplete: true, min_value: 1 };
const playerOpt = description => ({ type: 6, name: 'player', description, required: true });
const extras = [
  { type: 11, name: 'image', description: 'Picture for the post (PNG, JPG, GIF or WebP, up to 8 MB)', required: false },
  { type: 4, name: 'reminder', description: 'When to ping everyone who accepted (new events: 1 hour before)', required: false, choices: REMINDERS.map(([name, value]) => ({ name, value })) },
  { type: 3, name: 'timezone', description: 'Time zone you\u2019ll write the time in; the Ledger remembers your last one', required: false, autocomplete: true, max_length: 60 }
];
export const eventCommand = {
  name: 'ledger-event', description: 'Post events, track who\u2019s coming and remind them', dm_permission: false,
  options: [
    { type: 1, name: 'create', description: 'Post a new event (opens a form)', options: [...extras,
      { type: 8, name: 'ping', description: 'Role to ping when the event is posted', required: false },
      { type: 7, name: 'channel', description: 'Post somewhere other than the event channel', required: false, channel_types: [0, 5] }] },
    { type: 1, name: 'edit', description: 'Change an event (opens the form filled in)', options: [eventOpt, ...extras] },
    { type: 1, name: 'list', description: 'See upcoming and running events, and the ones you\u2019re in' },
    { type: 1, name: 'add', description: 'Hosts: add a player, even if it\u2019s full or has started', options: [eventOpt, playerOpt('Player to add')] },
    { type: 1, name: 'remove', description: 'Hosts: take a player off the event', options: [eventOpt, playerOpt('Player to remove')] },
    { type: 1, name: 'move', description: 'Hosts: move an event and its whole thread to another channel', options: [eventOpt,
      { type: 7, name: 'channel', description: 'Where to move it', required: true, channel_types: [0, 5] }] },
    { type: 1, name: 'end', description: 'Hosts: the event is over; saves the roster and removes its role', options: [eventOpt] },
    { type: 1, name: 'delete', description: 'Hosts: cancel an event and delete its post and role', options: [eventOpt] }
  ]
};
const one = s => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
export function eventForm(customId, { ev = null, zone, guild }) {
  const input = o => ({ type: 1, components: [{ type: 4, required: true, ...o, ...(o.value ? {} : { value: undefined }) }] });
  return { custom_id: customId, title: ev ? `Edit event ${ev.event_no}` : 'New event', components: [
    input({ custom_id: 'title', label: 'Title', style: 1, max_length: 200, value: ev?.title }),
    input({ custom_id: 'description', label: 'Description', style: 2, max_length: 3000, value: ev ? unlinkChannels(ev.description, guild).slice(0, 3000) : undefined, placeholder: 'What it\u2019s about, level range, format. #channel-name becomes a link.' }),
    input({ custom_id: 'when', label: `Date and time (${zone})`.slice(0, 45), style: 1, max_length: 60, value: ev ? formatWhen(ev.starts_at, zone) : undefined, placeholder: '12/28/2026 10:00 AM  or  Friday 8pm' }),
    input({ custom_id: 'max', label: 'Player limit (blank = no limit)', style: 1, required: false, max_length: 3, value: ev?.max_players ? String(ev.max_players) : undefined }),
    input({ custom_id: 'location', label: 'Location (optional)', style: 1, required: false, max_length: 200, value: ev?.location ? unlinkChannels(ev.location, guild).slice(0, 200) : undefined, placeholder: '#channel-name or a place' })
  ] };
}
const FIELDS = [['title', 'Title'], ['description', 'Description'], ['when', 'Date and time'], ['max', 'Player limit'], ['location', 'Location']];
export function readForm(fields, { zone, guild, now = Date.now(), keepStart = null }) {
  const get = k => fields.getTextInputValue(k) ?? '';
  const title = one(get('title')), description = linkChannels(get('description').trim(), guild), location = linkChannels(one(get('location')), guild) || null, max = get('max').trim();
  if (!title || !description) throw new UserError('An event needs a title and a description.');
  if (description.length > 4000) throw new UserError('The description is too long once channel links are added. Shorten it a little.');
  if (max && (!/^\d+$/.test(max) || +max < 1 || +max > MAX_PLAYERS)) throw new UserError(`The player limit must be a whole number from 1 to ${MAX_PLAYERS}, or blank.`);
  // An event that already started can still be edited, as long as its time isn't touched.
  const unchanged = keepStart && one(get('when')) === formatWhen(keepStart, zone);
  return { title, description, location, max: max ? +max : null, startsAt: unchanged ? new Date(keepStart) : parseWhen(get('when'), zone, now), timezone: zone };
}
const IMAGES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
export function checkImage(a) {
  if (!a) return null;
  const ext = IMAGES[String(a.contentType ?? '').split(';')[0]];
  if (!ext) throw new UserError('The picture must be a PNG, JPG, GIF or WebP.');
  if (a.size > 8 * 1024 * 1024) throw new UserError('The picture must be 8 MB or smaller.');
  return { url: a.url, name: `event-${randomBytes(4).toString('hex')}.${ext}` };
}

// Everything that touches Discord. settingsFor(guildId) gives that server's settings;
// report(guildId, payload) posts to its staff log. sceneMoved({ guildId, from, to }) is told when an
// event's thread is replaced. get(url, limit) downloads a file; clock() is the time.
export class EventBoard {
  constructor({ store, client, settingsFor, report, sceneMoved = async () => {}, get = download, clock = Date.now }) {
    Object.assign(this, { store, client, settingsFor, report, sceneMoved, get, clock });
    this.drafts = new Map(); this.queues = new Map();
    this.moving = new Set(); this.copyHooks = new Set();
  }
  // One change at a time per event, so roles and the post always match the latest roster.
  #inOrder(guildId, no, work) {
    const key = `${guildId}:${no}`, run = (this.queues.get(key) ?? Promise.resolve()).then(work);
    const tail = run.catch(() => {}).then(() => { if (this.queues.get(key) === tail) this.queues.delete(key); });
    this.queues.set(key, tail);
    return run;
  }
  async #warn(guildId, title, text) { await this.report(guildId, notice(title, text, 'warning')).catch(() => {}); }
  zoneFor = async (playerId, settings) => await this.store.zone(playerId) ?? settingValue(settings, 'event_timezone');

  isStaff(interaction, settings) { return Boolean(interaction.member && staffAllowed(interaction.member, settings.staff_roles ?? [])); }
  canHost(interaction, settings) { return this.isStaff(interaction, settings) || (settings.event_host_roles ?? []).some(id => interaction.member?.roles?.cache?.has(id)); }
  async #managed(interaction, no, settings) {
    const ev = await this.store.get(interaction.guildId, no);
    if (!ev || ev.status !== 'open') throw new UserError('That event isn\u2019t open. Pick one from the list.');
    if (ev.host_id !== interaction.user.id && !this.isStaff(interaction, settings)) throw new UserError('Only this event\u2019s host or staff can do that.');
    return ev;
  }

  // ---- Roles ----
  async #makeRole(ev) {
    const guild = await this.client.guilds.fetch(ev.guild_id);
    const role = await guild.roles.create({ name: `📅 ${ev.title}`.slice(0, 100), mentionable: true, permissions: [], reason: `Ledger event ${ev.event_no}` });
    await this.store.setRole(ev, role.id);
    ev.role_id = role.id;
    return role;
  }
  async #setRole(ev, playerId, on) {
    if (!ev.role_id) return;
    const member = async id => (await this.client.guilds.fetch(ev.guild_id)).members.fetch(id);
    try {
      const m = await member(playerId);
      if (on) await m.roles.add(ev.role_id, `Ledger event ${ev.event_no}`); else await m.roles.remove(ev.role_id, `Ledger event ${ev.event_no}`);
    } catch (e) {
      if (e?.code === 10007 || (e?.code === 10011 && !on)) return; // they left the server, or the role is already gone
      if (e?.code === 10011) { // someone deleted the role: make a new one for everybody
        try {
          await this.#makeRole(ev);
          for (const s of await this.store.signups(ev)) if (s.response === 'going') await (await member(s.player_id)).roles.add(ev.role_id).catch(() => {});
          return;
        } catch (again) { e = again; }
      }
      console.error(`Event role could not be changed: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`);
      await this.#warn(ev.guild_id, 'Event role not changed', `The Ledger couldn\u2019t ${on ? 'give' : 'remove'} the party role for **${clean(ev.title)}** ${on ? 'to' : 'from'} <@${playerId}>. Their signup is saved. Check that the Ledger has **Manage Roles**.`);
    }
  }
  async #deleteRole(ev) {
    if (!ev.role_id) return;
    try { await (await this.client.guilds.fetch(ev.guild_id)).roles.delete(ev.role_id, `Ledger event ${ev.event_no} closed`); }
    catch (e) { if (e?.code !== 10011) await this.#warn(ev.guild_id, 'Event role not removed', `Delete the role for **${clean(ev.title)}** (<@&${ev.role_id}>) by hand in Server Settings → Roles.`); }
  }

  // ---- Post ----
  async #refresh(guildId, no, image = null) {
    const ev = await this.store.get(guildId, no);
    if (!ev?.message_id) return ev;
    const post = await (await this.client.channels.fetch(ev.channel_id)).messages.fetch(ev.message_id);
    await post.edit({ ...eventPayload(ev, await this.store.signups(ev)), ...(image ? { attachments: [], files: [{ attachment: image.url, name: image.name }] } : {}) });
    return ev;
  }
  // The signup is already saved, so a post that can't be edited is only logged.
  async #refreshQuietly(guildId, no) { await this.#refresh(guildId, no).catch(e => console.error(`Event post could not be updated: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`)); }
  async #afterChange(ev, playerId, r) {
    if ((r.before === 'going') !== (r.after === 'going')) await this.#setRole(ev, playerId, r.after === 'going');
    await this.#welcomeIn(ev, r.promoted);
    await this.#refreshQuietly(ev.guild_id, ev.event_no);
  }
  async #welcomeIn(ev, promoted) {
    for (const id of promoted) {
      await this.#setRole(ev, id, true);
      await this.client.users.fetch(id).then(u => u.send(message(card({ title: '🎉 A spot opened up', description: `You\u2019re off the waitlist and in for **[${clean(ev.title)}](${jump(ev)})**, <t:${unix(ev.starts_at)}:F>.\nCan\u2019t make it anymore? Click ❌ on the event post.`, tone: 'success' })))).catch(() => {});
    }
  }

  async create(interaction, draft, values) {
    const guildId = interaction.guildId, notes = [];
    const passed = draft.reminder !== null && values.startsAt.getTime() - draft.reminder * 60000 <= Date.now();
    const ev = await this.store.create({ guildId, hostId: interaction.user.id, ...values, channelId: draft.channelId, imageName: draft.image?.name, reminder: draft.reminder, skipReminder: passed });
    try { await this.#makeRole(ev); }
    catch (e) { console.error(`Event role could not be created: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`); notes.push('⚠️ The party role couldn\u2019t be made (the Ledger needs **Manage Roles**). The reminder will mention each player instead.'); }
    let post;
    try {
      const channel = await this.client.channels.fetch(draft.channelId);
      post = await channel.send({ ...eventPayload(ev, []), ...(draft.pingId ? { content: `<@&${draft.pingId}>`, allowedMentions: { parse: [], roles: [draft.pingId] } } : {}), ...(draft.image ? { files: [{ attachment: draft.image.url, name: draft.image.name }] } : {}) });
    } catch (e) {
      console.error(`Event could not be posted: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`);
      await this.#deleteRole(ev); await this.store.discard(ev);
      throw new UserError(`The Ledger couldn\u2019t post in <#${draft.channelId}>. It needs View Channel, Send Messages, Embed Links${draft.image ? ' and Attach Files' : ''} there.`);
    }
    await this.store.setPost(ev, post.id); ev.message_id = post.id;
    await this.store.saveZone(interaction.user.id, values.timezone);
    notes.push(this.#reminderNote(ev, passed));
    return message(card({ title: '📅 Event posted', description: `**[${clean(ev.title)}](${jump(ev)})** in <#${ev.channel_id}>`, tone: 'success', fields: [
      { name: 'Check the time', value: `<t:${unix(ev.starts_at)}:F> (your time)\nYou wrote it in ${ev.timezone}. Wrong? Click **Edit** on the post.` },
      ...(ev.role_id ? [{ name: 'Party role', value: `Everyone who accepts gets <@&${ev.role_id}>. Ping it in your quest thread to reach only them.` }] : []),
      { name: 'Reminder', value: notes.join('\n') },
      { name: 'When it\u2019s over', value: 'Run `/ledger-event end`. The role stays until then.' }] }));
  }
  #reminderNote(ev, passed) {
    if (ev.reminder_minutes === null) return 'No reminder.';
    if (passed) return 'The reminder time has already passed, so no reminder will post.';
    return `Pings the party <t:${unix(ev.starts_at) - ev.reminder_minutes * 60}:F>.`;
  }
  async edit(interaction, ev, values, { image, reminder }) {
    return this.#inOrder(ev.guild_id, ev.event_no, async () => {
      const passed = reminder !== null && values.startsAt.getTime() - reminder * 60000 <= Date.now();
      // A reminder that already went out doesn't need the "already passed" note.
      const same = new Date(ev.starts_at).getTime() === values.startsAt.getTime() && ev.reminder_minutes === reminder;
      const saved = await this.store.edit(ev.guild_id, ev.event_no, { ...values, reminder, imageName: image?.name, skipReminder: passed && !same });
      if (!saved) throw new UserError('That event isn\u2019t open anymore.');
      await this.store.saveZone(interaction.user.id, values.timezone);
      if (saved.role_id && saved.title !== ev.title) await this.client.guilds.fetch(ev.guild_id).then(g => g.roles.edit(saved.role_id, { name: `📅 ${saved.title}`.slice(0, 100) })).catch(() => {});
      await this.#welcomeIn(saved, await this.store.promote(ev.guild_id, ev.event_no));
      try { await this.#refresh(ev.guild_id, ev.event_no, image); }
      catch (e) { console.error(`Event post could not be updated: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`); throw new UserError('Your changes are saved, but the post couldn\u2019t be updated. Check that the Ledger can still see that channel, then edit it again.'); }
      return message(card({ title: '✅ Event updated', description: `**[${clean(saved.title)}](${jump(saved)})**`, tone: 'success', fields: [{ name: 'Starts', value: `<t:${unix(saved.starts_at)}:F>` }, { name: 'Reminder', value: same && saved.reminded_at ? 'Already sent.' : this.#reminderNote(saved, passed) }] }));
    });
  }
  // onlyPost: close it only if this is still its post (it may have just moved).
  async close(guildId, no, status, by, { removePost = false, onlyPost = null } = {}) {
    return this.#inOrder(guildId, no, async () => {
      if (onlyPost && (await this.store.get(guildId, no))?.message_id !== onlyPost) return null;
      const ev = await this.store.close(guildId, no, status, by);
      if (!ev) throw new UserError('That event is already closed.');
      await this.#deleteRole(ev);
      const signups = await this.store.signups(ev), going = signups.filter(s => s.response === 'going');
      if (removePost) await this.client.channels.fetch(ev.channel_id).then(c => c.messages.delete(ev.message_id)).catch(e => { if (e?.code !== 10008) console.error(`Event post could not be deleted: ${e?.code ?? ''}`); });
      else if (status === 'ended') await this.#refreshQuietly(guildId, no);
      await this.report(guildId, message(card({ title: `${status === 'ended' ? '🏁 Event ended' : '🚫 Event cancelled'}: ${ev.title}`, description: `Hosted by <@${ev.host_id}> • started <t:${unix(ev.starts_at)}:f>${by === 'system' ? '\nIts post was deleted.' : ` • closed by <@${by}>`}`, tone: 'neutral',
        fields: [{ name: `Accepted (${going.length})`, value: going.length ? fitLines(going.map(s => `<@${s.player_id}>`)) : 'Nobody' }] }))).catch(() => {});
      return ev;
    });
  }

  // ---- Moving to another channel ----
  // A message the Ledger copied while moving an event. bot.js skips these completely, so copies never
  // earn AP or RP XP, move a scene's turn along or set off keyword alerts. The second check covers
  // copies that arrive after a restart: only the Ledger's own webhooks carry its application ID.
  isCopy(msg) { return Boolean(msg.webhookId && (this.copyHooks.has(msg.webhookId) || (msg.applicationId && msg.applicationId === this.client.user?.id))); }
  async #threadOn(messageId) {
    try { return await this.client.channels.fetch(messageId); }
    catch (e) { if (e?.code === 10003) return null; throw new UserError('The Ledger couldn\u2019t open the event\u2019s thread. Check that it can see the old channel. Nothing was changed.'); }
  }
  async #move(interaction, settings, answer) {
    const key = `${interaction.guildId}:${interaction.options.getInteger('event', true)}`;
    if (this.moving.has(key)) throw new UserError('That event is already being moved. Wait for it to finish.');
    this.moving.add(key);
    try { await this.#moveNow(interaction, settings, answer); } finally { this.moving.delete(key); }
  }
  async #moveNow(interaction, settings, answer) {
    const guild = interaction.guild, guildId = interaction.guildId, by = interaction.user.id, started = interaction.createdTimestamp ?? this.clock();
    let ev = await this.#managed(interaction, interaction.options.getInteger('event', true), settings);
    const old = { channelId: ev.channel_id, messageId: ev.message_id, url: jump(ev) };

    // 1. Check everything before changing anything.
    const to = guild.channels.cache.get(interaction.options.getChannel('channel', true).id), from = await this.client.channels.fetch(ev.channel_id).catch(() => null);
    if (!to || ![0, 5].includes(to.type)) throw new UserError('Pick a text channel the Ledger can see.');
    if (to.id === ev.channel_id) throw new UserError('The event is already in that channel.');
    if (to.id !== settings.event_channel && !to.permissionsFor(interaction.member)?.has([P.ViewChannel, P.SendMessages])) throw new UserError(`You can\u2019t post in <#${to.id}>, so the Ledger won\u2019t move the event there for you.`);
    const oldPost = await from?.messages.fetch({ message: ev.message_id, force: true }).catch(() => null);
    if (!oldPost) throw new UserError('The Ledger can\u2019t see the event\u2019s current post. Check its permissions in the old channel. Nothing was changed.');
    const oldThread = await this.#threadOn(ev.message_id), me = guild.members.me ?? await guild.members.fetchMe();
    const problems = moveProblems({ from, to, me, thread: oldThread, picture: ev.image_name });
    if (problems.length) throw new UserError(`Nothing was changed. The Ledger needs:\n${problems.map(p => `• ${p}`).join('\n')}`);

    // 2. Post it in the new channel, start the thread, then point the event at the new post.
    let hook = null, post = null, thread = null;
    const notes = [];
    try {
      ev = await this.#inOrder(guildId, ev.event_no, async () => {
        const fresh = await this.store.get(guildId, ev.event_no);
        if (fresh?.status !== 'open' || fresh.message_id !== old.messageId) throw new UserError('That event changed while the move was starting. Try again.');
        let picture = null;
        if (fresh.image_name) {
          const url = [...(oldPost.attachments?.values?.() ?? [])][0]?.url ?? oldPost.embeds?.[0]?.image?.url;
          try { picture = { attachment: await this.get(url, 25 * 1024 * 1024), name: fresh.image_name }; }
          catch { throw new UserError('The event\u2019s picture couldn\u2019t be downloaded. Nothing was changed. Try again in a moment.'); }
        }
        if (oldThread) { hook = await to.createWebhook({ name: 'Event move', reason: `Moving Ledger event ${fresh.event_no}` }); this.copyHooks.add(hook.id); }
        post = await to.send({ ...eventPayload(fresh, await this.store.signups(fresh)), ...(picture ? { files: [picture] } : {}) });
        if (oldThread) thread = await post.startThread({ name: oldThread.name, ...(oldThread.autoArchiveDuration ? { autoArchiveDuration: oldThread.autoArchiveDuration } : {}), ...(oldThread.rateLimitPerUser ? { rateLimitPerUser: oldThread.rateLimitPerUser } : {}), reason: `Moving Ledger event ${fresh.event_no}` });
        const moved = await this.store.movePost(fresh, { channelId: to.id, messageId: post.id });
        if (!moved) throw new UserError('That event changed while the move was starting. Try again.');
        return moved;
      });
    } catch (e) {
      await thread?.delete('The event move didn\u2019t go through').catch(() => {});
      await post?.delete().catch(() => {});
      await hook?.delete('The event move didn\u2019t go through').catch(() => {});
      if (e instanceof UserError) throw e;
      console.error(`Event could not be moved: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`);
      throw new UserError(e?.code === 30007 ? `<#${to.id}> already has the most webhooks Discord allows. Delete one there, then try again. The event wasn\u2019t moved.` : 'The Ledger couldn\u2019t set up the event in the new channel, so it wasn\u2019t moved. Its old post and thread are unchanged.');
    }

    // 3. The event now lives in the new channel. Nothing below can undo or cancel it.
    await oldPost.edit({ content: `📦 This event moved: ${jump(ev)}`, components: [], allowedMentions: { parse: [] } }).catch(() => notes.push('The old post couldn\u2019t be edited, so its buttons are still there.'));
    let copy = { copied: 0, missing: [], complete: true, lastId: '0', authors: new Set() };
    if (thread) {
      await this.sceneMoved({ guildId, from: oldThread.id, to: thread.id }).catch(() => notes.push('A scene tracked in the old thread couldn\u2019t be moved. Start it again with `/scene join`.'));
      await oldThread.edit({ locked: true, archived: Boolean(oldThread.archived), reason: `Ledger event ${ev.event_no} moved` }).catch(() => notes.push('The old thread couldn\u2019t be locked (the Ledger needs **Manage Threads** there).'));
      await answer(notice('📦 Moved. Copying the thread now…', `**[${clean(ev.title)}](${jump(ev)})** is in <#${to.id}>. Long threads can take a while; you\u2019ll be told in the new thread if this message has expired by then.`, 'info')).catch(() => {});
      const status = await thread.send(notice('📦 Copying the old thread…', `Its messages are being added below. If this still says "copying" hours from now, the copy was interrupted: everything is still in [the old thread](https://discord.com/channels/${guildId}/${oldThread.id}).`, 'info')).catch(() => null);
      try { copy = await copyThread({ from: oldThread, to: thread, hook, guild, get: this.get }); }
      finally { await hook.delete('Event move finished').catch(() => notes.push(`The temporary "Event move" webhook in <#${to.id}> couldn\u2019t be deleted. Remove it by hand.`)); }
      const people = (await this.store.signups(ev)).filter(s => ['going', 'waitlist'].includes(s.response)).map(s => s.player_id);
      const left = await addMembers({ from: oldThread, to: thread, guild, known: [...copy.authors, ...people, ev.host_id] });
      if (left) notes.push(`${left} ${left === 1 ? 'person' : 'people'} couldn\u2019t be added to the new thread. They may not be able to see the new channel.`);
      await status?.edit(notice('📦 Moved from another channel', `${copy.copied} message${copy.copied === 1 ? '' : 's'} copied. The times shown are when they were copied.`, 'neutral')).catch(() => {});
    }

    // 4. Say how it went, and ask about the originals only if everything was copied.
    const fields = [...(thread ? [{ name: 'Copied', value: `${copy.copied} message${copy.copied === 1 ? '' : 's'}` }] : []), ...(copy.missing.length ? [{ name: '⚠️ Not copied', value: fitLines(copy.missing.map(m => `• ${m}`)) }] : []), ...(notes.length ? [{ name: 'Worth a look', value: notes.map(n => `• ${n}`).join('\n') }] : [])];
    const where = `**[${clean(ev.title)}](${jump(ev)})** is now in <#${to.id}>. Signups, the party role and the reminder are unchanged.`, id = verb => `event:${verb}:${ev.event_no}:${old.channelId}:${old.messageId}:${copy.lastId}`;
    await this.report(guildId, message(card({ title: `📦 Event moved: ${ev.title}`, description: `<#${old.channelId}> → [<#${to.id}>](${jump(ev)}) • by <@${by}>`, tone: copy.complete ? 'neutral' : 'warning', fields }))).catch(() => {});
    const result = copy.complete ? { ...message(card({ title: '📦 Event moved', description: `${where}\n\n**Delete the originals?** They stay unless you choose Delete.`, tone: 'success', fields })),
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(id('mvdel')).setLabel('Delete originals').setStyle(ButtonStyle.Danger), new ButtonBuilder().setCustomId(id('mvkeep')).setLabel('Keep originals').setStyle(ButtonStyle.Secondary))] }
      : { ...message(card({ title: '📦 Event moved, but some things weren\u2019t copied', description: `${where}\n\n[The originals](${old.url}) were kept.`, tone: 'warning', fields })), components: [] };
    // Discord lets a command's reply be edited for 15 minutes. After that, tell the host in the new thread.
    if (this.clock() - started < 14 * 60000) try { return void await answer(result); } catch { /* try the thread */ }
    const said = await thread?.send({ ...result, content: `<@${by}>`, allowedMentions: { parse: [], users: [by] } }).catch(() => null);
    if (!said) await this.report(guildId, { ...result, content: `<@${by}>`, allowedMentions: { parse: [], users: [by] } }).catch(() => console.error('An event move result could not be posted.'));
  }
  // Delete originals / Keep originals. The buttons carry what they need, so they work after a restart.
  async #finishMove(interaction, settings, no, remove, { channelId, messageId, lastId }) {
    const guildId = interaction.guildId, ev = await this.store.get(guildId, no);
    if (!ev || (ev.host_id !== interaction.user.id && !this.isStaff(interaction, settings))) throw new UserError('Only this event\u2019s host or staff can do that.');
    if (this.moving.has(`${guildId}:${no}`)) throw new UserError('That event is being moved right now. Try again when it\u2019s done.');
    if (ev.message_id === messageId) throw new UserError('That\u2019s the event\u2019s current post, so nothing was deleted.');
    await interaction.deferUpdate();
    if (!remove) return interaction.editReply({ ...notice('📦 Originals kept', `The old post links to **[${clean(ev.title)}](${jump(ev)})**.`, 'neutral'), content: null, components: [] });
    const channel = await this.client.channels.fetch(channelId).catch(() => null), post = await channel?.messages.fetch({ message: messageId, force: true }).catch(e => { if (e?.code === 10008) return null; throw e; });
    if (!channel || channel.guildId !== guildId) throw new UserError('The Ledger can\u2019t see the old channel. Nothing was deleted.');
    if (post && (post.author?.id !== this.client.user?.id || !post.embeds?.[0]?.footer?.text?.endsWith(`Event ${no}`))) throw new UserError('That doesn\u2019t look like this event\u2019s old post, so nothing was deleted.');
    const thread = await this.#threadOn(messageId), me = interaction.guild.members.me;
    if (thread) {
      if (!thread.permissionsFor(me)?.has(P.ManageThreads)) throw new UserError(`The Ledger needs **Manage Threads** in <#${channelId}> to delete the old thread. Nothing was deleted.`);
      const late = [...(await thread.messages.fetch({ limit: 100, after: lastId, cache: false })).values()].filter(m => !m.system);
      if (late.length) throw new UserError(`Someone posted in the old thread after it was copied, so nothing was deleted. Check [the old thread](https://discord.com/channels/${guildId}/${thread.id}) first.`);
      await thread.delete(`Ledger event ${no} moved; originals deleted by ${interaction.user.id}`);
    }
    if (post) await channel.messages.delete(messageId);
    await this.report(guildId, message(card({ title: `🗑️ Originals deleted: ${ev.title}`, description: `The old post${thread ? ' and thread' : ''} in <#${channelId}> ${thread ? 'are' : 'is'} gone • by <@${interaction.user.id}>`, tone: 'neutral' }))).catch(() => {});
    await interaction.editReply({ ...notice('🗑️ Originals deleted', `**[${clean(ev.title)}](${jump(ev)})** carries on in its new channel. AP and XP already earned are unchanged.`, 'success'), content: null, components: [] });
  }

  // ---- Interactions: /ledger-event, the post's buttons and the form ----
  async autocomplete(interaction) {
    const f = interaction.options.getFocused(true), q = String(f.value).toLowerCase();
    if (f.name === 'timezone') {
      const common = ['America/Chicago', 'America/New_York', 'America/Denver', 'America/Los_Angeles', 'America/Phoenix', 'UTC', 'Europe/London', 'Europe/Paris', 'Australia/Sydney'];
      const all = q ? [...new Set([...common, ...Intl.supportedValuesOf('timeZone')])] : common;
      return all.filter(z => z.toLowerCase().replace(/_/g, ' ').includes(q.replace(/_/g, ' '))).slice(0, 25).map(z => ({ name: z, value: z }));
    }
    const staff = this.isStaff(interaction, await this.settingsFor(interaction.guildId));
    return (await this.store.open(interaction.guildId)).filter(e => (staff || e.host_id === interaction.user.id) && `${e.event_no} ${e.title}`.toLowerCase().includes(q)).slice(0, 25)
      .map(e => ({ name: `${e.event_no}. ${e.title}`.slice(0, 100), value: e.event_no }));
  }
  #keepDraft(draft) {
    for (const [k, d] of this.drafts) if (d.expires < Date.now()) this.drafts.delete(k);
    const token = randomBytes(8).toString('hex');
    this.drafts.set(token, { ...draft, expires: Date.now() + 60 * 60000 });
    return token;
  }
  #extras(interaction) {
    const zoneText = interaction.options.getString('timezone'), zone = zoneText ? validZone(zoneText) : null;
    if (zoneText && !zone) throw new UserError('Pick a time zone from the list, like America/Chicago.');
    const r = interaction.options.getInteger('reminder');
    return { image: checkImage(interaction.options.getAttachment('image')), zone, reminder: r === null ? undefined : r < 0 ? null : r };
  }
  #createDraft(interaction, settings) {
    const guild = interaction.guild, me = guild.members?.me, x = this.#extras(interaction);
    const picked = interaction.options.getChannel('channel'), channelId = picked?.id ?? settings.event_channel, channel = guild.channels.cache.get(channelId);
    if (!channel) throw new UserError('The Ledger can\u2019t see that channel.');
    // Posting through the Ledger can't be a way into a channel the host can't post in.
    if (picked && picked.id !== settings.event_channel && !channel.permissionsFor(interaction.member)?.has([P.ViewChannel, P.SendMessages])) throw new UserError(`You can\u2019t post in <#${channelId}>, so the Ledger won\u2019t post there for you.`);
    const need = [['View Channel', P.ViewChannel], ['Send Messages', P.SendMessages], ['Embed Links', P.EmbedLinks], ...(x.image ? [['Attach Files', P.AttachFiles]] : [])];
    const lacking = me ? need.filter(([, bit]) => !channel.permissionsFor(me)?.has(bit)).map(([n]) => n) : [];
    if (lacking.length) throw new UserError(`The Ledger needs ${lacking.join(', ')} in <#${channelId}>.`);
    const ping = interaction.options.getRole('ping');
    if (ping) {
      const everyone = ping.id === guild.id;
      if ((everyone || !ping.mentionable) && !channel.permissionsFor(interaction.member)?.has(P.MentionEveryone)) throw new UserError('You don\u2019t have permission to ping that role.');
      if (everyone) throw new UserError('The Ledger doesn\u2019t ping @everyone. Pick a normal role.');
      if (!ping.mentionable && me && !channel.permissionsFor(me)?.has(P.MentionEveryone)) throw new UserError(`The Ledger can\u2019t ping <@&${ping.id}>. Make the role mentionable, or allow the Ledger **Mention @everyone, @here, and All Roles** in <#${channelId}>.`);
    }
    return { ...x, reminder: x.reminder === undefined ? DEFAULT_REMINDER : x.reminder, channelId, pingId: ping?.id ?? null };
  }
  async handle(interaction) {
    const guildId = interaction.guildId, ephemeral = 64;
    const answer = p => interaction.deferred || interaction.replied ? interaction.editReply(p) : interaction.reply({ ...p, flags: ephemeral });
    try {
      const settings = await this.settingsFor(guildId);
      if (!eventsOn(settings)) return void await answer(notice('Events are off', 'Ask an administrator to set the event channel in `/ledger-admin` → **Events**.', 'neutral'));
      if (interaction.isChatInputCommand()) return void await this.#command(interaction, settings, answer);
      const [, action, a, b, c, d] = interaction.customId.split(':');
      if (interaction.isModalSubmit()) return void await this.#submitted(interaction, settings, action, a, b);
      const no = Number(a);
      if (action === 'edit') {
        const ev = await this.#managed(interaction, no, settings);
        const zone = await this.zoneFor(interaction.user.id, settings);
        return void await interaction.showModal(eventForm(`event:save:${no}:${this.#keepDraft({ zone, image: null })}`, { ev, zone, guild: interaction.guild }));
      }
      if (action === 'mvdel' || action === 'mvkeep') return void await this.#finishMove(interaction, settings, no, action === 'mvdel', { channelId: b, messageId: c, lastId: d });
      if (action === 'delete') return void await answer(this.#confirmDelete(await this.#managed(interaction, no, settings)));
      if (action === 'confirm') {
        await this.#managed(interaction, no, settings);
        await interaction.deferUpdate();
        await this.close(guildId, no, 'cancelled', interaction.user.id, { removePost: true });
        return void await interaction.editReply({ ...notice('🚫 Event deleted', 'Its post and party role are gone. The staff log has who had accepted.', 'neutral'), components: [] });
      }
      if (!['going', 'declined', 'tentative'].includes(action)) return;
      await interaction.deferUpdate();
      const r = await this.#inOrder(guildId, no, async () => {
        const saved = await this.store.respond({ guildId, no, playerId: interaction.user.id, want: action, toggle: true });
        if (!saved.closed && !saved.locked) await this.#afterChange(saved.event, interaction.user.id, saved);
        return saved;
      });
      const say = (title, text) => interaction.followUp({ ...notice(title, text, 'info'), flags: ephemeral });
      if (r.closed) await say('This event is closed', 'It has ended or was cancelled.');
      else if (r.locked) await say('Signups are closed', `This event already started. Ask the host, <@${r.event.host_id}>, if you\u2019d like to join.`);
      else if (r.after === 'waitlist') await say('⏳ You\u2019re on the waitlist', 'The event is full. If a spot opens before it starts, you\u2019re added automatically and get a DM.');
    } catch (error) {
      if (!(error instanceof UserError)) console.error(`Event action did not complete: ${error?.code ? `Discord ${error.code} ${error.message}` : (error?.message ?? 'unknown')}`);
      const p = notice('Event not updated', error instanceof UserError ? error.message : 'Something went wrong. Check the event post, then try again.');
      // Hand a failed form's text back so nothing typed is lost.
      if (interaction.isModalSubmit()) p.embeds.push(card({ title: 'What you wrote (copy it before trying again)', tone: 'neutral', description: FIELDS.map(([k, label]) => [label, interaction.fields.getTextInputValue(k)]).filter(([, v]) => v).map(([l, v]) => `**${l}**\n${v}`).join('\n\n') }));
      // A signup button was only acknowledged: editing that reply would overwrite the event post.
      const signup = interaction.isButton() && interaction.deferred && /^event:(going|declined|tentative):/.test(interaction.customId);
      await (signup ? interaction.followUp({ ...p, flags: ephemeral }) : answer(p)).catch(() => {});
    }
  }
  #confirmDelete(ev) {
    return { ...notice(`Delete ${clean(ev.title)}?`, 'This removes the post, the signups and the party role. Players aren\u2019t told. If the event has finished, use `/ledger-event end` instead to keep the post.', 'warning'),
      components: [new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId(`event:confirm:${ev.event_no}`).setLabel('Delete event').setStyle(ButtonStyle.Danger))] };
  }
  async #command(interaction, settings, answer) {
    const guildId = interaction.guildId, sub = interaction.options.getSubcommand();
    if (sub === 'create') {
      if (!this.canHost(interaction, settings)) throw new UserError('Only event hosts and staff can post events. Ask staff if you\u2019d like to host.');
      const draft = this.#createDraft(interaction, settings), zone = draft.zone ?? await this.zoneFor(interaction.user.id, settings);
      return interaction.showModal(eventForm(`event:new:${this.#keepDraft({ ...draft, zone })}`, { zone, guild: interaction.guild }));
    }
    if (sub === 'edit') {
      const ev = await this.#managed(interaction, interaction.options.getInteger('event', true), settings), x = this.#extras(interaction);
      const zone = x.zone ?? await this.zoneFor(interaction.user.id, settings);
      return interaction.showModal(eventForm(`event:save:${ev.event_no}:${this.#keepDraft({ ...x, zone })}`, { ev, zone, guild: interaction.guild }));
    }
    await interaction.deferReply({ flags: 64 });
    if (sub === 'list') {
      const events = await this.store.open(guildId), mine = new Set((await this.store.signedUpTo(guildId, interaction.user.id)).map(e => e.event_no)), lines = [];
      for (const e of events) {
        const s = await this.store.signups(e), n = s.filter(x => x.response === 'going').length, me = mine.has(e.event_no) ? s.find(x => x.player_id === interaction.user.id)?.response : null;
        lines.push(`**${e.event_no}. [${clean(e.title).slice(0, 80)}](${jump(e)})** • <t:${unix(e.starts_at)}:f> • ${n}${e.max_players ? `/${e.max_players}` : ''} in${me === 'going' ? ' • ✅ you\u2019re in' : me === 'waitlist' ? ' • ⏳ waitlisted' : ''}`);
      }
      return answer(message(card({ title: '📅 Events', description: lines.length ? fitLines(lines, 4000) : 'No open events right now.', tone: 'info' })));
    }
    if (sub === 'move') return this.#move(interaction, settings, answer);
    const ev = await this.#managed(interaction, interaction.options.getInteger('event', true), settings);
    if (sub === 'delete') return answer(this.#confirmDelete(ev));
    if (sub === 'end') {
      await this.close(guildId, ev.event_no, 'ended', interaction.user.id);
      return answer(notice('🏁 Event ended', `**${clean(ev.title)}** is closed and its party role is gone. The roster stays on the post and in the staff log.`, 'success'));
    }
    const player = interaction.options.getUser('player', true);
    if (player.bot) throw new UserError('Choose a player, not a bot.');
    if (sub === 'add' && !await interaction.guild.members.fetch(player.id).catch(() => null)) throw new UserError('That player isn\u2019t in this server.');
    const r = await this.#inOrder(guildId, ev.event_no, async () => {
      const saved = await this.store.respond({ guildId, no: ev.event_no, playerId: player.id, want: sub === 'add' ? 'going' : null, force: true });
      if (!saved.closed) await this.#afterChange(saved.event, player.id, saved);
      return saved;
    });
    if (r.closed) throw new UserError('That event isn\u2019t open anymore.');
    if (r.before === r.after) return answer(notice('Nothing to change', sub === 'add' ? `<@${player.id}> is already in.` : `<@${player.id}> isn\u2019t signed up.`, 'neutral'));
    return answer(notice(sub === 'add' ? '✅ Player added' : '✅ Player removed', `<@${player.id}> is ${sub === 'add' ? 'in' : 'off'} **${clean(ev.title)}**.${r.promoted.length ? ` ${r.promoted.map(id => `<@${id}>`).join(', ')} moved up from the waitlist.` : ''}`, 'success'));
  }
  async #submitted(interaction, settings, action, a, b) {
    await interaction.deferReply({ flags: 64 });
    const token = action === 'new' ? a : b, draft = this.drafts.get(token);
    if (!draft || draft.expires < Date.now()) throw new UserError('That form expired (the Ledger restarted, or it was open for over an hour). Run the command again.');
    if (action === 'new') {
      if (!this.canHost(interaction, settings)) throw new UserError('Only event hosts and staff can post events.');
      const values = readForm(interaction.fields, { zone: draft.zone, guild: interaction.guild });
      this.drafts.delete(token);
      return interaction.editReply(await this.create(interaction, draft, values));
    }
    const ev = await this.#managed(interaction, Number(a), settings);
    const values = readForm(interaction.fields, { zone: draft.zone, guild: interaction.guild, keepStart: ev.starts_at });
    this.drafts.delete(token);
    return interaction.editReply(await this.edit(interaction, ev, values, { image: draft.image, reminder: draft.reminder === undefined ? ev.reminder_minutes : draft.reminder }));
  }

  // ---- Timer and Discord events ----
  // Posts in the thread opened on the event post, if there is one; otherwise under the post.
  async remind(guildId, now = new Date()) {
    for (const ev of await this.store.due(guildId, now)) {
      const tries = await this.store.claimReminder(ev);
      if (!tries) continue;
      const going = (await this.store.signups(ev)).filter(s => s.response === 'going').map(s => s.player_id);
      // Nobody to remind, or the Ledger was offline well past the start.
      if (!going.length || now - new Date(ev.starts_at) > 60 * 60000) continue;
      try {
        const channel = await this.client.channels.fetch(ev.channel_id);
        const thread = await this.client.channels.fetch(ev.message_id).catch(() => null);
        const mentions = ev.role_id ? { content: `<@&${ev.role_id}>`, allowedMentions: { parse: [], roles: [ev.role_id] } } : { content: going.map(id => `<@${id}>`).join(' ').slice(0, 2000), allowedMentions: { parse: [], users: going.slice(0, 100) } };
        const started = new Date(ev.starts_at) <= now;
        await (thread ?? channel).send({ embeds: [card({ title: `⏰ ${ev.title}`, description: `${started ? 'Starting now' : `Starts <t:${unix(ev.starts_at)}:R>`} (<t:${unix(ev.starts_at)}:F>).${ev.location ? `\nLocation: ${ev.location}` : ''}\n[Event details](${jump(ev)})`, tone: 'warning' })], ...mentions });
      } catch (e) {
        console.error(`Event reminder could not be posted: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`);
        if (tries < 5) await this.store.releaseReminder(ev);
        else await this.#warn(guildId, 'Event reminder not posted', `The Ledger tried 5 times to remind the party for **[${clean(ev.title)}](${jump(ev)})**. Check that it can post in <#${ev.channel_id}>.`);
      }
    }
  }
  // The post was deleted by hand: cancel the event and clean up its role.
  async postDeleted(messageId) {
    if (!this.store.posts.has(messageId)) return;
    const ev = await this.store.byPost(messageId);
    if (ev) await this.close(ev.guild_id, ev.event_no, 'cancelled', 'system', { onlyPost: messageId }).catch(e => { if (!(e instanceof UserError)) throw e; });
  }
  // A player left the server: free their spots.
  async memberLeft(guildId, playerId) {
    for (const e of await this.store.signedUpTo(guildId, playerId)) await this.#inOrder(guildId, e.event_no, async () => {
      const r = await this.store.respond({ guildId, no: e.event_no, playerId, want: null });
      if (!r.closed) await this.#afterChange(r.event, playerId, { ...r, before: null });
    });
  }
}
