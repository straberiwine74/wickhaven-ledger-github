// RP XP: in-character posts bank base XP per character; players claim it with
// /ledger (Claim XP) and apply it in Avrae with the !ledgerxp alias, which adds the
// level multiplier and gold. The Ledger then reads Avrae's signed reply to close
// the claim. Rates are per server (/ledger-admin, AP & RP XP page); unset = Alluria's defaults.
import { randomInt } from 'node:crypto';
import { serverDay } from './activity.js';
import { UserError } from './admin.js';
import { settingValue } from './guild-settings.js';
import { parseVerificationResponse } from './quest.js';
import { card, message, clean, fitLines } from './ui.js';

export const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const round2 = n => Math.round(n * 100) / 100;
const num = v => Number(v ?? 0);
export const characterKey = name => clean(name).replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 80);
const fmt = n => { const r = round2(num(n)); return Number.isInteger(r) ? r.toLocaleString('en-US') : r.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 2 }); };
const dayName = d => d.charAt(0).toUpperCase() + d.slice(1);

// The server's RP XP rules, with defaults filled in.
export function rpxpRules(settings = {}) {
  const v = k => settingValue(settings, k);
  const rules = { perWord: num(v('rpxp_per_word')), perPost: num(v('rpxp_per_post')), dailyCap: num(v('rpxp_daily_cap')), capPer: v('rpxp_cap_per'), minClaim: num(v('rpxp_min_claim')), maxClaim: num(v('rpxp_max_claim')),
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

  // Banks base XP for one counted post. postId deduplicates. The daily cap is per player, or per
  // character (rpxp_cap_per). Character names come from Tuppers, so per character the player's whole
  // day is also held to the cap x approvedCharacters: extra or renamed Tuppers don't add room.
  async bank({ guildId, playerId, characterName, postId, words, time = Date.now(), settings = {}, approvedCharacters = 1 }) {
    const rules = rpxpRules(settings), xp = postXP(words, rules), key = characterKey(characterName);
    if (!xp || !key) return { credited: 0, xp: 0, off: !rules.on };
    const day = serverDay(new Date(time));
    return tx(this.pool, async db => {
      await db.query('INSERT INTO ledger_rpxp_days (guild_id,player_id,day) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING', [guildId, playerId, day]);
      // This row lock makes a player's posts take turns, so two at once can't pass either cap.
      const playerToday = num((await db.query('SELECT xp FROM ledger_rpxp_days WHERE guild_id=$1 AND player_id=$2 AND day=$3 FOR UPDATE', [guildId, playerId, day])).rows[0].xp);
      if ((await db.query('SELECT 1 FROM ledger_rpxp_events WHERE guild_id=$1 AND post_id=$2', [guildId, postId])).rows.length) return { duplicate: true, credited: 0, xp };
      let today = playerToday, room = rules.dailyCap - playerToday;
      if (rules.capPer === 'character') {
        today = num((await db.query('SELECT COALESCE(sum(xp),0) AS xp FROM ledger_rpxp_events WHERE guild_id=$1 AND player_id=$2 AND day=$3 AND character_key=$4', [guildId, playerId, day, key])).rows[0].xp);
        room = Math.min(rules.dailyCap - today, rules.dailyCap * Math.max(1, Math.floor(num(approvedCharacters)) || 1) - playerToday);
      }
      const credited = rules.dailyCap > 0 ? round2(Math.max(0, Math.min(xp, room))) : xp;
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
  // Names this player's posts have actually banked XP under. (A bank made only by a staff
  // adjustment doesn't count, so a typo saved once isn't accepted the next time.)
  async postedNames(guildId, playerId) {
    return (await this.pool.query('SELECT character_name FROM ledger_rpxp_bank b WHERE guild_id=$1 AND player_id=$2 AND EXISTS (SELECT 1 FROM ledger_rpxp_events e WHERE e.guild_id=b.guild_id AND e.player_id=b.player_id AND e.character_key=b.character_key) ORDER BY character_name', [guildId, playerId])).rows.map(r => r.character_name);
  }
  async openClaims(guildId, playerId) {
    return (await this.pool.query("SELECT code,character_key,character_name,amount,created_at FROM ledger_rpxp_claims WHERE guild_id=$1 AND player_id=$2 AND status='open' ORDER BY created_at", [guildId, playerId])).rows;
  }
  async today(guildId, playerId, time = Date.now()) {
    return num((await this.pool.query('SELECT xp FROM ledger_rpxp_days WHERE guild_id=$1 AND player_id=$2 AND day=$3', [guildId, playerId, serverDay(new Date(time))])).rows[0]?.xp);
  }

  // XP each character banked today: [{ name, xp }], only those with some.
  async todayByCharacter(guildId, playerId, time = Date.now()) {
    return (await this.pool.query(`SELECT COALESCE(b.character_name, e.character_key) AS name, sum(e.xp) AS xp FROM ledger_rpxp_events e
      LEFT JOIN ledger_rpxp_bank b ON b.guild_id=e.guild_id AND b.player_id=e.player_id AND b.character_key=e.character_key
      WHERE e.guild_id=$1 AND e.player_id=$2 AND e.day=$3 GROUP BY 1 HAVING sum(e.xp) > 0 ORDER BY 1`, [guildId, playerId, serverDay(new Date(time))])).rows
      .map(r => ({ name: r.name, xp: num(r.xp) }));
  }

  // Moves whole base XP from a character's bank into a new open claim.
  // One open claim per character: asking again returns the same claim.
  async claim({ guildId, playerId, character = null, settings = {}, time = Date.now() }) {
    const rules = rpxpRules(settings);
    if (!rules.on) throw new UserError('RP XP is turned off in this server.');
    if (!claimOpen(rules, time)) throw new UserError(`RP XP claims open on **${dayName(rules.claimDay)}s** (UTC). Check your bank any time in \`/ledger\` → **Claim XP**.`);
    return tx(this.pool, async db => {
      const banks = (await db.query('SELECT character_key,character_name,banked FROM ledger_rpxp_bank WHERE guild_id=$1 AND player_id=$2 ORDER BY character_name FOR UPDATE', [guildId, playerId])).rows;
      let bank;
      if (character) {
        const key = characterKey(character);
        bank = banks.find(b => b.character_key === key);
        if (!bank) throw new UserError(`No RP XP is banked for **${clean(character)}**. Open \`/ledger\` → **Claim XP** to see your characters.`);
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

  // Closes a claim from Avrae's !ledgerxp reply. playerId is the signed player
  // (null when Avrae's check was unavailable). Returns { ok } or { problem }.
  async applied({ guildId, code, playerId, finalXp, gold, mult, messageId, verified }) {
    return tx(this.pool, async db => {
      const c = (await db.query('SELECT * FROM ledger_rpxp_claims WHERE guild_id=$1 AND code=$2 FOR UPDATE', [guildId, code])).rows[0];
      if (!c) return { problem: 'unknown' };
      const claim = { code: c.code, playerId: c.player_id, name: c.character_name, amount: c.amount, status: c.status };
      if (playerId && c.player_id !== playerId) return { problem: 'wrong-player', claim };
      if (c.status === 'applied') return { problem: c.avrae_message === messageId ? 'duplicate' : 'reused', claim };
      if (c.status === 'cancelled') return { problem: 'cancelled', claim };
      if (!(mult > 0) || Math.floor(c.amount * mult) !== finalXp) return { problem: 'amount', claim };
      await db.query(`UPDATE ledger_rpxp_claims SET status='applied', settled_at=now(), avrae_message=$3, final_xp=$4, gold=$5, verified=$6 WHERE guild_id=$1 AND code=$2`,
        [guildId, code, messageId, finalXp, gold, verified]);
      const left = (await db.query('SELECT banked FROM ledger_rpxp_bank WHERE guild_id=$1 AND player_id=$2 AND character_key=$3', [guildId, c.player_id, c.character_key])).rows[0];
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
export const xpAdjustOption = { type: 1, name: 'adjust', description: 'Add or remove a character\u2019s banked RP XP with a recorded reason', options: [
  { type: 6, name: 'player', description: 'Player', required: true },
  { type: 3, name: 'character', description: 'Character name the XP is banked under', required: true, max_length: 80 },
  { type: 10, name: 'change', description: 'Base XP to add (or remove, with a minus sign)', required: true, min_value: -100000, max_value: 100000 },
  { type: 3, name: 'reason', description: 'Reason for the correction', required: true, max_length: 300 },
  { type: 5, name: 'new_name', description: 'True: use this name even if the Ledger doesn\u2019t know it for this player', required: false }] };

// How many single-letter edits turn a into b.
function editDistance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
// Catches typos before anything is saved: the name has to be one the player posts as, a Tupper they
// registered, or one of their characters. Taking XP out only needs a bank with that name.
async function checkName(ledger, guildId, playerId, character, change) {
  const key = characterKey(character);
  if (!key) return; // adjust() explains a blank name.
  if (change < 0 && (await ledger.rpxp.banks(guildId, playerId)).some(b => b.key === key)) return;
  const [posted, tuppers, characters] = await Promise.all([ledger.rpxp.postedNames(guildId, playerId), ledger.registrations(guildId, playerId), ledger.characters.list(guildId, playerId)]);
  const names = new Map();
  for (const n of [...posted, ...tuppers.map(t => t.name), ...characters.map(c => c.name)]) if (!names.has(characterKey(n))) names.set(characterKey(n), clean(n));
  if (names.has(key)) return;
  const best = [...names].map(([k, name]) => ({ name, d: editDistance(key, k), size: Math.max(k.length, key.length) })).sort((a, b) => a.d - b.d)[0];
  const hint = best && best.d <= Math.max(2, Math.floor(best.size / 3)) ? ` Did you mean **${best.name}**?` : '';
  const list = [...names.values()].slice(0, 25).map(n => `**${n}**`).join(', ');
  throw new UserError(`⚠️ **${clean(character)}** doesn\u2019t match any name for <@${playerId}>.${hint} Nothing was changed.\n${list ? `Names the Ledger knows for them: ${list}${names.size > 25 ? ' and more' : ''}.` : 'The Ledger doesn\u2019t know any names for them yet.'}\nIf the name is right, run it again with \`new_name\` set to True.`);
}

const claimCard = r => card({
  title: r.existing ? '🎟️ You already have a claim open' : '🎟️ RP XP claimed',
  description: `**${fmt(r.amount)}** base XP from **${clean(r.name)}**${r.existing ? ' is waiting to be applied' : ''}.\n\nRun this in Avrae with **${clean(r.name)}** as your active character:\n\`!ledgerxp ${r.amount} ${r.code}\``,
  tone: 'success',
  fields: [{ name: 'Left in the bank', value: `${fmt(r.remaining)} XP`, inline: true }, { name: 'Claim code', value: `\`${r.code}\``, inline: true },
    { name: 'Good to know', value: `Avrae adds your level multiplier and the gold. Wrong character? Cancel the claim in \`/ledger\` → **Claim XP** to put it back.` }]
});

// handleStaff (staff-command.js) has already checked the staff role and that target isn't a bot.
export async function adjustXP(interaction, ledger, guildId, target) {
  const by = interaction.user.id, reason = interaction.options.getString('reason', true);
  const character = interaction.options.getString('character', true), change = interaction.options.getNumber('change', true);
  if (!interaction.options.getBoolean('new_name')) await checkName(ledger, guildId, target.id, character, change);
  const r = await ledger.rpxp.adjust({ guildId, playerId: target.id, character, delta: round2(change), moderatorId: by, requestId: interaction.id, reason });
  const bank = { name: 'Bank', value: `${fmt(r.before)} → **${fmt(r.after)}** XP`, inline: true };
  if (!r.duplicate && ledger.staffNotice) await ledger.staffNotice(message(card({ title: '⚖️ RP XP adjusted', description: `<@${target.id}> • **${clean(character)}** • by <@${by}>`, tone: 'neutral', fields: [bank, { name: 'Reason', value: clean(reason) }] }))).catch(() => {});
  return message(card({ title: `⚖️ RP XP adjustment ${r.duplicate ? 'already recorded' : 'saved'}`, description: `<@${target.id}> • **${clean(character)}**\nThe reason and your moderator ID are recorded.`, tone: r.duplicate ? 'neutral' : 'success', fields: [bank] }));
}

// ---- What players do with their own RP XP (the /ledger panel) ----
export async function claimXP(store, { guildId, playerId, character, settings }) {
  return claimCard(await store.claim({ guildId, playerId, character, settings }));
}
// code: one claim, or blank for every open claim.
export async function cancelXP(store, { guildId, playerId, code = null }) {
  const rows = await store.cancel({ guildId, playerId, code });
  return card(rows.length
    ? { title: '↩️ Claim cancelled', description: rows.map(r => `\`${r.code}\` • **${fmt(r.amount)}** XP back in **${clean(r.name)}**\u2019s bank`).join('\n') + '\nIf you already ran `!ledgerxp` for it, tell staff so the XP isn\u2019t counted twice.', tone: 'neutral' }
    : { title: 'Nothing to cancel', description: code ? `You have no open claim with code \`${clean(code).toUpperCase()}\`.` : 'You have no open claims.', tone: 'neutral' });
}
export async function xpOverview(store, { guildId, playerId, settings }) {
  const rules = rpxpRules(settings), perCharacter = rules.capPer === 'character';
  const [banks, open, today] = await Promise.all([store.banks(guildId, playerId), store.openClaims(guildId, playerId), perCharacter ? store.todayByCharacter(guildId, playerId) : store.today(guildId, playerId)]);
  const ofCap = n => `${fmt(n)}${rules.dailyCap > 0 ? ` / ${fmt(rules.dailyCap)}` : ''}`;
  const canClaim = rules.on && claimOpen(rules);
  const when = rules.anytime ? 'Claims are open any day.' : `Claims open on **${dayName(rules.claimDay)}s** (UTC)${canClaim ? ', which is today' : ''}.`;
  const embed = card({ title: '🎟️ Your RP XP', description: rules.on ? `Banked base XP from your in-character posts. ${when}` : 'RP XP is turned off in this server.', tone: 'info', fields: [
    { name: 'Banked', value: banks.length ? fitLines(banks.map(b => `**${clean(b.name)}**: ${fmt(b.banked)} XP${b.banked >= rules.minClaim ? ' ✅' : ''}`)) : 'Nothing yet. Write in character with your Tupper and it builds up here.' },
    ...(open.length ? [{ name: '🎟️ Waiting to be applied in Avrae', value: fitLines(open.map(c => `**${clean(c.character_name)}**: \`!ledgerxp ${c.amount} ${c.code}\``)) }] : []),
    { name: 'Today', value: !perCharacter ? `${ofCap(today)} XP` : today.length ? fitLines(today.map(t => `**${clean(t.name)}**: ${ofCap(t.xp)}`)) : `${ofCap(0)} XP per character`, inline: true },
    { name: 'Rates', value: `${fmt(rules.perWord)} per word + ${fmt(rules.perPost)} per post`, inline: true },
    { name: 'Minimum claim', value: `${fmt(rules.minClaim)} XP`, inline: true },
    { name: 'How it works', value: '✅ = ready to claim. Choose a character below, then run the `!ledgerxp` command it gives you. Avrae adds your level multiplier and the gold.' }] });
  return { embed, banks, open, canClaim };
}

// ---- Avrae !ledgerxp replies ----
// The alias ends its embed with one short footer line:
//   LRX1 <claim code> <XP added> <gold> <multiplier> <Avrae signature>
// The signature carries the player, channel, command message and time, so nothing else is needed.
export const ALIAS_FOOTER = /^LRX1 ([A-Z2-9]{5}) (\d{1,9}) (\d{1,9}) (\d{1,4}(?:\.\d{1,4})?) (\S{20,300})$/;
// Reads the footer of a !ledgerxp embed. Returns null if the message isn't one.
export function parseAliasReply(msg) {
  const text = msg.embeds?.map(e => e.footer?.text ?? '').find(t => t.startsWith('LRX1 '));
  if (text === undefined) return null;
  const m = ALIAS_FOOTER.exec(text.trim());
  if (!m) return { bad: 'invalid' };
  return { code: m[1], xp: Number(m[2]), gp: Number(m[3]), mult: Number(m[4]), signature: m[5] };
}
export const ALIAS_MARKER = 8;
// Checks Avrae's signature: a server alias (or workshop alias), our marker, the channel the
// result is in, made in the last 5 minutes. Returns the signing player. Throws with a reason.
export async function verifyAliasReply(d, msg, verify = async signature => {
  const response = await fetch('https://api.avrae.io/bot/signature/verify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signature }), signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Object.assign(new Error('Avrae signature verification unavailable.'), { unavailable: true });
  return parseVerificationResponse(await response.text());
}) {
  const proof = await verify(d.signature);
  const fail = reason => { throw new Error(reason); };
  if (!['SERVER_ALIAS', 'WORKSHOP_ALIAS'].includes(proof.scope)) fail('not run from the server\u2019s !ledgerxp alias');
  if (proof.user_data !== ALIAS_MARKER) fail('wrong alias marker');
  if (String(proof.channel_id) !== msg.channelId) fail('signed channel doesn\u2019t match');
  if (!/^\d{17,20}$/.test(String(proof.author_id ?? ''))) fail('no signed player');
  const age = Date.now() / 1000 - proof.timestamp;
  if (!Number.isFinite(age) || age < -5 || age > 300) fail('signature expired');
  return String(proof.author_id);
}

const PROBLEM = {
  unknown: 'No claim with that code exists in this server.',
  'wrong-player': 'That claim belongs to a different player.',
  reused: 'That claim was already applied once.',
  cancelled: 'That claim was cancelled, and its XP went back to the bank.',
  amount: 'The XP added doesn\u2019t match the claim.',
  unverified: 'Avrae couldn\u2019t confirm this came from the server\u2019s !ledgerxp alias'
};
// Handles one Avrae message. report(payload) posts to the staff log.
export async function handleAliasReply(msg, store, report, verify) {
  const d = parseAliasReply(msg);
  if (!d) return null;
  const link = `https://discord.com/channels/${msg.guildId}/${msg.channelId}/${msg.id}`;
  const flag = (why, player, extra = []) => report(message(card({ title: '⚠️ RP XP needs a look', description: `${player ? `<@${player}> • ` : ''}[Avrae result](${link})\n${why}\nAvrae may already have added this XP and gold. Check the character and correct it if needed.`, tone: 'warning', fields: extra }))).catch(() => {});
  if (d.bad) { await flag('The !ledgerxp result couldn\u2019t be read.'); return { problem: d.bad }; }
  const claimField = { name: 'Claim', value: `\`${d.code}\` • ${fmt(d.xp)} XP, ${fmt(d.gp)} gp`, inline: true };
  let player = null, verified = true;
  try { player = await verifyAliasReply(d, msg, verify); }
  catch (e) {
    if (!e.unavailable) { await flag(`${PROBLEM.unverified}: ${e.message}.`, null, [claimField]); return { problem: 'unverified' }; }
    verified = false; // Avrae's check is down: accept for the claim's own player, but mark it.
  }
  const r = await store.applied({ guildId: msg.guildId, code: d.code, playerId: player, finalXp: d.xp, gold: d.gp, mult: d.mult, messageId: msg.id, verified });
  if (r.problem === 'duplicate') return r;
  const facts = [{ name: 'XP added', value: `${r.claim ? fmt(r.claim.amount) : '?'} × ${d.mult} = **${fmt(d.xp)}**`, inline: true }, { name: 'Gold', value: `${fmt(d.gp)} gp`, inline: true }];
  if (r.problem) { await flag(PROBLEM[r.problem], player, [{ name: 'Claim', value: `\`${d.code}\`${r.claim ? ` (${fmt(r.claim.amount)} base XP for ${clean(r.claim.name)}, <@${r.claim.playerId}>)` : ''}` }, ...facts]); return r; }
  await report(message(card({ title: '🎟️ RP XP applied', description: `<@${r.claim.playerId}> • [Avrae result](${link})${verified ? '' : '\n⚠️ Avrae\u2019s signature check was unavailable, so this wasn\u2019t verified.'}`, tone: 'success', fields: [{ name: 'Claim', value: `\`${d.code}\` • ${clean(r.claim.name)}`, inline: true }, ...facts] }))).catch(() => {});
  await msg.reply(message(card({ title: '✅ Claim confirmed', description: `**${clean(r.claim.name)}** has **${fmt(r.remaining)}** XP left in the bank.`, tone: 'success' }))).catch(() => {});
  return r;
}

// ---- Weekly reminder ----
export function reminderPayload(rules) {
  const card_ = card({ title: '📒 Claim your RP XP', description: rules.anytime
    ? 'A friendly reminder to claim the RP XP your characters have banked.'
    : `RP XP claims are **open today** (until midnight UTC).`, tone: 'info', fields: [
    { name: 'How', value: '1. Open `/ledger` and click **Claim XP** to see what each character has banked\n2. Choose a character to claim for\n3. Run the `!ledgerxp` command it gives you, with that character active in Avrae' },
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
