import { EmbedBuilder as DiscordEmbedBuilder, type APIEmbed } from 'discord.js';
import { brandingConfig } from '../../config/index.js';
import type {
  AboutEmbedContext,
  BehaviorMatch,
  BehaviorPattern,
  DetectionEmbedContext,
  DetectionForensics,
  DetectionTechnicalContext,
  DetectionType,
  DomainMatch,
  ImageMatch,
  TelemetryEmbedContext,
} from '../types/index.js';
import { formatActionMode } from '../utils/action-mode.util.js';

const COLORS = {
  danger: 0xed4245,
  success: 0x57f287,
  neutral: 0x5865f2,
  technical: 0xb91c1c,
  telemetry: 0x95a5a6,
} as const;

function formatDetectionType(type: DetectionType): string {
  switch (type) {
    case 'image':
      return 'Image';
    case 'domain':
      return 'Domain';
    case 'dual':
      return 'Image + Domain';
    case 'behavior':
      return 'Behavior';
  }
}

function formatAction(action: string): string {
  const labels: Record<string, string> = {
    log: 'Log only',
    delete: 'Message deleted',
    ban: 'User banned',
    ban_partial: 'Ban failed (partial)',
    timeout: 'User timed out',
    timeout_partial: 'Timeout failed (partial)',
    'delete+timeout': 'Message deleted and user timed out',
    quarantine: 'User timed out',
  };
  return labels[action] ?? action;
}

function formatImageTechnicalBlock(image: ImageMatch, threshold: number, strict: number): string {
  const referenceName = image.label ?? 'Unlabeled reference';
  const lines = [
    `**Reference:** ${referenceName}`,
    `**DB source:** ${image.hashSource}`,
    `**Input pHash:** \`${image.hash}\``,
    `**Reference pHash:** \`${image.matchedHash}\``,
    `**Hamming distance:** ${image.hammingDistance} (threshold ${threshold}, strict ${strict})`,
    `**Score:** ${image.hammingDistance === 0 ? '100% exact' : `${Math.max(0, 100 - image.hammingDistance * 6)}% similar`}`,
  ];
  return lines.join('\n');
}

function formatDomainTechnicalBlock(match: DomainMatch): string {
  return [
    `**Hostname:** \`${match.domain}\``,
    `**Blocklist entry:** \`${match.blockedDomain}\``,
    `**List source:** ${match.source}`,
  ].join('\n');
}

function truncateFieldValue(value: string, max = 1024): string {
  if (value.length <= max) return value;
  return `${value.slice(0, max - 1)}…`;
}

function formatBehaviorPattern(pattern: BehaviorPattern): string {
  switch (pattern) {
    case 'probe_image_burst':
      return 'Probe + Image Burst (probe followed by rapid multi-image post)';
    case 'cross_channel_probe_images':
      return 'Cross-Channel Probe + Images (activity spanning multiple channels)';
    case 'cross_channel_image_spam':
      return 'Cross-Channel Image Spam (rapid image posts across 3+ channels)';
  }
}

function formatBehaviorTechnicalBlock(
  behaviorMatches: BehaviorMatch[],
  forensics?: DetectionForensics,
): string {
  const lines: string[] = [];

  for (const match of behaviorMatches) {
    lines.push(`• **Pattern:** ${formatBehaviorPattern(match.pattern)}`);
    lines.push(
      `• **Scope:** ${match.distinctChannels > 1 ? `Cross-channel (${match.distinctChannels} distinct channels)` : 'Single channel (1 channel)'}`,
    );
    lines.push(
      `• **Window totals:** ${match.probeCount} probe(s) · ${match.imageCount} image(s)`,
    );
  }

  const probeCount = forensics?.probeCount ?? 0;
  if (probeCount > 0) {
    const deletedCount = forensics?.probeDeletedCount ?? 0;
    const channels = forensics?.probeChannelIds?.length
      ? forensics.probeChannelIds.map((id) => `<#${id}>`).join(', ')
      : 'Unknown';
    const ids = forensics?.probeMessageIds?.length
      ? forensics.probeMessageIds.slice(0, 5).map((id) => `\`${id}\``).join(', ')
      : 'None';
    lines.push(`• **Probes:** ${probeCount} detected (${deletedCount} deleted)`);
    lines.push(`• **Probe channels:** ${channels}`);
    lines.push(`• **Probe IDs:** ${ids}`);
  } else if (behaviorMatches.length === 0) {
    lines.push('• **Probe activity:** None detected');
  }

  return truncateFieldValue(lines.join('\n'));
}

