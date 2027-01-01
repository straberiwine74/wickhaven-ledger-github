import { UserError } from './admin.js';
import { staffCommand } from './staff-panel.js';
import { ledgerCommand } from './player-panel.js';
import { questCommandFor } from './quest-command.js';
import { serverSettings } from './guild-settings.js';
import { sceneCommand, handleScene } from './scenes.js';
import { ticketCommand, ticketsOn } from './tickets.js';
import { eventsOn } from './events.js';
import { eventCommand } from './event-panel.js';
import { weatherCommand, weatherOn } from './weather.js';
import { mentorCommand, mentorOn, handleMentor } from './mentor.js';
import { adminCommand } from './admin-panel.js';

// The commands one server gets. Off servers only get /ledger-admin; live servers get what their settings
// turn on, and quest commands only where quests are allowed.
export function commandsFor({ mode, settings, quests = false }) {
  if (mode !== 'live') return [adminCommand];
  return [adminCommand, ledgerCommand, staffCommand, sceneCommand, questCommandFor({ quests, feedback: Boolean(settings.quest_feedback_forum) }),
    ticketsOn(settings) && ticketCommand, eventsOn(settings) && eventCommand, weatherOn(settings) && weatherCommand, mentorOn(settings) && mentorCommand].filter(Boolean);
}

// Commands that aren't button panels. bot.js sends the /ledger ones to their panels.
export async function handleCommand(interaction, ledger, guildId) {
  if (interaction.commandName === 'scene') return handleScene(interaction, ledger, guildId, { settings: await serverSettings(ledger, guildId) });
  if (interaction.commandName === 'mentor') return handleMentor(interaction, ledger, guildId, { settings: await serverSettings(ledger, guildId) });
  throw new UserError('Unknown command.');
}
