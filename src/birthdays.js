// Birthdays: players save a month and day (no year) in /ledger. Shortly after midnight
// Chicago time, the Ledger posts one shout-out for everyone with a birthday
// that day and gives them the Birthday role, which comes off the next day.
// Feb 29 birthdays are celebrated on Feb 28 in non-leap years.
// Settings (per server): birthday_channel (birthdays are off without it), birthday_role
// (optional), display_name (falls back to the Discord server name).
import { centralDay } from './activity.js';
import { UserError } from './admin.js';
import { card } from './ui.js';

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAYS_IN = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// Reads a month typed as a name ("March", "mar") or a number. Returns 1-12, or null.
export function parseMonth(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/\.$/, '');
  if (/^\d{1,2}$/.test(t)) return +t >= 1 && +t <= 12 ? +t : null;
  const i = t.length < 3 ? -1 : MONTHS.findIndex(m => m.toLowerCase().startsWith(t));
  return i < 0 ? null : i + 1;
}

export const birthdaySchema = [
  `CREATE TABLE IF NOT EXISTS ledger_birthdays (guild_id text NOT NULL, player_id text NOT NULL,
    month integer NOT NULL CHECK (month BETWEEN 1 AND 12), day integer NOT NULL CHECK (day BETWEEN 1 AND 31),
    PRIMARY KEY (guild_id, player_id))`,
  `CREATE TABLE IF NOT EXISTS ledger_birthday_celebrations (guild_id text NOT NULL, player_id text NOT NULL, day text NOT NULL,
    role_given boolean NOT NULL DEFAULT false, role_removed boolean NOT NULL DEFAULT false, PRIMARY KEY (guild_id, player_id, day))`
];

export const validBirthday = (month, day) => Number.isInteger(month) && Number.isInteger(day) && month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN[month - 1];
export const formatBirthday = (month, day) => `${MONTHS[month - 1]} ${day}`;
const leap = y => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
// Is this saved birthday celebrated on `today` (YYYY-MM-DD, Chicago)?
export function celebratedOn(month, day, today) {
  const [y, m, d] = today.split('-').map(Number);
  if (month === m && day === d) return true;
  return month === 2 && day === 29 && m === 2 && d === 28 && !leap(y);
}

export class Birthdays {
  constructor(pool, client, { guildId, channelId, roleId, displayName }) {
    Object.assign(this, { pool, client, guildId, channelId, roleId: /^\d{17,20}$/.test(roleId ?? '') ? roleId : null, displayName: displayName || null });
  }
  // Display name setting, else the Discord server name.
  serverName(guild) { return this.displayName || guild?.name || 'the server'; }
  async init() { for (const sql of birthdaySchema) await this.pool.query(sql); }
  async set(playerId, month, day) {
    if (!validBirthday(month, day)) throw new Error('invalid-date');
    await this.pool.query(`INSERT INTO ledger_birthdays (guild_id,player_id,month,day) VALUES ($1,$2,$3,$4)
      ON CONFLICT (guild_id,player_id) DO UPDATE SET month=EXCLUDED.month, day=EXCLUDED.day`, [this.guildId, playerId, month, day]);
  }
  async get(playerId) { return (await this.pool.query('SELECT month,day FROM ledger_birthdays WHERE guild_id=$1 AND player_id=$2', [this.guildId, playerId])).rows[0] ?? null; }
  async remove(playerId) { return (await this.pool.query('DELETE FROM ledger_birthdays WHERE guild_id=$1 AND player_id=$2', [this.guildId, playerId])).rowCount ?? 0; }

