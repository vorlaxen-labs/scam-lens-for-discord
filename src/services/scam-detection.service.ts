import {
  PermissionFlagsBits,
  type Message,
  type TextChannel,
} from 'discord.js';
import type { GuildSettingsService } from './guild-settings.service.js';
import type { DetectionLogService } from './detection-log.service.js';
import {
  buildDetectionType,
  buildMatchedValue,
  buildMetadataSnapshot,
} from './detection-log.helpers.js';
import type {
  ActionMode,
  BehaviorMatch,
  DetectionForensics,
  DomainMatch,
  ImageMatch,
} from '../shared/types/index.js';
import {
  ActionFlag,
  actionModeIncludes,
} from '../shared/utils/action-mode.util.js';
import { logger } from '../infra/logger/index.js';

const COMPROMISED_ACCOUNT_DM =
  'Your account may have shared scam content. If you did not send this message, your account may have been compromised. Please secure your account.';

export interface MessageScanMatches {
  domainMatches: DomainMatch[];
  imageMatches: ImageMatch[];
  behaviorMatches?: BehaviorMatch[];
  probeMessages?: Message[];
  source?: 'create' | 'update';
  imageCount?: number;
}

export function computeTrustScore(
  domainMatches: DomainMatch[],
  imageMatches: ImageMatch[],
  strictThreshold: number,
  behaviorMatches: BehaviorMatch[] = [],
  hasProbeContext = false,
): number {
  const hasDomain = domainMatches.length > 0;
  const hasImage = imageMatches.length > 0;
  const bestImage = imageMatches[0];

  if (hasDomain && hasImage) return 95;

  const hasGuildDomain = domainMatches.some((match) => match.source === 'guild');
  if (hasGuildDomain) return 90;

  if (bestImage) {
    if (bestImage.hammingDistance <= strictThreshold) {
      if (bestImage.hammingDistance === 0) return 100;
      return Math.max(85, 95 - bestImage.hammingDistance * 2);
    }
    const baseScore = Math.max(40, 100 - bestImage.hammingDistance * 8);
    return hasProbeContext ? Math.min(95, baseScore + 15) : baseScore;
  }

  if (hasDomain) return 60;

  if (behaviorMatches.length > 0) {
    const pattern = behaviorMatches[0]!.pattern;
    return pattern === 'probe_image_burst' ? 75 : 80;
  }

  return 0;
}

export function shouldAutoBan(
  domainMatches: DomainMatch[],
  imageMatches: ImageMatch[],
  strictThreshold: number,
): boolean {
  if (domainMatches.some((match) => match.source === 'guild')) return true;

  if (
    domainMatches.length > 0 &&
    imageMatches.length > 0
  ) {
    return true;
  }

  if (
    imageMatches.some((match) => match.hammingDistance <= strictThreshold)
  ) {
    return true;
  }

  return false;
}

export function shouldApplyTimeout(timeoutEnabled: boolean, willBan: boolean): boolean {
  return timeoutEnabled && !willBan;
}

export function shouldApplyQuarantineTimeout(
  timeoutEnabled: boolean,
  willBan: boolean,
  actionMode: ActionMode,
  hasBehavior: boolean,
): boolean {
  if (willBan) return false;
  if (timeoutEnabled) return true;
  return hasBehavior && actionModeIncludes(actionMode, ActionFlag.BAN);
}

export class ScamDetectionService {
  constructor(
    private readonly guildSettingsService: GuildSettingsService,
    private readonly detectionLogService: DetectionLogService,
  ) {}

