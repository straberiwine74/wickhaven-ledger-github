// Per-server settings (multi-server Step 1).
// Every channel, role and text value a server can configure is defined once in
// SETTINGS below. That one list drives validation, the /ledger-admin panel, the
// health check, and the one-time import of Thaleryn's old .env values.
// Nothing in the bot reads these settings yet; Step 2 swaps the .env reads over.
//
import { CLIMATE_KEYS, CLIMATES } from './weather-climates.js';

// Bot-wide values stay in .env: DISCORD_TOKEN, DATABASE_URL, AVRAE_BOT_ID,
// TUPPERBOX_BOT_ID, PORT, and QUEST_GUILD_IDS (owner-only quest allowlist, Step 6).

// off: the Ledger ignores the server. live: AP, characters and staff tools are on.
// (AP test mode was retired in multi-server Step 3.)
export const MODES = ['off', 'live'];

// Discord channel type numbers: 0 text, 4 category, 5 announcement, 15 forum.
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const TEXT = [0, 5], FORUM = [15], TEXT_OR_FORUM = [0, 5, 15], ANY_FOR_EXCLUDE = [0, 4, 5, 15], TEXT_OR_CATEGORY = [0, 4, 5];

// type: channel | channels | role | roles | text | number | choice | form
// form: text edited in a pop-up form in /ledger-admin (approval DM, welcome, goodbye). Always has a
//   body; also a title if titleMax is set and a picture if image is set
// default: number/choice settings only; used while the setting is unset
// required: modes in which the setting must be set before the server can switch to that mode
// quests: true = only shown and checked in quest-enabled servers
// env: old .env variable imported once for Thaleryn
export const SETTINGS = [
  // Core
  { key: 'staff_roles', label: 'Staff roles', group: 'Core', type: 'roles', env: 'MODERATOR_ROLE_IDS',
    help: 'Roles that can use staff commands (adjust AP, review characters). Administrators are always staff.' },
  { key: 'review_ping_role', label: 'Review ping role', group: 'Core', type: 'role', required: ['live'],
    help: 'Role pinged when a character or respec is ready for review.' },
  { key: 'log_channel', label: 'Staff log channel', group: 'Core', type: 'channel', channelTypes: TEXT, required: ['live'], env: 'AP_LOG_CHANNEL_ID',
    help: 'Private staff channel for AP awards, held messages and Ledger notices.' },
  { key: 'display_name', label: 'Display name', group: 'Core', type: 'text', max: 60, env: 'LEDGER_DISPLAY_NAME',
    help: 'Name used in welcome and birthday messages. Leave blank to use the Discord server name.' },
  // Characters
  { key: 'review_channel', label: 'Character review channel', group: 'Characters', type: 'channel', channelTypes: [0], required: ['live'], env: 'CHARACTERS_CHANNEL_ID',
    help: 'Text channel where the Ledger opens private character review and respec threads.' },
  { key: 'applicant_role', label: 'Applicant role', group: 'Characters', type: 'role', env: 'APPLICANT_ROLE_ID',
    help: 'Removed when a player’s character is approved. Leave blank to skip.' },
  { key: 'adventurer_role', label: 'Adventurer role', group: 'Characters', type: 'role', env: 'ADVENTURER_ROLE_ID',
    help: 'Added when a player’s character is approved. Leave blank to skip.' },
  { key: 'mentor_role', label: 'Mentor role', group: 'Characters', type: 'role',
    help: 'Members with this role can use /mentor to record proficiencies. It gives no staff powers. Leave blank to turn /mentor off.' },
  { key: 'directory_forum', label: 'Character directory forum', group: 'Characters', type: 'channel', channelTypes: FORUM, env: 'CHARACTER_DIRECTORY_ID',
    help: 'Forum where approved players post their character. Linked in the approval welcome.' },
  { key: 'directory_template_url', label: 'Directory template link', group: 'Characters', type: 'text', url: true, max: 200, env: 'DIRECTORY_TEMPLATE_URL',
    help: 'Optional Discord link to the directory template post.' },
  { key: 'bot_commands_channel', label: 'Bot commands channel', group: 'Characters', type: 'channel', channelTypes: TEXT, env: 'BOT_SPAM_CHANNEL_ID',
    help: 'Where the approval welcome tells players to run !import.' },
  { key: 'lfg_channel', label: 'Looking-for-group channel', group: 'Characters', type: 'channel', channelTypes: TEXT_OR_FORUM, env: 'LFG_CHANNEL_ID',
    help: 'Optional. Linked in the approval welcome.' },
  { key: 'starting_resources', label: 'Starting equipment or gold', group: 'Characters', type: 'choice', choices: ['equipment', 'either'], default: 'equipment',
    help: 'equipment: new characters take starting equipment, not gold. either: equipment or gold. Shown on review cards.' },
  { key: 'approval_dm', label: 'Approval DM', group: 'Characters', type: 'form', titleMax: 200, bodyMax: 4000,
    help: 'Optional. This server\u2019s own wording for the DM a player gets when their character is approved.' },
  // AP
  { key: 'ap_excluded', label: 'No-AP channels', group: 'AP', type: 'channels', channelTypes: ANY_FOR_EXCLUDE, env: 'AP_EXCLUDED_IDS',
    help: 'Channels, forums or whole categories that never earn writing AP (OOC, rules, staff).' },
  // Hunting and mining hold a list of channels and/or whole categories (keys kept from
  // when each was a single channel; old single values are turned into lists on startup).
  { key: 'hunting_channel', label: 'Hunting channels', group: 'AP', type: 'channels', channelTypes: TEXT_OR_CATEGORY, env: 'HUNTING_CHANNEL_ID',
    help: 'Optional. Channels or whole categories where !hunt end earns daily gathering AP.' },
  { key: 'mining_channel', label: 'Mining channels', group: 'AP', type: 'channels', channelTypes: TEXT_OR_CATEGORY, env: 'MINING_CHANNEL_ID',
    help: 'Optional. Channels or whole categories where !mine earns daily gathering AP.' },
  // Welcome and goodbye: posted when someone joins or leaves. Each is off until its channel is set.
  { key: 'welcome_channel', label: 'Welcome channel', group: 'Welcome and goodbye', type: 'channel', channelTypes: TEXT,
    help: 'Optional. The welcome message posts here when someone joins. Off if blank.' },
  { key: 'welcome_message', label: 'Welcome message', group: 'Welcome and goodbye', type: 'form', titleMax: 200, bodyMax: 4000, image: true,
    help: 'Optional. This server\u2019s own title, wording and picture for the welcome message.' },
  { key: 'goodbye_channel', label: 'Goodbye channel', group: 'Welcome and goodbye', type: 'channel', channelTypes: TEXT,
    help: 'Optional. The goodbye message posts here when someone leaves. Off if blank.' },
  { key: 'goodbye_message', label: 'Goodbye message', group: 'Welcome and goodbye', type: 'form', bodyMax: 1800,
    help: 'Optional. This server\u2019s own wording for the goodbye message.' },
  // Community
  { key: 'birthday_channel', label: 'Birthday channel', group: 'Community', type: 'channel', channelTypes: TEXT, env: 'BIRTHDAY_CHANNEL_ID',
    help: 'Optional. Birthday shout-outs post here. Birthdays are off if blank.' },
  { key: 'birthday_role', label: 'Birthday role', group: 'Community', type: 'role', env: 'BIRTHDAY_ROLE_ID',
    help: 'Optional. Given for the day on a player’s birthday.' },
  { key: 'quest_feedback_forum', label: 'Quest feedback forum', group: 'Community', type: 'channel', channelTypes: FORUM, env: 'QUEST_FEEDBACK_FORUM_ID',
    help: 'Optional. Forum where /quest rate posts anonymous reviews. Ratings are off if blank.' },
  { key: 'quest_feedback_log', label: 'Quest feedback audit channel', group: 'Community', type: 'channel', channelTypes: TEXT, env: 'QUEST_FEEDBACK_LOG_CHANNEL_ID',
    help: 'Optional. Private staff channel that records who wrote each review.' },
  // RP rewards: XP banked from in-character posts. Defaults match Alluria (Arcane Clockwork).
  // The level multiplier and gold are applied by the !ledgerxp Avrae alias (svar ledgerxp_settings).
  { key: 'rpxp_per_word', label: 'RP XP per word', group: 'RP rewards', type: 'number', min: 0, max: 10, default: 0.08,
    help: 'Base XP per counted word. Set this and RP XP per post to 0 to turn RP XP off.' },
  { key: 'rpxp_per_post', label: 'RP XP per post', group: 'RP rewards', type: 'number', min: 0, max: 1000, default: 1.5,
    help: 'Base XP added for each counted post.' },
  { key: 'rpxp_daily_cap', label: 'RP XP daily cap', group: 'RP rewards', type: 'number', integer: true, min: 0, max: 100000, default: 1000,
    help: 'Most base XP that can be banked per day (UTC), by each player or each character (see RP XP cap applies to). 0 = no cap.' },
  { key: 'rpxp_cap_per', label: 'RP XP cap applies to', group: 'RP rewards', type: 'choice', choices: ['player', 'character'], default: 'player',
    help: 'player: the daily cap covers all of a player\u2019s characters together. character: each character gets the full daily cap.' },
  { key: 'rpxp_min_claim', label: 'RP XP minimum claim', group: 'RP rewards', type: 'number', integer: true, min: 1, max: 100000, default: 100,
    help: 'Base XP a character needs banked before it can be claimed.' },
  { key: 'rpxp_max_claim', label: 'RP XP maximum claim', group: 'RP rewards', type: 'number', integer: true, min: 0, max: 1000000, default: 0,
    help: 'Most base XP per claim. 0 = no maximum.' },
  { key: 'rpxp_claim_anytime', label: 'RP XP claim anytime', group: 'RP rewards', type: 'choice', choices: ['off', 'on'], default: 'off',
    help: 'off: claims open only on the reminder day (UTC). on: claims open every day.' },
  { key: 'rpxp_reminder_day', label: 'RP XP claim day', group: 'RP rewards', type: 'choice', choices: DAYS, default: 'sunday',
    help: 'Day (UTC) the weekly reminder posts and, with claim anytime off, the only day claims open.' },
  { key: 'rpxp_channel', label: 'RP XP reminder channel', group: 'RP rewards', type: 'channel', channelTypes: TEXT,
    help: 'Optional. The weekly claim reminder posts here. No reminder if blank.' },
  { key: 'rpxp_ping_role', label: 'RP XP reminder role', group: 'RP rewards', type: 'role',
    help: 'Optional. Role pinged by the weekly claim reminder.' },
  // Scenes: /scene tracks who's in an RP scene and DMs players when it's their turn.
  { key: 'scene_turn_hours', label: 'Scene turn reminder (hours)', group: 'Scenes', type: 'number', integer: true, min: 0, max: 336, default: 24,
    help: 'Hours after someone else posts before the Ledger DMs a player that it’s their turn. 0 = no turn reminders.' },
  { key: 'scene_stale_days', label: 'Scene quiet reminder (days)', group: 'Scenes', type: 'number', integer: true, min: 0, max: 60, default: 3,
    help: 'Days without a post before everyone in the scene gets a reminder (repeats every this many days). 0 = off.' },
  // Keyword alerts: players choose words in /ledger and get a DM when someone says one.
  { key: 'keyword_alerts', label: 'Keyword alerts', group: 'Alerts', type: 'choice', choices: ['on', 'off'], default: 'on',
    help: 'on: players can add words in /ledger and get a DM when a word or name is said in a channel they can see. off: no alerts.' },
  // Tickets: /ticket opens a private thread with staff; resolved tickets are archived.
  { key: 'ticket_channel', label: 'Ticket channel', group: 'Tickets', type: 'channel', channelTypes: [0],
    help: 'Text channel where the Ledger opens private ticket threads. Tickets are off until this and the archive are set.' },
  { key: 'ticket_archive_channel', label: 'Ticket archive channel', group: 'Tickets', type: 'channel', channelTypes: [0, 15],
    help: 'Staff-only text channel or forum where resolved tickets are saved with a transcript.' },
  { key: 'ticket_max_open', label: 'Open tickets per player', group: 'Tickets', type: 'number', integer: true, min: 0, max: 20, default: 3,
    help: 'Most open tickets one player can have at once. 0 = no limit.' },
  { key: 'ticket_cleanup', label: 'Resolved ticket threads', group: 'Tickets', type: 'choice', choices: ['lock', 'delete'], default: 'lock',
    help: 'lock: lock and archive the thread after saving the transcript. delete: delete it once the transcript is saved.' },
  // Weather: the day's weather posts at midnight UTC; /weather and the Weather button in /ledger-staff appear once the channel is set.
  { key: 'weather_channel', label: 'Weather channel', group: 'Weather', type: 'channel', channelTypes: TEXT,
    help: 'Optional. The day\u2019s weather posts here at midnight UTC. Weather is off if blank.' },
  { key: 'weather_climate', label: 'Climate', group: 'Weather', type: 'choice', choices: CLIMATE_KEYS, default: 'temperate',
    help: `What the weather is like: ${CLIMATE_KEYS.map(k => `${k} (${CLIMATES[k].basedOn})`).join(', ')}.` },
  // Events: /ledger-event appears once the event channel is set.
  { key: 'event_channel', label: 'Event channel', group: 'Events', type: 'channel', channelTypes: TEXT,
    help: 'Optional. Where events post. Events are off if blank.' },
  { key: 'event_host_roles', label: 'Event host roles', group: 'Events', type: 'roles',
    help: 'Roles that can post events (your DMs, for example). Staff always can.' },
  { key: 'event_timezone', label: 'Event time zone', group: 'Events', type: 'text', timezone: true, max: 60, default: 'America/Chicago',
    help: 'Time zone hosts write event times in until they pick their own.' },
  // Quests (quest-enabled servers only)
  { key: 'quest_test_channel', label: 'Quest test channel', group: 'Quests', type: 'channel', channelTypes: TEXT, quests: true, required: ['live'], env: 'QUEST_TEST_CHANNEL_ID',
    help: 'Staff channel where test quests can be run.' },
  { key: 'quest_channel', label: 'Quest channel', group: 'Quests', type: 'channel', channelTypes: TEXT, quests: true, env: 'QUEST_CHANNEL_ID',
    help: 'Player channel where live quests are run with !depart.' }
];
export const SETTING = Object.fromEntries(SETTINGS.map(s => [s.key, s]));
export const GROUPS = [...new Set(SETTINGS.map(s => s.group))];