  // The /ledger panel's birthday page. month and day are what the player typed.
  async save(playerId, monthText, dayText, guild) {
    const month = parseMonth(monthText), day = /^\d{1,2}$/.test(String(dayText).trim()) ? Number(dayText) : NaN;
    if (!month) throw new UserError('Write the month as a name or number, like March or 3.');
    if (!validBirthday(month, day)) throw new UserError(`${MONTHS[month - 1]} doesn’t have a day ${String(dayText).trim() || '(blank)'}. Try again.`);
    await this.set(playerId, month, day);
    return card({ title: '🎂 Birthday saved', description: `**${formatBirthday(month, day)}**. On your birthday, ${this.serverName(guild)} raises a tankard in your honor in <#${this.channelId}>.`, tone: 'success', footer: 'Only the month and day are saved.' });
  }
  async view(playerId) {
    const b = await this.get(playerId);
    return { saved: b, embed: card({ title: '🎂 Your birthday', description: b ? `**${formatBirthday(b.month, b.day)}**` : 'No birthday saved. Add one for a shout-out on the day.', tone: 'info', footer: 'Only the month and day are saved.' }) };
  }
  async forget(playerId) {
    const removed = await this.remove(playerId);
    return card({ title: removed ? 'Birthday removed' : 'Nothing to remove', description: removed ? 'You won’t get a birthday shout-out.' : 'You didn’t have a birthday saved.', tone: 'neutral' });
  }

  // Runs every few minutes. Each birthday is celebrated once per day, even across restarts.
  async run(now = new Date()) {
    const today = centralDay(now);
    const guild = await this.client.guilds.fetch(this.guildId);
    // Take yesterday's (or older) birthday roles back off.
    if (this.roleId) {
      const old = (await this.pool.query('SELECT player_id,day FROM ledger_birthday_celebrations WHERE guild_id=$1 AND day<$2 AND role_given AND NOT role_removed', [this.guildId, today])).rows;
      for (const r of old) {
        const member = await guild.members.fetch(r.player_id).catch(() => null);
        if (member?.roles.cache.has(this.roleId)) await member.roles.remove(this.roleId, 'Birthday is over').catch(e => console.error(`Birthday role could not be removed (Discord ${e?.code ?? 'error'}).`));
        await this.pool.query('UPDATE ledger_birthday_celebrations SET role_removed=true WHERE guild_id=$1 AND player_id=$2 AND day=$3', [this.guildId, r.player_id, r.day]);
      }
    }
    const due = (await this.pool.query('SELECT player_id,month,day FROM ledger_birthdays WHERE guild_id=$1', [this.guildId])).rows.filter(b => celebratedOn(b.month, b.day, today));
    const celebrate = [];
    for (const b of due) {
      const claimed = (await this.pool.query('INSERT INTO ledger_birthday_celebrations (guild_id,player_id,day) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING player_id', [this.guildId, b.player_id, today])).rows.length;
      if (!claimed) continue;
      const member = await guild.members.fetch(b.player_id).catch(() => null);
      if (!member) continue; // left the server
      celebrate.push(b.player_id);
      if (this.roleId) await member.roles.add(this.roleId, 'Happy birthday').then(() => this.pool.query('UPDATE ledger_birthday_celebrations SET role_given=true WHERE guild_id=$1 AND player_id=$2 AND day=$3', [this.guildId, b.player_id, today]))
        .catch(e => console.error(`Birthday role could not be added (Discord ${e?.code ?? 'error'}). Check Manage Roles and that the Ledger's role is above the Birthday role.`));
    }
    if (!celebrate.length) return [];
    const names = celebrate.map(id => `<@${id}>`);
    const list = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
    const channel = await this.client.channels.fetch(this.channelId).catch(() => null);
    try {
      if (!channel?.send) throw Object.assign(new Error('Channel not visible'), { code: 50001 });
      await channel.send({ content: `🎂 Happy birthday, ${list}! ${this.serverName(guild)} raises a tankard in your honor today.`, allowedMentions: { parse: [], users: celebrate } });
    } catch (e) {
      // Un-claim so the next check (every 5 minutes) tries again once the channel is fixed.
      await this.pool.query('DELETE FROM ledger_birthday_celebrations WHERE guild_id=$1 AND day=$2 AND player_id = ANY($3)', [this.guildId, today, celebrate]);
      console.error(`Birthday shout-out could not be posted in ${this.channelId} (Discord ${e?.code ?? 'error'}). The Ledger needs View Channel and Send Messages there; it will retry in 5 minutes.`);
      return [];
    }
    return celebrate;
  }
}
