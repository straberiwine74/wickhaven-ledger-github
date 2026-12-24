// /quest: the quest board and journal (quest-enabled servers) and quest ratings (servers with a
// quest feedback forum). Only the parts a server uses are registered.
import { UserError } from './admin.js';
import { journalOptions, handleJournal } from './journal.js';
import { questCatalogue } from './quest-catalogue.js';
import { STAR_CHOICES } from './quest-feedback.js';

export function questCommandFor({ quests = false, feedback = false } = {}) {
  const options = [
    ...(quests ? [{ type: 1, name: 'board', description: 'Browse quests, departure commands, and availability', options: [{ type: 4, name: 'page', description: 'Page of quests to display', required: false, min_value: 1 }] },
      { type: 1, name: 'journal', description: 'Read your character’s expedition journal', options: journalOptions }] : []),
    ...(feedback ? [{ type: 1, name: 'rate', description: 'Rate a quest you played (use inside its quest-feedback post)', options: [{ type: 4, name: 'stars', description: 'How many stars, 1 to 5', required: true, choices: STAR_CHOICES }] }] : [])
  ];
  return options.length ? { name: 'quest', description: quests ? 'Quests, your journal and ratings' : 'Rate a quest you played', dm_permission: false, options } : null;
}
// board and journal; rate opens a form, so bot.js sends it straight to QuestFeedback.start.
export async function handleQuest(interaction, ledger, guildId, { quests, settings }) {
  if (!quests) throw new UserError('Solo quests aren\u2019t available in this server.');
  const sub = interaction.options.getSubcommand();
  if (sub === 'board') return questCatalogue(interaction, undefined, { QUEST_CHANNEL_ID: settings.quest_channel, QUEST_TEST_CHANNEL_ID: settings.quest_test_channel });
  if (sub === 'journal') return handleJournal(interaction, ledger, guildId);
  throw new UserError('Unknown quest command.');
}