function formatMessageTechnicalBlock(
  context: DetectionTechnicalContext,
  forensics?: DetectionForensics,
): string {
  const sourceLabel =
    forensics?.source === 'update'
      ? 'Edited message (`MessageUpdate`)'
      : 'New message (`MessageCreate`)';

  const lines = [
    `**Channel:** <#${context.channelId}> (\`${context.channelId}\`)`,
    `**Message:** \`${context.messageId}\``,
    `**Source:** ${sourceLabel}`,
  ];

  if (forensics?.source === 'update') {
    lines.push(
      `**Edited at:** ${forensics.editedAt ? `\`${forensics.editedAt}\`` : 'Timestamp unavailable'}`,
    );
  }

  if (forensics?.imageCount !== undefined) {
    lines.push(`**Images in message:** ${forensics.imageCount}`);
  }

  return truncateFieldValue(lines.join('\n'));
}

function parseMetadataPreview(metadataJson: string): string {
  try {
    const data = JSON.parse(metadataJson) as {
      contentPreview?: string | null;
      attachments?: Array<{ url: string; name: string | null }>;
      embedUrls?: string[];
      embedImages?: string[];
      capturedAt?: string;
    };
    const parts: string[] = [];
    if (data.contentPreview) {
      parts.push(`**Content:**\n\`\`\`\n${data.contentPreview.slice(0, 200)}\n\`\`\``);
    }
    if (data.attachments?.length) {
      const items = data.attachments
        .slice(0, 5)
        .map((attachment) => `• ${attachment.name ?? 'unnamed'}: ${attachment.url}`)
        .join('\n');
      parts.push(`**Attachments (${data.attachments.length}):**\n${items}`);
    }
    if (data.embedUrls?.length) {
      parts.push(`**Embed URLs (${data.embedUrls.length}):**\n${data.embedUrls.slice(0, 3).map((u) => `• ${u}`).join('\n')}`);
    }
    if (data.embedImages?.length) {
      parts.push(`**Embed images (${data.embedImages.length}):**\n${data.embedImages.slice(0, 3).map((u) => `• ${u}`).join('\n')}`);
    }
    if (data.capturedAt) {
      parts.push(`**Captured at:** \`${data.capturedAt}\``);
    }
    return parts.length > 0 ? truncateFieldValue(parts.join('\n')) : 'No message snapshot';
  } catch {
    return 'Metadata unavailable';
  }
}

function formatSimpleSummary(type: DetectionType): string {
  switch (type) {
    case 'image':
      return 'Known scam image detected';
    case 'domain':
      return 'Blocked scam link detected';
    case 'dual':
      return 'Scam image and blocked link detected';
    case 'behavior':
      return 'Suspicious spam behavior detected';
  }
}

export class EmbedBuilder {
  static detection(context: DetectionEmbedContext): APIEmbed {
    return new DiscordEmbedBuilder()
      .setTitle('Scam Detected')
      .setDescription(`Operation \`${context.operationId}\``)
      .setColor(COLORS.danger)
      .addFields(
        {
          name: 'User',
          value: `${context.mention}\n${context.username}`,
          inline: true,
        },
        {
          name: context.channelId ? 'Channel' : 'Server',
          value: context.channelId ? `<#${context.channelId}>` : (context.guildName ?? 'Unknown'),
          inline: true,
        },
        {
          name: 'Action',
          value: formatAction(context.action),
          inline: true,
        },
        {
          name: formatDetectionType(context.type),
          value: formatSimpleSummary(context.type),
          inline: false,
        },
      )
      .setFooter({ text: brandingConfig.footerText })
      .toJSON();
  }

  static detectionTechnical(context: DetectionTechnicalContext): APIEmbed {
    const forensics = context.forensics;
    const behaviorMatches = context.behaviorMatches ?? forensics?.behaviorMatches ?? [];
    const triggerLabel = forensics?.source === 'update' ? 'MessageUpdate' : 'MessageCreate';

    const enforcementLines = [
      `• **Action taken:** ${formatAction(context.action)}`,
      `• **Server mode:** ${formatActionMode(context.actionMode)}`,
      `• **Auto-ban:** ${forensics?.autoBanEligible ? 'Eligible' : 'Not eligible (fail-safe)'}`,
      `• **Timeout:** ${forensics?.timeoutSeconds ? `${forensics.timeoutSeconds}s applied` : 'Not applied'}`,
      `• **Execution:** \`${context.actionResult}\``,
    ];

    const builder = new DiscordEmbedBuilder()
      .setTitle('Scam Detected · Technical Report')
      .setDescription(
        [
          `Operation \`${context.operationId}\``,
          `Type: **${formatDetectionType(context.type)}**`,
          `Trigger: \`${triggerLabel}\``,
          `Trust: **${context.trustScore}/100**`,
        ].join(' · '),
      )
      .setColor(COLORS.technical)
      .addFields(
        {
          name: 'User',
          value: `${context.mention}\n${context.username}\n\`${context.userId}\``,
          inline: true,
        },
        {
          name: 'Server',
          value: `${context.guildName ?? 'Unknown'}\n\`${context.guildId}\``,
          inline: true,
        },
        {
          name: 'Message & Channel',
          value: formatMessageTechnicalBlock(context, forensics),
          inline: true,
        },
        {
          name: 'Action & Enforcement',
          value: truncateFieldValue(enforcementLines.join('\n')),
          inline: false,
        },
      );

    if (behaviorMatches.length > 0 || (forensics?.probeCount ?? 0) > 0) {
      builder.addFields({
        name: 'Behavior & Velocity Analysis',
        value: formatBehaviorTechnicalBlock(behaviorMatches, forensics),
        inline: false,
      });
    }

    if (context.imageMatches.length > 0) {
      builder.addFields({
        name: `pHash Analysis (${context.imageMatches.length})`,
        value: truncateFieldValue(
          context.imageMatches
            .map((image) =>
              formatImageTechnicalBlock(
                image,
                context.phashThreshold,
                context.phashStrictThreshold,
              ),
            )
            .join('\n\n'),
        ),
        inline: false,
      });
    }

    if (context.domainMatches.length > 0) {
      builder.addFields({
        name: `Domain Blocklist (${context.domainMatches.length})`,
        value: truncateFieldValue(
          context.domainMatches.map(formatDomainTechnicalBlock).join('\n\n'),
        ),
        inline: false,
      });
    }

    builder.addFields({
      name: 'Evidence Snapshot',
      value: parseMetadataPreview(context.metadataJson),
      inline: false,
    });

    builder.setFooter({ text: `${context.operationId} · ${brandingConfig.footerText}` });

    return builder.toJSON();
  }

