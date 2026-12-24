import { UserError } from './admin.js';
import { staffCommandFor, handleStaff } from './staff-command.js';
import { ledgerCommand } from './player-panel.js';
import { questCommandFor } from './quest-command.js';
import { serverSettings } from './guild-settings.js';
import { optinCommand, handleOptin } from './reaction-roles.js';
import { sceneCommand, handleScene } from './scenes.js';
import { ticketAdminCommand, handleTicketAdmin, ticketCommand, ticketsOn } from './tickets.js';
import { eventCommand, eventsOn } from './events.js';
import { weatherCommand, weatherOn } from './weather.js';
import { setupCommand } from './setup-command.js';

export const commands = [optinCommand, sceneCommand, ticketAdminCommand];

// The commands one server gets. Off servers only get setup; live servers get what their settings
// turn on, and quest commands only where quests are allowed.
export function commandsFor({ mode, settings, quests = false }) {
  const setup = setupCommand({ quests });
  if (mode !== 'live') return [setup];
  return [setup, ledgerCommand, staffCommandFor(settings), ...commands, questCommandFor({ quests, feedback: Boolean(settings.quest_feedback_forum) }),
    ticketsOn(settings) && ticketCommand, eventsOn(settings) && eventCommand, weatherOn(settings) && weatherCommand].filter(Boolean);
}

// weather: what /ledger-staff weather needs from the bot (see handleStaff).
export async function handleCommand(interaction, ledger, guildId, { weather } = {}) {
  if (interaction.commandName === 'ledger-staff') return handleStaff(interaction, ledger, guildId, { weather });
  if (interaction.commandName === 'ledger-optin') return handleOptin(interaction, ledger.optin, guildId);
  if (interaction.commandName === 'scene') return handleScene(interaction, ledger, guildId, { settings: await serverSettings(ledger, guildId) });
  if (interaction.commandName === 'ledger-tickets') return handleTicketAdmin(interaction, ledger.tickets, guildId);
  throw new UserError('Unknown command.');
}
