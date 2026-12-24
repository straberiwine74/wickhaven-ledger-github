// /mentor: an approved mentor records that another player's character finished training in a
// proficiency. The saved record is the proof of approval; the mentor passes the player the text
// from playerText(), which uses commands Avrae already has.
import { UserError } from './admin.js';
import { card, clean, message } from './ui.js';
import { findProficiency, matchProficiencies } from './proficiencies.js';

export const mentorSchema = [
  `CREATE TABLE IF NOT EXISTS ledger_mentor_proficiencies (
    guild_id text NOT NULL,player_id text NOT NULL,name_key text NOT NULL,name text NOT NULL,
    proficiency text NOT NULL,mentor_id text NOT NULL,created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (guild_id,player_id,name_key,proficiency))`
];

// ---- What the player gets, by proficiency type ----
const toolCommand = name => `!tool pro "${name}"`;
const AVRAE_COMMAND = {
  tool: toolCommand, instrument: toolCommand, gaming: toolCommand,
  language: name => `!manage lang learn ${name}`
  // skill, weapon: no Avrae command; the D&D Beyond sheet is the only step.
};
export function playerText(character, { name, type }) {
  const command = AVRAE_COMMAND[type]?.(name), who = clean(character);
  const intro = `${who} is now proficient: ${name}.`;
  if (!command) return `${intro}\nAdd it to ${who}'s D&D Beyond sheet, then run \`!update\`.`;
  return `${intro}\n1. With ${who} as your active character in Avrae, run:\n${command}\n2. Also add it to ${who}'s D&D Beyond sheet, then run \`!update\`.`;
}

export class MentorStore {
  constructor(pool) { this.pool = pool; }
  async init() { for (const sql of mentorSchema) await this.pool.query(sql); }
  async approvedCharacters(guildId, playerId) {
    return (await this.pool.query("SELECT name,name_key FROM ledger_test_characters WHERE guild_id=$1 AND player_id=$2 AND status='approved' ORDER BY name", [guildId, playerId])).rows;
  }
  // One record per character and proficiency; the primary key decides if two mentors submit at once.
  async record({ guildId, mentorId, playerId, character, proficiency }) {
    const key = [guildId, playerId, character.name_key, proficiency];
    const saved = (await this.pool.query(`INSERT INTO ledger_mentor_proficiencies (guild_id,player_id,name_key,proficiency,name,mentor_id)
      VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING RETURNING *`, [...key, character.name, mentorId])).rows[0];
    if (saved) return { duplicate: false, record: saved };
    return { duplicate: true, record: (await this.pool.query('SELECT * FROM ledger_mentor_proficiencies WHERE guild_id=$1 AND player_id=$2 AND name_key=$3 AND proficiency=$4', key)).rows[0] };
  }
}

export const mentorOn = settings => Boolean(settings?.mentor_role);
// Only the Mentor role counts: administrators and staff need it too.
const isMentor = (interaction, settings) => mentorOn(settings) && Boolean(interaction.member?.roles?.cache?.has(settings.mentor_role));

// No default_member_permissions: mentors aren't administrators, so the command stays visible.
export const mentorCommand = {
  name: 'mentor', description: 'Mentors: record a proficiency a character has finished training in', dm_permission: false,
  options: [
    { type: 6, name: 'player', description: 'The player whose character you trained', required: true },
    { type: 3, name: 'character', description: 'Their approved character (choose the player first)', required: true, autocomplete: true, max_length: 80 },
    { type: 3, name: 'proficiency', description: 'What they\u2019re now proficient in (type to search)', required: true, autocomplete: true, max_length: 80 }
  ]
};

export async function mentorAutocomplete(interaction, store, settings) {
  if (!isMentor(interaction, settings)) return [];
  const { name, value } = interaction.options.getFocused(true);
  let list = [];
  if (name === 'proficiency') list = matchProficiencies(value);
  else if (name === 'character') {
    const playerId = interaction.options.get('player')?.value, typed = String(value ?? '').trim().toLowerCase();
    if (playerId) list = (await store.approvedCharacters(interaction.guildId, playerId)).filter(c => c.name_key.includes(typed)).map(c => c.name);
  }
  return list.slice(0, 25).map(n => ({ name: n, value: n }));
}

export async function handleMentor(interaction, ledger, guildId, { settings = {} } = {}) {
  if (!mentorOn(settings)) throw new UserError('Mentoring is off. An administrator can set the Mentor role in `/ledger-admin` → **Characters**.');
  if (!isMentor(interaction, settings)) throw new UserError(`Only members with the <@&${settings.mentor_role}> role can use this command.`);
  const player = interaction.options.getUser('player', true), mentorId = interaction.user.id;
  if (player.id === mentorId) throw new UserError('You can\u2019t mentor your own character. Ask another mentor.');
  if (player.bot) throw new UserError('Choose a player, not a bot.');
  const proficiency = findProficiency(interaction.options.getString('proficiency', true));
  if (!proficiency) throw new UserError('That proficiency isn\u2019t on the list. Start typing and choose one of the suggestions.');
  const key = interaction.options.getString('character', true).trim().toLowerCase();
  const character = (await ledger.mentors.approvedCharacters(guildId, player.id)).find(c => c.name_key === key);
  if (!character) throw new UserError(`<@${player.id}> has no approved character with that name. Choose one of the suggestions.`);

  const { duplicate, record } = await ledger.mentors.record({ guildId, mentorId, playerId: player.id, character, proficiency: proficiency.name });
  const who = clean(character.name);
  const forPlayer = { name: `Send this to the player`, value: `\`\`\`\n${playerText(character.name, proficiency)}\n\`\`\`` };
  if (duplicate) return message(card({ title: '🎓 Already recorded', tone: 'neutral', fields: [forPlayer],
    description: `<@${record.mentor_id}> recorded **${proficiency.name}** for **${who}** (<@${player.id}>) on <t:${Math.floor(new Date(record.created_at).getTime() / 1000)}:D>. Nothing was saved again.` }));

  // The record is already saved, so a staff log problem is reported, not treated as a failure.
  const logged = await Promise.resolve().then(() => ledger.staffNotice(message(card({ title: '🎓 Proficiency earned', tone: 'success', fields: [
    { name: 'Mentor', value: `<@${mentorId}>`, inline: true }, { name: 'Player', value: `<@${player.id}>`, inline: true },
    { name: 'Character', value: who, inline: true }, { name: 'Proficiency', value: proficiency.name, inline: true }] })))).then(() => true, e => {
    console.error(`Mentor record saved, but the staff log card could not be posted: ${e?.code ?? ''} ${e?.message ?? 'unknown'}`); return false; });
  return message(card({ title: '🎓 Proficiency recorded', tone: 'success', fields: [forPlayer],
    description: `**${who}** (<@${player.id}>) is now proficient: **${proficiency.name}**.${logged ? '' : '\n⚠️ It\u2019s saved, but the staff log card couldn\u2019t be posted. Please let staff know.'}` }));
}
