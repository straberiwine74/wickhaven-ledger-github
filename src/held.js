// The staff log card for a Tupper post the Ledger couldn't credit: what went wrong and what to do.
// A likely player is a lead for staff. Nothing here credits anyone.
import { card, message } from './ui.js';
const clean = text => String(text ?? '').replace(/[\\*_~<>@`|]/g, '').trim() || 'Unknown';
const time = s => s < 10 ? `${s.toFixed(1)} seconds` : s < 120 ? `${Math.round(s)} seconds` : `${Math.round(s / 60)} minutes`;
const brackets = rows => rows?.length
  ? rows.slice(0, 15).map(b => `\`${`${b.prefix}text${b.suffix}`.replace(/`/g, '\u02cb')}\``).join(', ') + (rows.length > 15 ? ` and ${rows.length - 15} more` : '')
  : 'None';
const REASONS = {
  'bracket-unregistered': r => ['Brackets not registered', 'The Ledger found the typed message, but it doesn\u2019t start and end with any brackets this player registered.',
    'Have the player open `/ledger` \u2192 **Tuppers** \u2192 **Register brackets** and enter them exactly as in Tupperbox. Capitals and spaces count.'],
  partial: r => ['Only part of the message was posted', `The typed message was ${r.original.length} characters, but this post is ${r.postLength}. Tupperbox most likely split it, but the Ledger couldn\u2019t match every word to a post, so it credited none of them.`,
    'Credit each piece by hand. If the message used several Tuppers, check that all of their brackets are registered below.'],
  'text-changed': () => ['Posted text doesn\u2019t match', 'The Ledger found a very similar typed message, but the Tupper post isn\u2019t word-for-word the same.',
    'Compare the registered brackets below with this Tupper\u2019s brackets and settings in Tupperbox.'],
  'too-slow': r => ['Tupper post came too late', `The text matched, but the Tupper post came ${time(r.original.seconds)} after the typed message. The limit is 15 seconds.`, 'Usually Tupperbox or Discord lag. Credit it by hand.'],
  'lookup-failed': () => ['Brackets couldn\u2019t be loaded', 'The Ledger found the typed message, but the database didn\u2019t return this player\u2019s registered brackets.', 'Credit it by hand. If this repeats, check the bot\u2019s logs for \u201cBracket lookup failed\u201d.'],
  'no-similar': r => ['No similar message found', `The Ledger saw ${r.seen} typed message${r.seen === 1 ? '' : 's'} in this channel in the last 2 minutes, but none close to this post.`, 'Ask the player how they posted it and whether they changed the text.'],
  'nothing-seen': (r, up) => ['The Ledger saw no typed message', up < 120 ? `The Ledger had only been online for ${time(Math.max(0, up))}, so the message was probably typed while it was restarting.` : 'The Ledger saw nobody type in this channel in the 2 minutes before this post.',
    up < 120 ? 'Credit it by hand.' : 'Ask the player how they posted it. If this repeats, check the bot\u2019s logs for connection errors.'],
  ambiguous: () => ['Two possible writers', 'More than one typed message matched this post.', 'Check who wrote it, then credit it by hand.'],
  'deletion-missing': () => ['Original wasn\u2019t deleted', 'The text matched, but the Ledger never saw the typed message get deleted.', 'If the typed message is still there, check that Tupperbox has Manage Messages in this channel.'],
  'already-matched': () => ['Already credited', 'The typed message was already counted for another Tupper post.', 'Usually nothing to do.']
};
export function heldNotice(result, { words, speaker, url, xp = 0, upSeconds = Infinity }) {
  const code = result.why ?? result.status;
  const [title, what, next] = REASONS[code]?.(result, upSeconds) ?? ['Not matched', 'The Ledger couldn\u2019t match this post to a player.', 'Check who wrote it, then credit it by hand.'];
  const o = result.original, suspects = result.suspects ?? [];
  const credit = words > 0 && code !== 'already-matched';
  return message(card({ title: `\ud83d\udd0e Held for review: ${title}`, tone: 'warning', footer: code,
    description: `**${clean(speaker)}** \u2022 **${words}** words \u2022 [message](${url})\n${what}`,
    fields: [
      { name: suspects.length > 1 ? 'Possible players' : 'Likely player (not confirmed)', value: suspects.slice(0, 10).map(id => `<@${id}>`).join(', '), inline: true },
      o && { name: 'Typed message', value: `${time(o.seconds)} earlier, ${o.deleted ? 'deleted' : 'not deleted'}`, inline: true },
      o?.registered && ['bracket-unregistered', 'text-changed', 'partial'].includes(code) && { name: 'Brackets registered with the Ledger', value: brackets(o.registered) },
      { name: 'What to do', value: next },
      credit && { name: 'To credit it', value: `Nothing was credited, and the Ledger won\u2019t retry.\nOpen \`/ledger-staff\` and look up the player:\n• **Credit words**: **${words}**${xp > 0 ? `\n• **Adjust RP XP**: **${xp}**` : ''}` }
    ] }));
}
