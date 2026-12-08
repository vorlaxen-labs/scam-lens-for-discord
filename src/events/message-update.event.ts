import { Events } from 'discord.js';
import type { BotEvent } from '../shared/types/index.js';
import { processScannedMessage } from './message-scan.helper.js';

const MessageUpdateEvent: BotEvent<typeof Events.MessageUpdate> = {
  name: Events.MessageUpdate,
  async execute(oldMessage, newMessage) {
    if (
      !oldMessage.partial &&
      !newMessage.partial &&
      oldMessage.content === newMessage.content &&
      oldMessage.embeds.length === newMessage.embeds.length &&
      oldMessage.attachments.size === newMessage.attachments.size
    ) {
      return;
    }

    await processScannedMessage(newMessage, { source: 'update' });
  },
};

export default MessageUpdateEvent;