  static about(context: AboutEmbedContext): APIEmbed {
    const builder = new DiscordEmbedBuilder()
      .setTitle(brandingConfig.projectName)
      .setURL(brandingConfig.githubUrl)
      .setAuthor({ name: brandingConfig.author, url: brandingConfig.authorUrl })
      .setDescription(
        [
          'Open-source Discord protection against **scam images** and **malicious domains**.',
          'Every message is scanned for known scam visuals (pHash) and blocklisted URLs, then your server\'s action mode is applied.',
          'Auto-ban only triggers on high-confidence signals — guild domain, strict pHash, or dual detection.',
          'Global seed domain alone deletes + logs. Optional timeout applies on every detection when enabled.',
        ].join('\n\n'),
      )
      .setColor(COLORS.neutral)
      .addFields(
        {
          name: 'Detection',
          value: [
            '**Image** — 64-bit perceptual hash vs reference database; fuzzy match within threshold',
            '**Domain** — suffix match against global blocklist + per-server entries',
            '**Dual** — image + domain together = highest confidence',
          ].join('\n'),
          inline: false,
        },
        {
          name: 'Action Modes',
          value: [
            '`0` Delete + auto-ban (high confidence)',
            '`1` Delete + log *(default)*',
            '`2` Log only *(new servers)*',
            'Timeout is separate — enable with `/config timeout` (applies to all modes except ban).',
            'Configure action with `/config action`',
          ].join('\n'),
          inline: false,
        },
        {
          name: 'Database',
          value: [
            `Global domains: **${context.globalDomainCount.toLocaleString()}**`,
            `Reference hashes: **${context.globalHashCount.toLocaleString()}**`,
            `Servers: **${context.guildCount.toLocaleString()}**`,
          ].join('\n'),
          inline: true,
        },
        {
          name: 'Stack',
          value: [
            'Node 20+ · discord.js v14',
            'SQLite · sharp · imghash',
            'MIT license',
          ].join('\n'),
          inline: true,
        },
        {
          name: 'Commands',
          value: [
            '`/about` · `/get-hash` · `/add-scam` · `/remove-scam`',
            '`/add-domain` · `/remove-domain` · `/list-domains`',
            '`/add-allow-domain` · `/remove-allow-domain` · `/list-allow-domains`',
            '`/config` — log channel, thresholds, action, timeout, restore, status',
          ].join('\n'),
          inline: false,
        },
      )
      .setFooter({ text: `v${context.version} · MIT · ${brandingConfig.footerText}` });

    if (context.guild) {
      const guild = context.guild;
      const logChannel = guild.logChannelId ? `<#${guild.logChannelId}>` : 'Not set';
      builder.addFields({
        name: 'This Server',
        value: [
          `Status: **${guild.enabled ? 'Enabled' : 'Disabled'}**`,
          `Action: **${formatActionMode(guild.actionMode)}**`,
          `pHash: threshold **${guild.phashThreshold}**, strict **${guild.phashStrictThreshold}**`,
          `Custom domains: **${guild.customDomainCount}** · Guild hashes: **${guild.guildHashCount}**`,
          `Log channel: ${logChannel}`,
        ].join('\n'),
        inline: false,
      });
    }

    return builder.toJSON();
  }

  static success(title: string, value: string): APIEmbed {
    return new DiscordEmbedBuilder()
      .setTitle(title)
      .setDescription(value)
      .setColor(COLORS.success)
      .toJSON();
  }

  static config(title: string, description: string): APIEmbed {
    return new DiscordEmbedBuilder()
      .setTitle(title)
      .setDescription(description)
      .setColor(COLORS.neutral)
      .toJSON();
  }

  static telemetry(context: TelemetryEmbedContext): APIEmbed {
    return new DiscordEmbedBuilder()
      .setTitle(`📡 ${context.title}`)
      .setColor(COLORS.telemetry)
      .addFields(
        context.fields.map((field) => ({
          name: field.name,
          value: field.value,
          inline: field.inline ?? false,
        })),
      )
      .setFooter({ text: `${brandingConfig.footerText} · telemetry · ${context.event}` })
      .toJSON();
  }
}