// Values Thaleryn used through hard-coded fallbacks in the code. The import keeps
// them so nothing changes when Step 2 removes those fallbacks from the code.
export const THALERYN_LEGACY = {
  applicant_role: '1553525639661752390',   // roles.js
  adventurer_role: '1553524532873134210',  // roles.js
  directory_forum: '1568995973173219528',  // approval-welcome.js
  bot_commands_channel: '1553519169595646104', // approval-welcome.js
  birthday_channel: '1553528903182585896', // birthdays.js (#announcements)
  lfg_channel: '1553529661135528046',      // text "#looking-for-group" in approval-welcome.js
  display_name: 'Wickhaven'                // "Wickhaven" in welcome and birthday text
};

export const guildConfigSchema = [
  `CREATE TABLE IF NOT EXISTS ledger_guild_config (
    guild_id text PRIMARY KEY,
    mode text NOT NULL DEFAULT 'off' CHECK (mode IN ('off','test','live')),
    settings jsonb NOT NULL DEFAULT '{}',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    updated_by text)`,
  `CREATE TABLE IF NOT EXISTS ledger_guild_config_audit (
    guild_id text NOT NULL, changed_by text NOT NULL, setting text NOT NULL,
    old_value jsonb, new_value jsonb, created_at timestamptz NOT NULL DEFAULT now())`,
  `CREATE INDEX IF NOT EXISTS ledger_guild_config_audit_guild ON ledger_guild_config_audit (guild_id, created_at)`,
  // Step 3 retired test mode; any server still marked test is switched off.
  `UPDATE ledger_guild_config SET mode='off', updated_at=now(), updated_by='step3-retire-test' WHERE mode='test'`,
  // Hunting and mining became channel lists: a single saved channel becomes a list of one.
  ...['hunting_channel', 'mining_channel'].map(k => `UPDATE ledger_guild_config SET settings=jsonb_set(settings,'{${k}}',jsonb_build_array(settings->'${k}')) WHERE jsonb_typeof(settings->'${k}')='string'`)
];

