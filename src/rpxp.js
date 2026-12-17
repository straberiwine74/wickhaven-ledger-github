// RP XP: in-character posts bank base XP per character; players claim it with
// /ledger-xp claim and apply it in Avrae with the !ledgerxp alias, which adds the
// level multiplier and gold. The Ledger then reads Avrae's signed reply to close
// the claim. Rates are per server (/ledger-setup rewards); unset = Alluria's defaults.
import { randomInt } from 'node:crypto';
import { serverDay } from './activity.js';
import { UserError, staffAllowed } from './admin.js';
import { settingValue, serverSettings, staffRoles } from './guild-settings.js';
import { parseVerificationResponse } from './quest.js';
import { card, message, clean } from './ui.js';

export const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const round2 = n => Math.round(n * 100) / 100;
const num = v => Number(v ?? 0);
export const characterKey = name => clean(name).replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 80);
const fmt = n => { const r = round2(num(n)); return Number.isInteger(r) ? r.toLocaleString('en-US') : r.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 }); };
const dayName = d => d.charAt(0).toUpperCase() + d.slice(1);

// The server's RP XP rules, with defaults filled in.
export function rpxpRules(settings = {}) {
  const v = k => settingValue(settings, k);
  const rules = { perWord: num(v('rpxp_per_word')), perPost: num(v('rpxp_per_post')), dailyCap: num(v('rpxp_daily_cap')), minClaim: num(v('rpxp_min_claim')), maxClaim: num(v('rpxp_max_claim')),
    anytime: v('rpxp_claim_anytime') === 'on', claimDay: v('rpxp_reminder_day'), channel: settings.rpxp_channel ?? null, pingRole: settings.rpxp_ping_role ?? null };
  rules.on = rules.perWord > 0 || rules.perPost > 0;
  return rules;
}
// Base XP for one post (before the daily cap).
export const postXP = (words, rules) => (!rules.on || !Number.isInteger(words) || words < 1) ? 0 : round2(words * rules.perWord + rules.perPost);
export const claimOpen = (rules, time = Date.now()) => rules.anytime || DAYS[new Date(time).getUTCDay()] === rules.claimDay;