  async handleDetection(message: Message, matches: MessageScanMatches): Promise<void> {
    if (!message.guildId || !message.guild) return;

    const settings = this.guildSettingsService.getOrCreate(message.guildId);
    if (!settings.enabled) return;

    const {
      domainMatches,
      imageMatches,
      behaviorMatches = [],
      probeMessages = [],
      source = 'create',
      imageCount = 0,
    } = matches;
    if (domainMatches.length === 0 && imageMatches.length === 0 && behaviorMatches.length === 0) {
      return;
    }

    const detectionType = buildDetectionType(
      domainMatches.length > 0,
      imageMatches.length > 0,
      behaviorMatches.length > 0,
    );
    const matchedValue = buildMatchedValue(domainMatches, imageMatches, behaviorMatches);
    const hammingDistance = imageMatches[0]?.hammingDistance ?? null;
    const trustScore = computeTrustScore(
      domainMatches,
      imageMatches,
      settings.phashStrictThreshold,
      behaviorMatches,
      probeMessages.length > 0,
    );

    const operationId = this.detectionLogService.createOperationId();
    const autoBanEligible = shouldAutoBan(
      domainMatches,
      imageMatches,
      settings.phashStrictThreshold,
    );
    const willBan =
      autoBanEligible && actionModeIncludes(settings.actionMode, ActionFlag.BAN);

    const actionResults: string[] = [];
    let actionTaken = 'log';
    let probeDeletedCount = 0;
    let appliedTimeoutSeconds: number | null = null;

    if (actionModeIncludes(settings.actionMode, ActionFlag.DELETE)) {
      const deleted = await this.tryDeleteMessage(message);
      actionResults.push(deleted ? 'delete:success' : 'delete:failed');
      if (deleted) actionTaken = 'delete';

      const deletedProbeIds = new Set<string>([message.id]);
      for (const probeMessage of probeMessages) {
        if (deletedProbeIds.has(probeMessage.id)) continue;
        deletedProbeIds.add(probeMessage.id);
        if (await this.tryDeleteMessage(probeMessage)) {
          probeDeletedCount++;
        }
      }
      if (probeMessages.length > 0) {
        actionResults.push(`probes_deleted:${probeDeletedCount}/${probeMessages.length}`);
      }
    }

    if (willBan) {
      await this.sendWarningDm(message);
      const banned = await this.tryBanMember(message);
      actionResults.push(banned ? 'ban:success' : 'ban:failed');
      actionTaken = banned ? 'ban' : 'ban_partial';
    } else if (
      shouldApplyQuarantineTimeout(
        settings.timeoutEnabled,
        willBan,
        settings.actionMode,
        behaviorMatches.length > 0,
      )
    ) {
      const durationSeconds = settings.timeoutEnabled
        ? settings.timeoutDurationSeconds
        : settings.quarantineDurationSeconds;
      const reason =
        behaviorMatches.length > 0
          ? 'Scam Lens: suspicious probe/image spam detected'
          : 'Scam Lens: scam content detected';
      const timedOut = await this.tryTimeoutMember(message, durationSeconds, reason);
      actionResults.push(timedOut ? 'timeout:success' : 'timeout:failed');
      if (timedOut) {
        appliedTimeoutSeconds = durationSeconds;
        actionTaken = actionTaken === 'delete' ? 'delete+timeout' : 'timeout';
      } else if (actionTaken === 'log') {
        actionTaken = 'timeout_partial';
      }
    }

    const probeChannelIds = [...new Set(probeMessages.map((probe) => probe.channel.id))];
    const probeMessageIds = probeMessages.map((probe) => probe.id);
    const forensics: DetectionForensics = {
      source,
      editedAt: message.editedTimestamp
        ? new Date(message.editedTimestamp).toISOString()
        : null,
      behaviorMatches,
      probeCount: probeMessages.length,
      probeDeletedCount,
      probeChannelIds,
      probeMessageIds,
      imageCount,
      autoBanEligible,
      timeoutSeconds: appliedTimeoutSeconds,
    };

    const metadataJson = buildMetadataSnapshot({
      id: message.id,
      channelId: message.channel.id,
      content: message.content,
      attachments: [...message.attachments.values()].map((attachment) => ({
        url: attachment.url,
        name: attachment.name,
      })),
      embeds: message.embeds.map((embed) => ({
        url: embed.url ?? null,
        title: embed.title ?? null,
        imageUrl: embed.image?.url ?? null,
        thumbnailUrl: embed.thumbnail?.url ?? null,
      })),
      forensics,
    });

    await this.detectionLogService.record({
      operationId,
      guildId: message.guildId,
      userId: message.author.id,
      username: message.author.username,
      messageId: message.id,
      channelId: message.channel.id,
      detectionType,
      matchedValue,
      hammingDistance,
      actionTaken,
      actionResult: actionResults.length > 0 ? actionResults.join(',') : 'log_only',
      metadataJson,
      domainMatches,
      imageMatches,
      behaviorMatches,
      forensics,
      phashThreshold: settings.phashThreshold,
      phashStrictThreshold: settings.phashStrictThreshold,
      actionMode: settings.actionMode,
      trustScore,
    });
  }

  private async tryDeleteMessage(message: Message): Promise<boolean> {
    try {
      if (!message.deletable) {
        logger.warn({ messageId: message.id }, 'Message not deletable');
        return false;
      }
      await message.delete();
      return true;
    } catch (error) {
      logger.warn({ error, messageId: message.id }, 'Failed to delete scam message');
      return false;
    }
  }

  private async sendWarningDm(message: Message): Promise<void> {
    try {
      await message.author.send(COMPROMISED_ACCOUNT_DM);
    } catch {
      logger.debug({ userId: message.author.id }, 'Could not DM user about scam detection');
    }
  }

  private async tryBanMember(message: Message): Promise<boolean> {
    const member = message.member ?? (await message.guild!.members.fetch(message.author.id).catch(() => null));
    if (!member) return false;

    const channel = message.channel as TextChannel;
    const botMember = channel.guild.members.me;
    if (!botMember?.permissions.has(PermissionFlagsBits.BanMembers)) {
      return false;
    }
    if (!member.bannable) return false;

    try {
      await member.ban({ reason: 'Scam Lens: high-confidence scam content detected' });
      return true;
    } catch (error) {
      logger.warn({ error, userId: member.id }, 'Ban failed');
      return false;
    }
  }

  private async tryTimeoutMember(
    message: Message,
    durationSeconds: number,
    reason = 'Scam Lens: scam content detected',
  ): Promise<boolean> {
    const member =
      message.member ?? (await message.guild!.members.fetch(message.author.id).catch(() => null));
    if (!member) return false;

    const botMember = member.guild.members.me;
    if (!botMember?.permissions.has(PermissionFlagsBits.ModerateMembers)) {
      return false;
    }
    if (!member.moderatable) return false;

    try {
      await member.timeout(durationSeconds * 1000, reason);
      return true;
    } catch (error) {
      logger.warn({ error, userId: member.id }, 'Timeout failed');
      return false;
    }
  }
}