export class SettingError extends Error {}
const snowflake = v => /^\d{17,20}$/.test(String(v ?? '').trim());
const idList = v => (Array.isArray(v) ? v : String(v ?? '').split(',')).map(s => String(s).trim()).filter(Boolean);

// Checks and normalizes one value. null or '' clears the setting.
export function normalizeSetting(key, value) {
  const s = SETTING[key];
  if (!s) throw new SettingError(`Unknown setting: ${key}.`);
  if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && !value.length)) return null;
  if (s.type === 'channel' || s.type === 'role') {
    const id = String(value).trim();
    if (!snowflake(id)) throw new SettingError(`${s.label} must be a Discord ID.`);
    return id;
  }
  if (s.type === 'channels' || s.type === 'roles') {
    const ids = [...new Set(idList(value))];
    const bad = ids.filter(id => !snowflake(id));
    if (bad.length) throw new SettingError(`${s.label} has values that aren’t Discord IDs: ${bad.join(', ')}.`);
    if (ids.length > 50) throw new SettingError(`${s.label} can hold at most 50 entries.`);
    return ids.length ? ids : null;
  }
  if (s.type === 'number') {
    const n = Number(String(value).trim());
    if (!Number.isFinite(n) || n < s.min || n > s.max) throw new SettingError(`${s.label} must be a number from ${s.min} to ${s.max}.`);
    if (s.integer && !Number.isInteger(n)) throw new SettingError(`${s.label} must be a whole number.`);
    return Math.round(n * 10000) / 10000;
  }
  if (s.type === 'choice') {
    const c = String(value).trim().toLowerCase();
    if (!s.choices.includes(c)) throw new SettingError(`${s.label} must be one of: ${s.choices.join(', ')}.`);
    return c;
  }
  if (s.type === 'form') {
    const line = v => String(v ?? '').replace(/\r\n?/g, '\n').trim();
    const title = line(value.title).replace(/\n+/g, ' '), body = line(value.body);
    if (s.titleMax ? !title || !body : !body) throw new SettingError(s.titleMax ? `${s.label} needs both a title and a message.` : `${s.label} can\u2019t be blank.`);
    if (s.titleMax && title.length > s.titleMax) throw new SettingError(`The title can be at most ${s.titleMax} characters.`);
    if (body.length > s.bodyMax) throw new SettingError(`The message is too long once channel links are added (${body.length} of ${s.bodyMax} characters). Shorten it a little.`);
    const result = s.titleMax ? { title, body } : { body };
    if (s.image) {
      const image = String(value.image ?? '').trim() || 'none';
      if (['member', 'server', 'none'].includes(image.toLowerCase())) result.image = image.toLowerCase();
      else if (image.length <= 500 && /^https:\/\/[^\s<>]+$/i.test(image) && URL.canParse(image)) result.image = image;
      else throw new SettingError('The picture must be member, server, none, or a link that starts with https://.');
    }
    return result;
  }
  const text = String(value).trim();
  if (/[\r\n]/.test(text) || text.length > (s.max ?? 100)) throw new SettingError(`${s.label} must be one line of at most ${s.max ?? 100} characters.`);
  if (s.timezone) {
    try { return new Intl.DateTimeFormat('en-US', { timeZone: text }).resolvedOptions().timeZone; }
    catch { throw new SettingError(`${s.label} must be a time zone like America/Chicago or Europe/London.`); }
  }
  if (s.url && !/^https:\/\/(www\.)?discord\.com\/channels\/\d{17,20}\/\d{17,20}(\/\d{17,20})?$/.test(text)) throw new SettingError(`${s.label} must be a Discord message or channel link.`);
  return text;
}