// Claim codes skip look-alike characters (0/O, 1/I/L).
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const newCode = () => Array.from({ length: 5 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
export const CODE = /^[A-Z2-9]{5}$/;

export const rpxpSchema = [
  `CREATE TABLE IF NOT EXISTS ledger_rpxp_bank (
    guild_id text NOT NULL, player_id text NOT NULL, character_key text NOT NULL, character_name text NOT NULL,
    banked numeric(14,2) NOT NULL DEFAULT 0 CHECK (banked >= 0), earned numeric(14,2) NOT NULL DEFAULT 0,
    updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (guild_id, player_id, character_key))`,
  `CREATE TABLE IF NOT EXISTS ledger_rpxp_days (
    guild_id text NOT NULL, player_id text NOT NULL, day text NOT NULL, xp numeric(14,2) NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, player_id, day))`,
  `CREATE TABLE IF NOT EXISTS ledger_rpxp_events (
    guild_id text NOT NULL, post_id text NOT NULL, player_id text NOT NULL, character_key text NOT NULL,
    day text NOT NULL, words integer NOT NULL, xp numeric(14,2) NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (guild_id, post_id))`,
  `CREATE TABLE IF NOT EXISTS ledger_rpxp_claims (
    guild_id text NOT NULL, code text NOT NULL, player_id text NOT NULL, character_key text NOT NULL, character_name text NOT NULL,
    amount integer NOT NULL CHECK (amount > 0), status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','applied','cancelled')),
    created_at timestamptz NOT NULL DEFAULT now(), settled_at timestamptz, avrae_message text, avrae_character text,
    final_xp integer, gold integer, verified boolean, PRIMARY KEY (guild_id, code))`,
  `CREATE INDEX IF NOT EXISTS ledger_rpxp_claims_player ON ledger_rpxp_claims (guild_id, player_id, status)`,
  `CREATE TABLE IF NOT EXISTS ledger_rpxp_adjustments (
    guild_id text NOT NULL, request_id text NOT NULL, moderator_id text NOT NULL, player_id text NOT NULL,
    character_key text NOT NULL, delta numeric(14,2) NOT NULL, before_xp numeric(14,2) NOT NULL, after_xp numeric(14,2) NOT NULL,
    reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (guild_id, request_id))`,
  `CREATE TABLE IF NOT EXISTS ledger_rpxp_reminders (guild_id text NOT NULL, day text NOT NULL, PRIMARY KEY (guild_id, day))`
];

async function tx(pool, fn) {
  const db = await pool.connect();
  try { await db.query('BEGIN'); const r = await fn(db); await db.query('COMMIT'); return r; }
  catch (e) { await db.query('ROLLBACK').catch(() => {}); throw e; }
  finally { db.release(); }
}

export class RpxpStore {
  constructor(pool) { this.pool = pool; }
  async init() { for (const sql of rpxpSchema) await this.pool.query(sql); }

  // Banks base XP for one counted post. postId deduplicates; the daily cap is per player.
  async bank({ guildId, playerId, characterName, postId, words, time = Date.now(), settings = {} }) {
    const rules = rpxpRules(settings), xp = postXP(words, rules), key = characterKey(characterName);
    if (!xp || !key) return { credited: 0, xp: 0, off: !rules.on };
    const day = serverDay(new Date(time));
    return tx(this.pool, async db => {
      await db.query('INSERT INTO ledger_rpxp_days (guild_id,player_id,day) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [guildId, playerId, day]);
      const today = num((await db.query('SELECT xp FROM ledger_rpxp_days WHERE guild_id=$1 AND player_id=$2 AND day=$3 FOR UPDATE', [guildId, playerId, day])).rows[0].xp);
      if ((await db.query('SELECT 1 FROM ledger_rpxp_events WHERE guild_id=$1 AND post_id=$2', [guildId, postId])).rows.length) return { duplicate: true, credited: 0, xp };
      const credited = rules.dailyCap > 0 ? round2(Math.max(0, Math.min(xp, rules.dailyCap - today))) : xp;
      await db.query('INSERT INTO ledger_rpxp_events (guild_id,post_id,player_id,character_key,day,words,xp) VALUES ($1,$2,$3,$4,$5,$6,$7)', [guildId, postId, playerId, key, day, words, credited]);
      if (credited > 0) {
        await db.query('UPDATE ledger_rpxp_days SET xp=xp+$4 WHERE guild_id=$1 AND player_id=$2 AND day=$3', [guildId, playerId, day, credited]);
        await db.query(`INSERT INTO ledger_rpxp_bank (guild_id,player_id,character_key,character_name,banked,earned) VALUES ($1,$2,$3,$4,$5,$5)
          ON CONFLICT (guild_id,player_id,character_key) DO UPDATE SET banked=ledger_rpxp_bank.banked+$5, earned=ledger_rpxp_bank.earned+$5, character_name=$4, updated_at=now()`,
        [guildId, playerId, key, clean(characterName).trim().slice(0, 80), credited]);
      }
      return { duplicate: false, credited, xp, capped: credited < xp, today: round2(today + credited), cap: rules.dailyCap };
    });
  }

  async banks(guildId, playerId) {
    return (await this.pool.query('SELECT character_key,character_name,banked,earned FROM ledger_rpxp_bank WHERE guild_id=$1 AND player_id=$2 ORDER BY character_name', [guildId, playerId])).rows
      .map(r => ({ key: r.character_key, name: r.character_name, banked: num(r.banked), earned: num(r.earned) }));
  }
  async openClaims(guildId, playerId) {
    return (await this.pool.query("SELECT code,character_key,character_name,amount,created_at FROM ledger_rpxp_claims WHERE guild_id=$1 AND player_id=$2 AND status='open' ORDER BY created_at", [guildId, playerId])).rows;
  }
  async today(guildId, playerId, time = Date.now()) {
    return num((await this.pool.query('SELECT xp FROM ledger_rpxp_days WHERE guild_id=$1 AND player_id=$2 AND day=$3', [guildId, playerId, serverDay(new Date(time))])).rows[0]?.xp);
  }

  // Moves whole base XP from a character's bank into a new open claim.
  // One open claim per character: asking again returns the same claim.
  async claim({ guildId, playerId, character = null, settings = {}, time = Date.now() }) {
    const rules = rpxpRules(settings);
    if (!rules.on) throw new UserError('RP XP is turned off in this server.');
    if (!claimOpen(rules, time)) throw new UserError(`RP XP claims open on **${dayName(rules.claimDay)}s** (UTC). Check your bank any time with \`/ledger-xp view\`.`);
    return tx(this.pool, async db => {
      const banks = (await db.query('SELECT character_key,character_name,banked FROM ledger_rpxp_bank WHERE guild_id=$1 AND player_id=$2 ORDER BY character_name FOR UPDATE', [guildId, playerId])).rows;
      let bank;
      if (character) {
        const key = characterKey(character);
        bank = banks.find(b => b.character_key === key);
        if (!bank) throw new UserError(`No RP XP is banked for **${clean(character)}**. Use \`/ledger-xp view\` to see your characters.`);
      } else {
        const withXP = banks.filter(b => num(b.banked) >= 1);
        if (withXP.length !== 1) throw new UserError(withXP.length ? `Choose a character: ${withXP.map(b => `**${clean(b.character_name)}**`).join(', ')}.` : 'You don\u2019t have any RP XP banked yet. Write in character and it builds up here.');
        bank = withXP[0];
      }
      const open = (await db.query("SELECT code,amount,character_name FROM ledger_rpxp_claims WHERE guild_id=$1 AND player_id=$2 AND character_key=$3 AND status='open'", [guildId, playerId, bank.character_key])).rows[0];
      if (open) return { existing: true, code: open.code, amount: open.amount, name: open.character_name, remaining: num(bank.banked) };
      let amount = Math.floor(num(bank.banked));
      if (rules.maxClaim > 0) amount = Math.min(amount, rules.maxClaim);
      if (amount < rules.minClaim || amount < 1) throw new UserError(`**${clean(bank.character_name)}** has **${fmt(bank.banked)}** RP XP banked. The minimum claim is **${fmt(rules.minClaim)}**.`);
      let code;
      for (let i = 0; i < 20 && !code; i++) { const c = newCode(); if (!(await db.query('SELECT 1 FROM ledger_rpxp_claims WHERE guild_id=$1 AND code=$2', [guildId, c])).rows.length) code = c; }
      if (!code) throw new Error('Could not create a claim code.');
      await db.query('UPDATE ledger_rpxp_bank SET banked=banked-$4, updated_at=now() WHERE guild_id=$1 AND player_id=$2 AND character_key=$3', [guildId, playerId, bank.character_key, amount]);
      await db.query('INSERT INTO ledger_rpxp_claims (guild_id,code,player_id,character_key,character_name,amount) VALUES ($1,$2,$3,$4,$5,$6)', [guildId, code, playerId, bank.character_key, bank.character_name, amount]);
      return { existing: false, code, amount, name: bank.character_name, remaining: round2(num(bank.banked) - amount) };
    });
  }

  // Cancels the player's open claims (or one code) and returns the XP to the bank.
  async cancel({ guildId, playerId, code = null }) {
    return tx(this.pool, async db => {
      const rows = (await db.query(`SELECT code,character_key,character_name,amount FROM ledger_rpxp_claims WHERE guild_id=$1 AND player_id=$2 AND status='open'${code ? ' AND code=$3' : ''} FOR UPDATE`,
        code ? [guildId, playerId, code.toUpperCase()] : [guildId, playerId])).rows;
      for (const r of rows) {
        await db.query("UPDATE ledger_rpxp_claims SET status='cancelled', settled_at=now() WHERE guild_id=$1 AND code=$2", [guildId, r.code]);
        await db.query('UPDATE ledger_rpxp_bank SET banked=banked+$4, updated_at=now() WHERE guild_id=$1 AND player_id=$2 AND character_key=$3', [guildId, playerId, r.character_key, r.amount]);
      }
      return rows.map(r => ({ code: r.code, name: r.character_name, amount: r.amount }));
    });
  }

  // Closes a claim from Avrae's !ledgerxp reply. Returns { ok } or { problem }.
  async applied({ guildId, code, playerId, base, finalXp, gold, characterName, messageId, verified }) {
    return tx(this.pool, async db => {
      const c = (await db.query('SELECT * FROM ledger_rpxp_claims WHERE guild_id=$1 AND code=$2 FOR UPDATE', [guildId, code])).rows[0];
      if (!c) return { problem: 'unknown' };
      const claim = { code: c.code, playerId: c.player_id, name: c.character_name, amount: c.amount, status: c.status, avraeMessage: c.avrae_message };
      if (c.player_id !== playerId) return { problem: 'wrong-player', claim };
      if (c.status === 'applied') return { problem: c.avrae_message === messageId ? 'duplicate' : 'reused', claim };
      if (c.status === 'cancelled') return { problem: 'cancelled', claim };
      if (c.amount !== base) return { problem: 'amount', claim };
      await db.query(`UPDATE ledger_rpxp_claims SET status='applied', settled_at=now(), avrae_message=$3, avrae_character=$4, final_xp=$5, gold=$6, verified=$7 WHERE guild_id=$1 AND code=$2`,
        [guildId, code, messageId, String(characterName ?? '').slice(0, 80), finalXp, gold, verified]);
      const left = (await db.query('SELECT banked FROM ledger_rpxp_bank WHERE guild_id=$1 AND player_id=$2 AND character_key=$3', [guildId, playerId, c.character_key])).rows[0];
      return { ok: true, claim, remaining: num(left?.banked) };
    });
  }

  // Staff correction to a character's bank, with a recorded reason. Idempotent per request.
  async adjust({ guildId, playerId, character, delta, moderatorId, requestId, reason }) {
    const key = characterKey(character);
    if (!key) throw new UserError('Give the character name the XP is banked under.');
    if (!Number.isFinite(delta) || delta === 0 || Math.abs(delta) > 100000) throw new UserError('Change must be between -100,000 and 100,000 and not 0.');
    reason = String(reason ?? '').trim();
    if (reason.length < 5 || reason.length > 300) throw new UserError('Provide a reason of 5–300 characters.');
    return tx(this.pool, async db => {
      const prior = (await db.query('SELECT before_xp,after_xp FROM ledger_rpxp_adjustments WHERE guild_id=$1 AND request_id=$2', [guildId, requestId])).rows[0];
      if (prior) return { duplicate: true, before: num(prior.before_xp), after: num(prior.after_xp) };
      await db.query('INSERT INTO ledger_rpxp_bank (guild_id,player_id,character_key,character_name) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [guildId, playerId, key, clean(character).trim().slice(0, 80)]);
      const before = num((await db.query('SELECT banked FROM ledger_rpxp_bank WHERE guild_id=$1 AND player_id=$2 AND character_key=$3 FOR UPDATE', [guildId, playerId, key])).rows[0].banked);
      const after = round2(before + delta);
      if (after < 0) throw new UserError(`That character has ${fmt(before)} XP banked. The bank can\u2019t go below 0.`);
      await db.query('UPDATE ledger_rpxp_bank SET banked=$4, earned=earned+GREATEST($5::numeric,0), updated_at=now() WHERE guild_id=$1 AND player_id=$2 AND character_key=$3', [guildId, playerId, key, after, delta]);
      await db.query('INSERT INTO ledger_rpxp_adjustments (guild_id,request_id,moderator_id,player_id,character_key,delta,before_xp,after_xp,reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [guildId, requestId, moderatorId, playerId, key, delta, before, after, reason]);
      return { duplicate: false, before, after };
    });
  }

  // True the first time it's called for a server on a given UTC day.
  async reminderDue(guildId, day) {
    return (await this.pool.query('INSERT INTO ledger_rpxp_reminders (guild_id,day) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING day', [guildId, day])).rows.length > 0;
  }
}

// ---- Slash commands ----
export const rpxpCommands = [
  { name: 'ledger-xp', description: 'Your banked RP XP and claims', options: [
    { type: 1, name: 'view', description: 'See the RP XP banked for each of your characters' },
    { type: 1, name: 'claim', description: 'Claim a character\u2019s banked RP XP, then apply it in Avrae', options: [
      { type: 3, name: 'character', description: 'Character the XP is banked under (your Tupper name)', required: false, autocomplete: true, max_length: 80 }] },
    { type: 1, name: 'cancel', description: 'Cancel a claim you haven\u2019t used and put the XP back in the bank', options: [
      { type: 3, name: 'code', description: 'Claim code; leave blank to cancel all your open claims', required: false, max_length: 5, min_length: 5 }] }
  ] },
  { name: 'ledger-xp-adjust', description: 'Staff: add or remove a character\u2019s banked RP XP with a recorded reason', default_member_permissions: '0', options: [
    { type: 6, name: 'player', description: 'Player', required: true },
    { type: 3, name: 'character', description: 'Character name the XP is banked under', required: true, max_length: 80 },
    { type: 10, name: 'change', description: 'Base XP to add (or remove, with a minus sign)', required: true, min_value: -100000, max_value: 100000 },
    { type: 3, name: 'reason', description: 'Reason for the correction', required: true, max_length: 300 }
  ] }
];
export const RPXP_COMMANDS = new Set(rpxpCommands.map(c => c.name));

const claimCard = (r, rules) => card({
  title: r.existing ? '🎟️ You already have a claim open' : '🎟️ RP XP claimed',
  description: `**${fmt(r.amount)}** base XP from **${clean(r.name)}**${r.existing ? ' is waiting to be applied' : ''}.\n\nRun this in Avrae with **${clean(r.name)}** as your active character:\n\`!ledgerxp ${r.amount} ${r.code}\``,
  tone: 'success',
  fields: [{ name: 'Left in the bank', value: `${fmt(r.remaining)} XP`, inline: true }, { name: 'Claim code', value: `\`${r.code}\``, inline: true },
    { name: 'Good to know', value: `Avrae adds your level multiplier and the gold. Wrong character? Run \`/ledger-xp cancel code:${r.code}\` to put it back.` }]
});

export async function handleRpxp(interaction, ledger, guildId) {
  const store = ledger.rpxp, playerId = interaction.user.id;
  const settings = await serverSettings(ledger, guildId), rules = rpxpRules(settings);
  if (interaction.commandName === 'ledger-xp-adjust') {
    const member = await interaction.guild.members.fetch(playerId);
    if (!staffAllowed(member, await staffRoles(ledger, guildId))) throw new UserError('Only administrators or configured moderator roles can use this command.');
    const target = interaction.options.getUser('player', true);
    if (target.bot) throw new UserError('Choose a player, not a bot.');
    const character = interaction.options.getString('character', true), change = interaction.options.getNumber('change', true);
    const r = await store.adjust({ guildId, playerId: target.id, character, delta: round2(change), moderatorId: playerId, requestId: interaction.id, reason: interaction.options.getString('reason', true) });
    if (!r.duplicate && ledger.staffNotice) await ledger.staffNotice(message(card({ title: '⚖️ RP XP adjusted', description: `<@${target.id}> • **${clean(character)}** • by <@${playerId}>`, tone: 'neutral',
      fields: [{ name: 'Bank', value: `${fmt(r.before)} → **${fmt(r.after)}** XP`, inline: true }, { name: 'Reason', value: clean(interaction.options.getString('reason', true)) }] }))).catch(() => {});
    return message(card({ title: `⚖️ RP XP adjustment ${r.duplicate ? 'already recorded' : 'saved'}`, description: `<@${target.id}> • **${clean(character)}**\nThe reason and your moderator ID are recorded.`, tone: r.duplicate ? 'neutral' : 'success',
      fields: [{ name: 'Bank', value: `${fmt(r.before)} → **${fmt(r.after)}** XP`, inline: true }] }));
  }
  const sub = interaction.options.getSubcommand();
  if (sub === 'claim') return message(claimCard(await store.claim({ guildId, playerId, character: interaction.options.getString('character'), settings }), rules));
  if (sub === 'cancel') {
    const code = interaction.options.getString('code');
    const rows = await store.cancel({ guildId, playerId, code });
    return message(card(rows.length
      ? { title: '↩️ Claim cancelled', description: rows.map(r => `\`${r.code}\` • **${fmt(r.amount)}** XP back in **${clean(r.name)}**\u2019s bank`).join('\n') + '\nIf you already ran `!ledgerxp` for it, tell staff so the XP isn\u2019t counted twice.', tone: 'neutral' }
      : { title: 'Nothing to cancel', description: code ? `You have no open claim with code \`${clean(code).toUpperCase()}\`.` : 'You have no open claims.', tone: 'neutral' }));
  }
  const [banks, open, today] = await Promise.all([store.banks(guildId, playerId), store.openClaims(guildId, playerId), store.today(guildId, playerId)]);
  const when = rules.anytime ? 'Claims are open any day.' : `Claims open on **${dayName(rules.claimDay)}s** (UTC)${claimOpen(rules) ? ', which is today' : ''}.`;
  return message(card({ title: '📒 Your RP XP', description: rules.on ? `Banked base XP from your in-character posts. ${when}` : 'RP XP is turned off in this server.', tone: 'info', fields: [
    ...(banks.length ? [{ name: 'Banked', value: banks.slice(0, 20).map(b => `**${clean(b.name)}**: ${fmt(b.banked)} XP${b.banked >= rules.minClaim ? ' ✅' : ''}`).join('\n') }] : [{ name: 'Banked', value: 'Nothing yet. Write in character with your Tupper and it builds up here.' }]),
    ...(open.length ? [{ name: '🎟️ Waiting to be applied in Avrae', value: open.map(c => `**${clean(c.character_name)}**: \`!ledgerxp ${c.amount} ${c.code}\``).join('\n') }] : []),
    { name: 'Today', value: `${fmt(today)}${rules.dailyCap > 0 ? ` / ${fmt(rules.dailyCap)}` : ''} XP`, inline: true },
    { name: 'Rates', value: `${fmt(rules.perWord)} per word + ${fmt(rules.perPost)} per post`, inline: true },
    { name: 'Minimum claim', value: `${fmt(rules.minClaim)} XP`, inline: true },
    { name: 'How it works', value: '✅ = ready to claim. `/ledger-xp claim`, then run the `!ledgerxp` command it gives you. Avrae adds your level multiplier and the gold.' }] }));
}

// Autocomplete for /ledger-xp claim character.
export async function rpxpAutocomplete(interaction, store) {
  const typed = characterKey(interaction.options.getFocused() ?? '');
  const banks = await store.banks(interaction.guildId, interaction.user.id);
  return banks.filter(b => b.key.includes(typed)).slice(0, 25).map(b => ({ name: `${b.name} (${fmt(b.banked)} XP)`.slice(0, 100), value: b.name.slice(0, 80) }));
}

// ---- Avrae !ledgerxp replies ----
export const ALIAS_FOOTER = /^Ledger RP XP v1 (\{.*\})$/s;
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
// Reads the data block from a !ledgerxp embed footer. Returns null if it isn't one.
export function parseAliasReply(msg) {
  const embed = msg.embeds?.find(e => ALIAS_FOOTER.test(e.footer?.text ?? ''));
  if (!embed) return null;
  let d;
  try { d = JSON.parse(embed.footer.text.match(ALIAS_FOOTER)[1].replace(/"(player|channel|invocation)"\s*:\s*(\d+)/g, '"$1":"$2"')); } catch { return { bad: 'unreadable' }; }
  if (d?.v !== 1 || !CODE.test(d.code ?? '') || !int(d.base, 1, 10000000) || !int(d.xp, 0, 100000000) || !int(d.gp, 0, 100000000) || !/^\d{17,20}$/.test(d.player ?? '') || typeof d.signature !== 'string') return { bad: 'invalid' };
  return { code: d.code, base: d.base, xp: d.xp, gp: d.gp, mult: d.mult, level: d.level, name: String(d.name ?? '').slice(0, 80), player: d.player, channel: String(d.channel ?? ''), invocation: String(d.invocation ?? ''), signature: d.signature };
}
export const ALIAS_MARKER = 8;
// Checks Avrae's signature: a server alias (or workshop alias), our marker, same player,
// channel and message, made in the last 5 minutes. Throws with a reason.
export async function verifyAliasReply(d, msg, verify = async signature => {
  const response = await fetch('https://api.avrae.io/bot/signature/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signature }), signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Object.assign(new Error('Avrae signature verification unavailable.'), { unavailable: true });
  return parseVerificationResponse(await response.text());
}) {
  const proof = await verify(d.signature);
  const fail = reason => { throw new Error(reason); };
  if (!['SERVER_ALIAS', 'WORKSHOP_ALIAS'].includes(proof.scope)) fail('not run from the server\u2019s !ledgerxp alias');
  if (proof.user_data !== ALIAS_MARKER) fail('wrong alias marker');
  if (String(proof.author_id) !== d.player) fail('signed player doesn\u2019t match');
  if (String(proof.channel_id) !== msg.channelId || d.channel !== msg.channelId) fail('signed channel doesn\u2019t match');
  if (String(proof.message_id) !== d.invocation) fail('signed command doesn\u2019t match');
  const age = Date.now() / 1000 - proof.timestamp;
  if (!Number.isFinite(age) || age < -5 || age > 300) fail('signature expired');
  return true;
}

const PROBLEM = {
  unknown: 'No claim with that code exists in this server.',
  'wrong-player': 'That claim belongs to a different player.',
  reused: 'That claim was already applied once.',
  cancelled: 'That claim was cancelled, and its XP went back to the bank.',
  amount: 'The XP amount doesn\u2019t match the claim.',
  unverified: 'Avrae couldn\u2019t confirm this came from the server\u2019s !ledgerxp alias'
};
// Handles one Avrae message. report(payload) posts to the staff log.
export async function handleAliasReply(msg, store, report, verify) {
  const d = parseAliasReply(msg);
  if (!d) return null;
  const link = `https://discord.com/channels/${msg.guildId}/${msg.channelId}/${msg.id}`;
  const flag = (why, extra = []) => report(message(card({ title: '⚠️ RP XP needs a look', description: `${d.player ? `<@${d.player}> • ` : ''}[Avrae result](${link})\n${why}\nAvrae may already have added this XP and gold. Check the character and correct it if needed.`, tone: 'warning', fields: extra }))).catch(() => {});
  if (d.bad) { await flag('The !ledgerxp result couldn\u2019t be read.'); return { problem: d.bad }; }
  let verified = true;
  try { await verifyAliasReply(d, msg, verify); }
  catch (e) {
    if (!e.unavailable) { await flag(`${PROBLEM.unverified}: ${e.message}.`, [{ name: 'Claim', value: `\`${d.code}\` • ${d.base} base XP`, inline: true }]); return { problem: 'unverified' }; }
    verified = false; // Avrae's check is down: accept, but mark it.
  }
  const r = await store.applied({ guildId: msg.guildId, code: d.code, playerId: d.player, base: d.base, finalXp: d.xp, gold: d.gp, characterName: d.name, messageId: msg.id, verified });
  const facts = [{ name: 'Character', value: clean(d.name) || '—', inline: true }, { name: 'XP added', value: `${fmt(d.base)} × ${d.mult} = **${fmt(d.xp)}**`, inline: true }, { name: 'Gold', value: `${fmt(d.gp)} gp`, inline: true }];
  if (r.problem === 'duplicate') return r;
  if (r.problem) { await flag(PROBLEM[r.problem], [{ name: 'Claim', value: `\`${d.code}\` • ${d.base} base XP${r.claim ? ` (claim was ${r.claim.amount} for ${clean(r.claim.name)}, <@${r.claim.playerId}>)` : ''}`, inline: false }, ...facts]); return r; }
  await report(message(card({ title: '🎟️ RP XP applied', description: `<@${d.player}> • [Avrae result](${link})${verified ? '' : '\n⚠️ Avrae\u2019s signature check was unavailable, so this wasn\u2019t verified.'}`, tone: 'success', fields: [{ name: 'Claim', value: `\`${d.code}\` • ${clean(r.claim.name)}`, inline: true }, ...facts] }))).catch(() => {});
  await msg.reply(message(card({ title: '✅ Claim confirmed', description: `**${clean(r.claim.name)}** has **${fmt(r.remaining)}** XP left in the bank.`, tone: 'success' }))).catch(() => {});
  return r;
}

// ---- Weekly reminder ----
export function reminderPayload(rules) {
  const card_ = card({ title: '📒 Claim your RP XP', description: rules.anytime
    ? 'A friendly reminder to claim the RP XP your characters have banked.'
    : `RP XP claims are **open today** (until midnight UTC).`, tone: 'info', fields: [
    { name: 'How', value: '1. `/ledger-xp view` to see what each character has banked\n2. `/ledger-xp claim` for a character\n3. Run the `!ledgerxp` command it gives you, with that character active in Avrae' },
    { name: 'Minimum claim', value: `${fmt(rules.minClaim)} XP`, inline: true }] });
  return { ...message(card_), ...(rules.pingRole ? { content: `<@&${rules.pingRole}>`, allowedMentions: { parse: [], roles: [rules.pingRole] } } : {}) };
}
// Posts the reminder once on the claim day. send(channelId, payload).
export async function runReminder(guildId, settings, store, send, time = Date.now()) {
  const rules = rpxpRules(settings);
  if (!rules.on || !rules.channel || DAYS[new Date(time).getUTCDay()] !== rules.claimDay) return false;
  if (!(await store.reminderDue(guildId, serverDay(new Date(time))))) return false;
  try { await send(rules.channel, reminderPayload(rules)); }
  catch (e) { await store.pool.query('DELETE FROM ledger_rpxp_reminders WHERE guild_id=$1 AND day=$2', [guildId, serverDay(new Date(time))]).catch(() => {}); throw e; }
  return true;
}
