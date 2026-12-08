import { Events } from 'discord.js';
import type { BotEvent } from '../shared/types/index.js';
import { processScannedMessage } from './message-scan.helper.js';

const MessageCreateEvent: BotEvent<typeof Events.MessageCreate> = {
  name: Events.MessageCreate,
  async execute(rawMessage) {
    await processScannedMessage(rawMessage, { source: 'create' });
  },
};

export default MessageCreateEvent;
