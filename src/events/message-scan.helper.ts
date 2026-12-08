import type { Message, PartialMessage } from 'discord.js';
import { client } from '../infra/bot/client.js';
import { logger } from '../infra/logger/index.js';
import type { BehaviorMatch, ImageMatch } from '../shared/types/index.js';
import { collectMessageImageUrls } from '../shared/utils/message-image.util.js';

export interface ScanMessageOptions {
  source: 'create' | 'update';
}

export async function processScannedMessage(
  rawMessage: Message | PartialMessage,
  options: ScanMessageOptions,
): Promise<void> {
  const services = client.services;
  if (!services || !rawMessage.guildId || !rawMessage.guild) return;

  let message: Message;
  if (rawMessage.partial) {
    try {
      message = await rawMessage.fetch();
    } catch (error) {
      logger.warn({ error, messageId: rawMessage.id }, 'Failed to fetch partial message');
      return;
    }
  } else {
    message = rawMessage;
  }

  const guildId = message.guildId;
  if (!guildId || !message.guild) return;

  const settings = services.guildSettingsService.getOrCreate(guildId);
  if (!settings.enabled) return;

  if (settings.skipBots && message.author.bot) return;
  if (settings.skipWebhooks && message.webhookId) return;

  if (message.member) {
    const hasExemptRole = message.member.roles.cache.some((role) =>
      settings.exemptRoleIds.includes(role.id),
    );
    if (hasExemptRole) return;
  }

  const dedupKey =
    options.source === 'create'
      ? message.id
      : `edit:${message.id}:${message.editedTimestamp ?? message.embeds.length}:${message.attachments.size}`;

  if (!services.messageDedupRepository.tryClaim(dedupKey)) return;

  const domainMatches = services.domainBlocklistService.scanMessage(message, guildId);
  const imageUrls = collectMessageImageUrls(message);

  if (domainMatches.length === 0 && imageUrls.length === 0) {
    services.probeTrackerService?.recordProbe(message);
    return;
  }

  let behaviorMatch: BehaviorMatch | null = null;
  if (imageUrls.length > 0 && services.probeTrackerService) {
    behaviorMatch = services.probeTrackerService.recordImageActivity(message, imageUrls.length);
  }

  const imageMatches: ImageMatch[] = [];
  if (imageUrls.length > 0) {
    logger.debug(
      {
        messageId: message.id,
        channelId: message.channel.id,
        imageCount: imageUrls.length,
        referenceHashCount: services.phashService.getHashCounts().global,
      },
      'Scanning message images',
    );
  }

  for (const imageUrl of imageUrls) {
    try {
      const match = await services.phashService.scanUrl(
        imageUrl,
        settings.phashThreshold,
        guildId,
      );
      if (match) {
        imageMatches.push(match);
        break;
      }
    } catch (error) {
      logger.warn({ error, messageId: message.id, imageUrl }, 'Failed to scan message image');
    }
  }

  if (domainMatches.length === 0 && imageMatches.length === 0 && !behaviorMatch) {
    if (imageUrls.length > 0) {
      logger.debug(
        { messageId: message.id, imageCount: imageUrls.length },
        'No scam image match above threshold',
      );
    }
    return;
  }

  if (!services.messageDedupRepository.tryClaim(`detected:${message.id}`)) {
    return;
  }

  const consumedProbes = services.probeTrackerService
    ? services.probeTrackerService.consumeProbes(guildId, message.author.id)
    : [];
  if (behaviorMatch) {
    services.probeTrackerService?.clearUser(guildId, message.author.id);
  }

  try {
    await services.scamDetectionService.handleDetection(message, {
      domainMatches,
      imageMatches,
      behaviorMatches: behaviorMatch ? [behaviorMatch] : [],
      probeMessages: consumedProbes.map((probe) => probe.message),
      source: options.source,
      imageCount: imageUrls.length,
    });
  } catch (error) {
    logger.error({ error, messageId: message.id }, 'Scam detection failed');
  }
}