// Settings that must be set before a server can use `mode`.
export function missingForMode(config, mode, { quests = false } = {}) {
  return SETTINGS.filter(s => s.required?.includes(mode) && (!s.quests || quests) && config.settings[s.key] == null).map(s => s.key);
}

const defaults = guildId => ({ guildId, mode: 'off', settings: {}, exists: false });
const rowToConfig = r => ({ guildId: r.guild_id, mode: r.mode, settings: r.settings ?? {}, exists: true, updatedAt: r.updated_at, updatedBy: r.updated_by });

export class GuildConfigStore {
  constructor(pool) { this.pool = pool; this.cache = new Map(); }
  async init() { for (const sql of guildConfigSchema) await this.pool.query(sql); }

  // Cached. Servers with no row read as mode 'off' with no settings.
  async get(guildId) {
    if (this.cache.has(guildId)) return this.cache.get(guildId);
    const row = (await this.pool.query('SELECT * FROM ledger_guild_config WHERE guild_id=$1', [guildId])).rows[0];
    const config = row ? rowToConfig(row) : defaults(guildId);
    this.cache.set(guildId, config);
    return config;
  }
  async guilds() { return (await this.pool.query('SELECT guild_id FROM ledger_guild_config ORDER BY guild_id')).rows.map(r => r.guild_id); }
  // Creates the row (mode off) if it doesn't exist. Used when the bot joins a server.
  async ensure(guildId, changedBy = 'system') {
    await this.pool.query('INSERT INTO ledger_guild_config (guild_id,updated_by) VALUES ($1,$2) ON CONFLICT DO NOTHING', [guildId, changedBy]);
    this.cache.delete(guildId);
    return this.get(guildId);
  }

