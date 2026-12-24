// Scene tracking. Players join a scene in a channel or thread with one or more of
// their characters. The Ledger watches the scene's Tupper posts and DMs a player when
// it's their turn (someone else posted since their last post) or when the scene has
// gone quiet. One active scene per channel or thread; threads work best.
import { UserError, staffAllowed } from './admin.js';
import { staffRoles, settingValue } from './guild-settings.js';
import { card, message, clean, fitLines } from './ui.js';

export const sceneSchema = [
  `CREATE TABLE IF NOT EXISTS ledger_scenes (
    scene_id bigserial PRIMARY KEY, guild_id text NOT NULL, channel_id text NOT NULL, title text NOT NULL,
    started_by text NOT NULL, status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended')),
    created_at timestamptz NOT NULL DEFAULT now(), ended_at timestamptz, ended_by text,
    last_post_at timestamptz, last_post_player text, last_message_id text)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ledger_scenes_one_active ON ledger_scenes (guild_id, channel_id) WHERE status='active'`,
  `CREATE TABLE IF NOT EXISTS ledger_scene_characters (
    scene_id bigint NOT NULL REFERENCES ledger_scenes(scene_id) ON DELETE CASCADE, player_id text NOT NULL,
    character_key text NOT NULL, character_name text NOT NULL, joined_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (scene_id, player_id, character_key))`,
  // One row per player in a scene: their last post and what they've been reminded about.
  `CREATE TABLE IF NOT EXISTS ledger_scene_players (
    scene_id bigint NOT NULL REFERENCES ledger_scenes(scene_id) ON DELETE CASCADE, player_id text NOT NULL,
    joined_at timestamptz NOT NULL DEFAULT now(), last_post_at timestamptz,
    turn_reminded_for timestamptz, stale_reminded_at timestamptz,
    PRIMARY KEY (scene_id, player_id))`,
  `CREATE TABLE IF NOT EXISTS ledger_scene_prefs (
    guild_id text NOT NULL, player_id text NOT NULL, reminders boolean NOT NULL DEFAULT true,
    PRIMARY KEY (guild_id, player_id))`
];

export const MAX_CHARACTERS = 25;
const HOUR = 3600000, DAY = 24 * HOUR;
export const characterKey = name => String(name ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
// A Tupper name matches a scene character if it's the same name, or one is the
// other's first word(s): "Waeren" matches "Waeren Faelax".
export function namesMatch(a, b) {
  a = characterKey(a); b = characterKey(b);
  if (!a || !b) return false;
  return a === b || a.startsWith(b + ' ') || b.startsWith(a + ' ');
}
const ts = v => v == null ? null : new Date(v).getTime();
export const jump = (g, c, m) => `https://discord.com/channels/${g}/${c}${m ? `/${m}` : ''}`;
const ago = ms => { const h = Math.floor(ms / HOUR); return h < 1 ? 'just now' : h < 48 ? `${h} hour${h === 1 ? '' : 's'} ago` : `${Math.floor(h / 24)} days ago`; };

export class SceneStore {
  constructor(pool) { this.pool = pool; this.channels = new Set(); }
  async init() {
    for (const sql of sceneSchema) await this.pool.query(sql);
    await this.loadChannels();
  }
  // Channels with an active scene (kept in memory so every message doesn't hit the database).
  async loadChannels() {
    this.channels = new Set((await this.pool.query("SELECT channel_id FROM ledger_scenes WHERE status='active'")).rows.map(r => r.channel_id));
  }
  isActiveChannel(channelId) { return this.channels.has(channelId); }

  async inChannel(guildId, channelId) {
    const scene = (await this.pool.query("SELECT * FROM ledger_scenes WHERE guild_id=$1 AND channel_id=$2 AND status='active'", [guildId, channelId])).rows[0];
    return scene ? this.withPeople(scene) : null;
  }
  async withPeople(scene) {
    const characters = (await this.pool.query('SELECT player_id,character_key,character_name,joined_at FROM ledger_scene_characters WHERE scene_id=$1 ORDER BY joined_at,character_name', [scene.scene_id])).rows;
    const players = (await this.pool.query('SELECT * FROM ledger_scene_players WHERE scene_id=$1 ORDER BY joined_at', [scene.scene_id])).rows;
    return { ...scene, characters, players };
  }
  async forPlayer(guildId, playerId) {
    const rows = (await this.pool.query(`SELECT s.* FROM ledger_scenes s WHERE s.guild_id=$1 AND s.status='active'
      AND EXISTS (SELECT 1 FROM ledger_scene_players p WHERE p.scene_id=s.scene_id AND p.player_id=$2) ORDER BY COALESCE(s.last_post_at,s.created_at) DESC`, [guildId, playerId])).rows;
    return Promise.all(rows.map(s => this.withPeople(s)));
  }
  async active(guildId) {
    const rows = (await this.pool.query("SELECT * FROM ledger_scenes WHERE guild_id=$1 AND status='active' ORDER BY COALESCE(last_post_at,created_at) DESC", [guildId])).rows;
    return Promise.all(rows.map(s => this.withPeople(s)));
  }

  // Joins a character to the channel's scene, starting the scene if there isn't one.
  async join({ guildId, channelId, title, playerId, characterName, now = new Date() }) {
    const name = String(characterName ?? '').trim().replace(/\s+/g, ' ');
    if (!name || name.length > 80) throw new UserError('Use a character name of 1–80 characters.');
    const key = characterKey(name), at = new Date(now).toISOString();
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      let scene = (await db.query("SELECT * FROM ledger_scenes WHERE guild_id=$1 AND channel_id=$2 AND status='active' FOR UPDATE", [guildId, channelId])).rows[0];
      let created = false;
      if (!scene) {
        const t = String(title ?? '').trim().replace(/[\r\n]+/g, ' ').slice(0, 80) || 'Untitled scene';
        scene = (await db.query('INSERT INTO ledger_scenes (guild_id,channel_id,title,started_by,created_at) VALUES ($1,$2,$3,$4,$5::timestamptz) RETURNING *', [guildId, channelId, t, playerId, at])).rows[0];
        created = true;
      }
      const count = (await db.query('SELECT count(*)::integer AS n FROM ledger_scene_characters WHERE scene_id=$1', [scene.scene_id])).rows[0].n;
      const taken = (await db.query('SELECT player_id FROM ledger_scene_characters WHERE scene_id=$1 AND character_key=$2', [scene.scene_id, key])).rows[0];
      if (taken?.player_id === playerId) { await db.query('ROLLBACK'); return { scene, created: false, already: true, name }; }
      if (taken) throw new UserError(`Someone else already has a character named **${clean(name)}** in this scene.`);
      if (count >= MAX_CHARACTERS) throw new UserError(`A scene can hold at most ${MAX_CHARACTERS} characters.`);
      await db.query('INSERT INTO ledger_scene_characters (scene_id,player_id,character_key,character_name,joined_at) VALUES ($1,$2,$3,$4,$5::timestamptz)', [scene.scene_id, playerId, key, name, at]);
      await db.query('INSERT INTO ledger_scene_players (scene_id,player_id,joined_at) VALUES ($1,$2,$3::timestamptz) ON CONFLICT DO NOTHING', [scene.scene_id, playerId, at]);
      await db.query('COMMIT');
      this.channels.add(channelId);
      return { scene, created, already: false, name };
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
    finally { db.release(); }
  }

  // Removes one of the player's characters (or all of them if characterName is blank).
  // The scene ends when nobody is left.
  async leave({ guildId, channelId, playerId, characterName = null, now = new Date() }) {
    const db = await this.pool.connect();
    try {
      await db.query('BEGIN');
      const scene = (await db.query("SELECT * FROM ledger_scenes WHERE guild_id=$1 AND channel_id=$2 AND status='active' FOR UPDATE", [guildId, channelId])).rows[0];
      if (!scene) throw new UserError('There\u2019s no active scene in this channel.');
      const removed = (await db.query(`DELETE FROM ledger_scene_characters WHERE scene_id=$1 AND player_id=$2${characterName ? ' AND character_key=$3' : ''} RETURNING character_name`,
        characterName ? [scene.scene_id, playerId, characterKey(characterName)] : [scene.scene_id, playerId])).rows.map(r => r.character_name);
      if (!removed.length) throw new UserError(characterName ? `**${clean(characterName)}** isn\u2019t one of your characters in this scene.` : 'You don\u2019t have a character in this scene.');
      const stillIn = (await db.query('SELECT 1 FROM ledger_scene_characters WHERE scene_id=$1 AND player_id=$2 LIMIT 1', [scene.scene_id, playerId])).rows.length;
      if (!stillIn) await db.query('DELETE FROM ledger_scene_players WHERE scene_id=$1 AND player_id=$2', [scene.scene_id, playerId]);
      const left = (await db.query('SELECT 1 FROM ledger_scene_characters WHERE scene_id=$1 LIMIT 1', [scene.scene_id])).rows.length;
      if (!left) await db.query("UPDATE ledger_scenes SET status='ended', ended_at=$2::timestamptz, ended_by=$3 WHERE scene_id=$1", [scene.scene_id, new Date(now).toISOString(), playerId]);
      await db.query('COMMIT');
      if (!left) this.channels.delete(channelId);
      return { scene, removed, ended: !left };
    } catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
    finally { db.release(); }
  }

  async end({ guildId, channelId, by, now = new Date() }) {
    const scene = (await this.pool.query("UPDATE ledger_scenes SET status='ended', ended_at=$3::timestamptz, ended_by=$4 WHERE guild_id=$1 AND channel_id=$2 AND status='active' RETURNING *",
      [guildId, channelId, new Date(now).toISOString(), by])).rows[0];
    this.channels.delete(channelId);
    return scene ?? null;
  }

  // An event's thread was copied to a new one: the scene carries on there, with the same turn.
  async move({ guildId, from, to }) {
    const scene = (await this.pool.query("UPDATE ledger_scenes SET channel_id=$3, last_message_id=NULL WHERE guild_id=$1 AND channel_id=$2 AND status='active' RETURNING *", [guildId, from, to])).rows[0];
    if (scene) { this.channels.add(to); this.channels.delete(from); }
    return scene ?? null;
  }

  // A scene post by a player (from the Ledger's Tupper matching). Only players in the
  // scene count. Older posts never overwrite newer ones.
  async recordPost({ guildId, channelId, playerId, messageId, time }) {
    if (!this.channels.has(channelId)) return false;
    const at = new Date(time).toISOString();
    const scene = (await this.pool.query(`UPDATE ledger_scenes s SET last_post_at=$4::timestamptz, last_post_player=$3, last_message_id=$5
      WHERE s.guild_id=$1 AND s.channel_id=$2 AND s.status='active' AND (s.last_post_at IS NULL OR s.last_post_at<$4::timestamptz)
      AND EXISTS (SELECT 1 FROM ledger_scene_players p WHERE p.scene_id=s.scene_id AND p.player_id=$3) RETURNING s.scene_id`, [guildId, channelId, playerId, at, messageId])).rows[0];
    const r = await this.pool.query(`UPDATE ledger_scene_players p SET last_post_at=GREATEST(COALESCE(p.last_post_at,$3::timestamptz),$3::timestamptz)
      FROM ledger_scenes s WHERE s.scene_id=p.scene_id AND s.guild_id=$1 AND s.channel_id=$4 AND s.status='active' AND p.player_id=$2 RETURNING p.scene_id`, [guildId, playerId, at, channelId]);
    return Boolean(scene || r.rows.length);
  }
  // A Tupper post matched to a scene character by its display name. Used for scenes in
  // channels that don't earn AP, and for NPC Tuppers.
  async recordByName({ guildId, channelId, name, messageId, time }) {
    if (!this.channels.has(channelId)) return false;
    const scene = await this.inChannel(guildId, channelId);
    const hit = scene?.characters.find(c => characterKey(c.character_name) === characterKey(name)) ?? scene?.characters.find(c => namesMatch(c.character_name, name));
    if (!hit) return false;
    return this.recordPost({ guildId, channelId, playerId: hit.player_id, messageId, time });
  }

  async remindersOn(guildId, playerId) {
    const r = (await this.pool.query('SELECT reminders FROM ledger_scene_prefs WHERE guild_id=$1 AND player_id=$2', [guildId, playerId])).rows[0];
    return r ? r.reminders : true;
  }
  async setReminders(guildId, playerId, on) {
    await this.pool.query('INSERT INTO ledger_scene_prefs (guild_id,player_id,reminders) VALUES ($1,$2,$3) ON CONFLICT (guild_id,player_id) DO UPDATE SET reminders=EXCLUDED.reminders', [guildId, playerId, on]);
  }
  async markReminded(sceneId, playerId, { turnFor = null, stale = null }) {
    await this.pool.query(`UPDATE ledger_scene_players SET turn_reminded_for=COALESCE($3::timestamptz,turn_reminded_for), stale_reminded_at=COALESCE($4::timestamptz,stale_reminded_at)
      WHERE scene_id=$1 AND player_id=$2`, [sceneId, playerId, turnFor ? new Date(turnFor).toISOString() : null, stale ? new Date(stale).toISOString() : null]);
  }
}

// Where each player in a scene stands. turnHours / staleDays of 0 turn that reminder off.
export function sceneState(scene, now = Date.now(), { turnHours = 24, staleDays = 3 } = {}) {
  now = ts(now);
  const last = ts(scene.last_post_at), lastActivity = Math.max(last ?? 0, ts(scene.created_at));
  const idle = now - lastActivity;
  return scene.players.map(p => {
    const mine = ts(p.last_post_at), turnFor = ts(p.turn_reminded_for), staleAt = ts(p.stale_reminded_at);
    const isTurn = Boolean(last && scene.last_post_player && scene.last_post_player !== p.player_id && (mine == null || mine < last));
    const dueTurn = Boolean(turnHours > 0 && isTurn && now - last >= turnHours * HOUR && (turnFor == null || turnFor < last));
    const dueStale = Boolean(staleDays > 0 && idle >= staleDays * DAY && (staleAt == null || staleAt < lastActivity || staleAt <= now - staleDays * DAY));
    return { playerId: p.player_id, isTurn, dueTurn, dueStale, idle, characters: scene.characters.filter(c => c.player_id === p.player_id).map(c => c.character_name) };
  });
}
const names = list => list.map(n => `**${clean(n)}**`).join(', ');
const others = (scene, playerId) => scene.characters.filter(c => c.player_id !== playerId).map(c => c.character_name);
export const sceneLink = scene => jump(scene.guild_id, scene.channel_id, scene.last_message_id);

// One DM per player listing every scene that's waiting on them.
export function reminderCard(serverName, items, now = Date.now()) {
  const fields = items.slice(0, 10).map(({ scene, state }) => {
    const lastBy = scene.last_post_player ? names(scene.characters.filter(c => c.player_id === scene.last_post_player).map(c => c.character_name)) : null;
    const status = state.isTurn ? `✍️ **Your turn.** ${lastBy ?? 'Someone'} posted ${ago(now - ts(scene.last_post_at))}.`
      : `🕯️ **Gone quiet.** No posts for ${Math.floor(state.idle / DAY)} days.${scene.last_post_player === state.playerId ? ' The last post was yours: nudge your partners or end the scene.' : ''}`;
    const with_ = others(scene, state.playerId);
    return { name: clean(scene.title).slice(0, 200), value: `${status}\nYou: ${names(state.characters)}${with_.length ? ` • With: ${names(with_)}` : ''}\n[Jump back in](${sceneLink(scene)})` };
  });
  return message(card({ title: '🕯️ Your scenes miss you', description: `${items.length === 1 ? 'A scene' : `**${items.length}** scenes`} in **${clean(serverName)}** ${items.length === 1 ? 'is' : 'are'} waiting for you.${items.length > 10 ? ' Showing the first 10; see `/scene list` for the rest.' : ''}`,
    tone: 'warning', fields, footer: 'Turn these off with /scene reminders' }));
}

// Sends due reminders for one server. send(playerId, payload) DMs the player.
export async function runSceneReminders({ guildId, serverName, settings, store, send, now = Date.now() }) {
  const turnHours = settingValue(settings, 'scene_turn_hours'), staleDays = settingValue(settings, 'scene_stale_days');
  if (!turnHours && !staleDays) return { sent: 0 };
  const byPlayer = new Map();
  for (const scene of await store.active(guildId))
    for (const state of sceneState(scene, now, { turnHours, staleDays }))
      if (state.dueTurn || state.dueStale) byPlayer.set(state.playerId, [...(byPlayer.get(state.playerId) ?? []), { scene, state }]);
  let sent = 0;
  for (const [playerId, items] of byPlayer) {
    const muted = !(await store.remindersOn(guildId, playerId));
    if (!muted) { try { await send(playerId, reminderCard(serverName, items, now)); sent++; } catch { /* DMs closed: mark anyway so we don't retry every half hour */ } }
    for (const { scene, state } of items) await store.markReminded(scene.scene_id, playerId, { turnFor: state.dueTurn || state.isTurn ? scene.last_post_at : null, stale: state.dueStale ? now : null });
  }
  return { sent };
}

// ---- Slash command ----
const THREADS_AND_TEXT = [0, 5, 10, 11, 12];
const charOpt = (description, required) => ({ type: 3, name: 'character', description, required, autocomplete: true, max_length: 80 });
export const sceneCommand = {
  name: 'scene', description: 'Track your RP scenes and get reminded when it\u2019s your turn', dm_permission: false,
  options: [
    { type: 1, name: 'join', description: 'Add one of your characters to the scene in this channel (starts one if needed)', options: [
      charOpt('Your character in this scene', true), { type: 3, name: 'title', description: 'Scene title, if you\u2019re starting it (defaults to the channel name)', required: false, max_length: 80 }] },
    { type: 1, name: 'leave', description: 'Take one of your characters out of the scene in this channel', options: [charOpt('Character to remove (blank = all of yours)', false)] },
    { type: 1, name: 'end', description: 'End a scene (the player who started it, or staff)', options: [
      { type: 7, name: 'channel', description: 'Channel or thread of the scene (defaults to this one)', required: false, channel_types: THREADS_AND_TEXT }] },
    { type: 1, name: 'info', description: 'Who\u2019s in the scene in this channel, and whose turn it is' },
    { type: 1, name: 'list', description: 'Your active scenes', options: [{ type: 5, name: 'everyone', description: 'Staff: every active scene in the server', required: false }] },
    { type: 1, name: 'reminders', description: 'Turn your scene reminder DMs on or off', options: [
      { type: 3, name: 'setting', description: 'on or off', required: true, choices: [{ name: 'on', value: 'on' }, { name: 'off', value: 'off' }] }] }
  ]
};

// Character suggestions: in-scene characters for leave; approved characters and
// registered Tupper names for join.
export async function sceneAutocomplete(interaction, store) {
  const typed = characterKey(interaction.options.getFocused() ?? ''), g = interaction.guildId, u = interaction.user.id;
  let list = [];
  if (interaction.options.getSubcommand() === 'leave') {
    const scene = await store.inChannel(g, interaction.channelId);
    list = scene?.characters.filter(c => c.player_id === u).map(c => c.character_name) ?? [];
  } else {
    const q = async (sql) => (await store.pool.query(sql, [g, u]).catch(() => ({ rows: [] }))).rows.map(r => r.name);
    list = [...await q("SELECT name FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND status='approved' ORDER BY name"),
      ...await q('SELECT name FROM ledger_proxy_registrations WHERE guild_id=$1 AND player_id=$2 ORDER BY name')];
  }
  const seen = new Set();
  return list.filter(n => { const k = characterKey(n); if (seen.has(k) || !k.includes(typed)) return false; seen.add(k); return true; })
    .slice(0, 25).map(n => ({ name: n.slice(0, 100), value: n.slice(0, 80) }));
}

function sceneFields(scene, states) {
  const byPlayer = new Map(states.map(s => [s.playerId, s]));
  const lines = scene.players.map(p => {
    const s = byPlayer.get(p.player_id);
    return `${s?.isTurn ? '✍️' : '•'} <@${p.player_id}>: ${names(s?.characters ?? [])}${s?.isTurn ? ' (their turn)' : scene.last_post_player === p.player_id ? ' (posted last)' : ''}`;
  });
  return [{ name: 'Characters', value: fitLines(lines) }, { name: 'Last post', value: scene.last_post_at ? `[${ago(Date.now() - ts(scene.last_post_at))}](${sceneLink(scene)})` : 'No posts yet', inline: true },
    { name: 'Started by', value: `<@${scene.started_by}>`, inline: true }];
}

async function isStaff(interaction, ledger, guildId) {
  const member = interaction.member?.roles?.cache ? interaction.member : await interaction.guild.members.fetch(interaction.user.id);
  return staffAllowed(member, await staffRoles(ledger, guildId));
}

// ledger: the server's ledger view (ledger.scenes is the SceneStore).
export async function handleScene(interaction, ledger, guildId, { settings = {} } = {}) {
  const store = ledger.scenes, sub = interaction.options.getSubcommand(), u = interaction.user.id;
  const opts = { turnHours: settingValue(settings, 'scene_turn_hours'), staleDays: settingValue(settings, 'scene_stale_days') };
  const here = interaction.channelId;
  if (sub === 'reminders') {
    const on = interaction.options.getString('setting', true) === 'on';
    await store.setReminders(guildId, u, on);
    return message(card({ title: on ? '🔔 Scene reminders on' : '🔕 Scene reminders off', description: on ? 'The Ledger will DM you when it\u2019s your turn in a scene, or when one of your scenes goes quiet.' : 'No more scene DMs from this server. `/scene list` still shows whose turn it is.', tone: on ? 'success' : 'neutral' }));
  }
  if (sub === 'list') {
    const everyone = interaction.options.getBoolean('everyone') ?? false;
    if (everyone && !await isStaff(interaction, ledger, guildId)) throw new UserError('Only staff can list every scene.');
    const scenes = everyone ? await store.active(guildId) : await store.forPlayer(guildId, u);
    if (!scenes.length) return message(card({ title: '🎭 No active scenes', description: everyone ? 'Nobody is tracking a scene right now.' : 'Start one by running `/scene join` in the channel or thread where your scene is happening.', tone: 'neutral' }));
    const fields = scenes.slice(0, 20).map(scene => {
      const states = sceneState(scene, Date.now(), opts);
      if (everyone) return { name: clean(scene.title).slice(0, 200), value: `${names(scene.characters.map(c => c.character_name))}\n${scene.last_post_at ? `Last post ${ago(Date.now() - ts(scene.last_post_at))}` : 'No posts yet'} • [Open](${sceneLink(scene)})` };
      const me = states.find(s => s.playerId === u);
      const with_ = others(scene, u);
      return { name: `${me?.isTurn ? '✍️ ' : ''}${clean(scene.title)}`.slice(0, 200), value: `You: ${names(me?.characters ?? [])}${with_.length ? `\nWith: ${names(with_)}` : '\nNobody else has joined yet'}\n${me?.isTurn ? '**Your turn**' : scene.last_post_player === u ? 'Waiting on the others' : scene.last_post_at ? 'Waiting on the others' : 'No posts yet'} • [Jump in](${sceneLink(scene)})` };
    });
    const mine = everyone ? 0 : scenes.filter(s => sceneState(s, Date.now(), opts).find(x => x.playerId === u)?.isTurn).length;
    return message(card({ title: everyone ? '🎭 Every active scene' : '🎭 Your scenes', description: `${scenes.length} active scene${scenes.length === 1 ? '' : 's'}${everyone ? '' : mine ? ` • **${mine}** waiting on you` : ''}.${scenes.length > 20 ? ' Showing the 20 most recent.' : ''}`, tone: 'info', fields }));
  }
  if (sub === 'info') {
    const scene = await store.inChannel(guildId, here);
    if (!scene) return message(card({ title: 'No scene here', description: 'There\u2019s no active scene in this channel. Start one with `/scene join`.', tone: 'neutral' }));
    return message(card({ title: `🎭 ${scene.title}`, description: 'Posts by scene characters move the turn along. Join with `/scene join`.', tone: 'info', fields: sceneFields(scene, sceneState(scene, Date.now(), opts)) }));
  }
  if (sub === 'join') {
    if (!interaction.channel?.isTextBased?.()) throw new UserError('Run this in the channel or thread where the scene is happening.');
    const r = await store.join({ guildId, channelId: here, title: interaction.options.getString('title') ?? interaction.channel?.name, playerId: u, characterName: interaction.options.getString('character', true) });
    const scene = await store.inChannel(guildId, here);
    if (r.already) return message(card({ title: 'Already in this scene', description: `**${clean(r.name)}** is already in **${clean(scene.title)}**.`, tone: 'neutral' }));
    return message(card({ title: r.created ? `🎭 Scene started: ${scene.title}` : `🎭 Joined: ${scene.title}`, description: `**${clean(r.name)}** is in the scene. The Ledger tracks Tupper posts here and DMs you when it\u2019s your turn${opts.staleDays ? ` or when the scene goes quiet for ${opts.staleDays} days` : ''}.`, tone: 'success',
      fields: [...sceneFields(scene, sceneState(scene, Date.now(), opts)), { name: 'Good to know', value: 'Other players join with `/scene join` here. Post as your Tupper with the same name you joined with. `/scene leave` takes a character out; `/scene reminders off` mutes the DMs.' }] }));
  }
  if (sub === 'leave') {
    const r = await store.leave({ guildId, channelId: here, playerId: u, characterName: interaction.options.getString('character') });
    return message(card({ title: r.ended ? '🎭 Scene ended' : '🎭 Left the scene', description: `${names(r.removed)} ${r.removed.length === 1 ? 'has' : 'have'} left **${clean(r.scene.title)}**.${r.ended ? ' Nobody was left, so the scene has ended.' : ''}`, tone: 'neutral' }));
  }
  if (sub === 'end') {
    const target = interaction.options.getChannel('channel')?.id ?? here;
    const scene = await store.inChannel(guildId, target);
    if (!scene) throw new UserError(`There\u2019s no active scene in <#${target}>.`);
    if (scene.started_by !== u && !await isStaff(interaction, ledger, guildId)) throw new UserError(`Only <@${scene.started_by}> (who started it) or staff can end this scene. You can take your own characters out with \`/scene leave\`.`);
    await store.end({ guildId, channelId: target, by: u });
    return message(card({ title: '🎭 Scene ended', description: `**${clean(scene.title)}** in <#${target}> has ended. No more reminders for it.`, tone: 'neutral', fields: [{ name: 'Characters', value: names(scene.characters.map(c => c.character_name)) || '—' }] }));
  }
  throw new UserError('Unknown scene command.');
}