  // Sets several settings at once (null clears one). Every change gets an audit row.
  async update(guildId, changes, changedBy) {
    const normalized = Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, normalizeSetting(k, v)]));
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query('INSERT INTO ledger_guild_config (guild_id,updated_by) VALUES ($1,$2) ON CONFLICT DO NOTHING', [guildId, changedBy]);
      const current = (await db.query('SELECT settings FROM ledger_guild_config WHERE guild_id=$1 FOR UPDATE', [guildId])).rows[0].settings ?? {};
      const next = { ...current };
      for (const [key, value] of Object.entries(normalized)) {
        const old = current[key] ?? null;
        if (JSON.stringify(old) === JSON.stringify(value)) continue;
        if (value === null) delete next[key]; else next[key] = value;
        await db.query('INSERT INTO ledger_guild_config_audit (guild_id,changed_by,setting,old_value,new_value) VALUES ($1,$2,$3,$4,$5)',
          [guildId, changedBy, key, JSON.stringify(old), JSON.stringify(value)]);
      }
      await db.query('UPDATE ledger_guild_config SET settings=$2, updated_at=now(), updated_by=$3 WHERE guild_id=$1', [guildId, JSON.stringify(next), changedBy]);
      await db.query('COMMIT');
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
    finally { db.release(); this.cache.delete(guildId); }
    return this.get(guildId);
  }
  set(guildId, key, value, changedBy) { return this.update(guildId, { [key]: value }, changedBy); }
  clear(guildId, key, changedBy) { return this.update(guildId, { [key]: null }, changedBy); }

  // Refuses with the missing settings when the server isn't ready for `mode`.
  async setMode(guildId, mode, changedBy, { quests = false } = {}) {
    if (!MODES.includes(mode)) throw new SettingError(`Mode must be one of: ${MODES.join(', ')}.`);
    const config = await this.get(guildId);
    const missing = missingForMode(config, mode, { quests });
    if (missing.length) throw new SettingError(`Can’t switch to ${mode}. Set these first: ${missing.map(k => SETTING[k].label).join(', ')}.`);
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      await db.query('INSERT INTO ledger_guild_config (guild_id,updated_by) VALUES ($1,$2) ON CONFLICT DO NOTHING', [guildId, changedBy]);
      const old = (await db.query('SELECT mode FROM ledger_guild_config WHERE guild_id=$1 FOR UPDATE', [guildId])).rows[0].mode;
      if (old !== mode) {
        await db.query('UPDATE ledger_guild_config SET mode=$2, updated_at=now(), updated_by=$3 WHERE guild_id=$1', [guildId, mode, changedBy]);
        await db.query('INSERT INTO ledger_guild_config_audit (guild_id,changed_by,setting,old_value,new_value) VALUES ($1,$2,$3,$4,$5)',
          [guildId, changedBy, 'mode', JSON.stringify(old), JSON.stringify(mode)]);
      }
      await db.query('COMMIT');
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
    finally { db.release(); this.cache.delete(guildId); }
    return this.get(guildId);
  }

  async history(guildId, limit = 20) {
    return (await this.pool.query('SELECT changed_by,setting,old_value,new_value,created_at FROM ledger_guild_config_audit WHERE guild_id=$1 ORDER BY created_at DESC LIMIT $2', [guildId, limit])).rows;
  }
}

// Builds Thaleryn's settings from the old .env values (plus the code's hard-coded
// fallbacks). Invalid values are skipped and reported, never guessed at.
export function settingsFromEnv(env = process.env, legacy = THALERYN_LEGACY) {
  const settings = {}, skipped = [];
  const take = (key, value, source) => {
    try { const v = normalizeSetting(key, value); if (v !== null) settings[key] = v; }
    catch { skipped.push({ key, source }); }
  };
  for (const s of SETTINGS) {
    if (!s.env) continue;
    const raw = env[s.env];
    if (raw !== undefined && String(raw).trim() !== '') take(s.key, raw, s.env);
    else if (legacy[s.key] !== undefined) take(s.key, legacy[s.key], 'code default');
  }
  // The first moderator role is the one pinged for reviews today.
  const firstMod = idList(env.MODERATOR_ROLE_IDS)[0];
  if (firstMod) take('review_ping_role', firstMod, 'MODERATOR_ROLE_IDS (first)');
  const mode = env.LEDGER_LIVE === 'true' ? 'live' : 'off';
  return { settings, mode, skipped };
}

// One-time import for the server in DISCORD_GUILD_ID. Does nothing if that server
// already has a config row, so later /ledger-admin changes are never overwritten.
export async function importFromEnv(pool, guildId, env = process.env) {
  if (!snowflake(guildId)) return { imported: false, reason: 'no-guild' };
  const { settings, mode, skipped } = settingsFromEnv(env);
  const db = await pool.connect();
  try {
    await db.query('BEGIN');
    const created = (await db.query(`INSERT INTO ledger_guild_config (guild_id,mode,settings,updated_by) VALUES ($1,$2,$3,'env-import')
      ON CONFLICT DO NOTHING RETURNING guild_id`, [guildId, mode, JSON.stringify(settings)])).rows.length;
    if (!created) { await db.query('ROLLBACK'); return { imported: false, reason: 'exists' }; }
    await db.query(`INSERT INTO ledger_guild_config_audit (guild_id,changed_by,setting,old_value,new_value) VALUES ($1,'env-import','mode',NULL,$2)`, [guildId, JSON.stringify(mode)]);
    for (const [key, value] of Object.entries(settings))
      await db.query(`INSERT INTO ledger_guild_config_audit (guild_id,changed_by,setting,old_value,new_value) VALUES ($1,'env-import',$2,NULL,$3)`, [guildId, key, JSON.stringify(value)]);
    await db.query('COMMIT');
    return { imported: true, mode, keys: Object.keys(settings), skipped };
  } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
  finally { db.release(); }
}

// Step 2 helpers. `ledger.guildConfig` is the GuildConfigStore (set in bot.js).
// A missing store or a database error reads as "nothing configured", so staff
// checks fail closed: only Administrators pass.
export async function serverSettings(ledger, guildId) {
  try { return (await ledger?.guildConfig?.get(guildId))?.settings ?? {}; } catch { return {}; }
}
export async function staffRoles(ledger, guildId) { return (await serverSettings(ledger, guildId)).staff_roles ?? []; }

// A setting's value, or its default while unset (number/choice settings).
export const settingValue = (settings, key) => settings?.[key] ?? SETTING[key]?.default ?? null;
