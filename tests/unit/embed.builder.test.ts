import { describe, expect, it } from 'vitest';
import { EmbedBuilder } from '../../src/shared/embed/embed.builder.js';

describe('EmbedBuilder', () => {
  it('formats simple non-technical detection embed for guild log channel', () => {
    const embed = EmbedBuilder.detection({
      operationId: 'SL-01TEST',
      userId: '885902148284604487',
      username: 'quasarmind',
      mention: '<@885902148284604487>',
      type: 'image',
      match: 'c03f3f9080fede18',
      action: 'log',
      distance: 0,
      guildName: 'Vorlaxen Labs',
      channelId: 'ch-123',
      trustScore: 95,
    });

    expect(embed.title).toBe('Scam Detected');
    expect(embed.description).toContain('SL-01TEST');
    expect(embed.fields?.length).toBe(4);
    expect(embed.fields?.[0]?.name).toBe('User');
    expect(embed.fields?.[1]?.name).toBe('Channel');
    expect(embed.fields?.[1]?.value).toBe('<#ch-123>');
    expect(embed.fields?.[2]?.value).toBe('Log only');
    expect(embed.fields?.[3]?.name).toBe('Image');
    expect(embed.fields?.[3]?.value).toBe('Known scam image detected');
    expect(embed.fields?.[3]?.value).not.toContain('c03f3f9080fede18');
    expect(embed.fields?.[3]?.value).not.toContain('Trust score');
  });

  it('formats technical detection embed with pHash and reference details', () => {
    const embed = EmbedBuilder.detectionTechnical({
      operationId: 'SL-TECH01',
      userId: '885902148284604487',
      username: 'quasarmind',
      mention: '<@885902148284604487>',
      type: 'image',
      match: 'c03f3f9080fede18',
      action: 'delete',
      distance: 2,
      trustScore: 72,
      guildName: 'Vorlaxen Labs',
      guildId: '1412898757527207968',
      messageId: '1234567890',
      channelId: '9876543210',
      actionResult: 'delete:success',
      actionMode: 1,
      phashThreshold: 8,
      phashStrictThreshold: 3,
      domainMatches: [],
      imageMatches: [
        {
          hash: 'aabbccddeeff0011',
          matchedHash: 'c03f3f9080fede18',
          hammingDistance: 2,
          label: '4.webp',
          hashSource: 'seed',
        },
      ],
      metadataJson: JSON.stringify({
        contentPreview: 'check this out',
        attachments: [{ url: 'https://cdn.discordapp.com/test.png', name: 'test.png' }],
      }),
    });

    expect(embed.title).toBe('Scam Detected · Technical Report');
    const phashField = embed.fields?.find((field) => field.name?.startsWith('pHash Analysis'));
    expect(phashField?.value).toContain('4.webp');
    expect(phashField?.value).toContain('seed');
    expect(phashField?.value).toContain('Hamming distance:** 2');
    expect(phashField?.value).toContain('aabbccddeeff0011');
    expect(phashField?.value).toContain('c03f3f9080fede18');
  });

  it('formats technical detection embed with behavior, cross-channel, probe, and edit forensics', () => {
    const embed = EmbedBuilder.detectionTechnical({
      operationId: 'SL-BEH01',
      userId: '885902148284604487',
      username: 'scammer',
      mention: '<@885902148284604487>',
      type: 'behavior',
      match: 'cross_channel_probe_images (probes:2, images:3, channels:2)',
      action: 'delete+timeout',
      trustScore: 80,
      guildName: 'Vorlaxen Labs',
      guildId: '1412898757527207968',
      messageId: 'msg-edit-99',
      channelId: 'ch-2',
      actionResult: 'delete:success,probes_deleted:2/2,timeout:success',
      actionMode: 0,
      phashThreshold: 8,
      phashStrictThreshold: 3,
      domainMatches: [],
      imageMatches: [],
      behaviorMatches: [
        {
          pattern: 'cross_channel_probe_images',
          probeCount: 2,
          imageCount: 3,
          distinctChannels: 2,
          probeMessageIds: ['p-1', 'p-2'],
        },
      ],
      forensics: {
        source: 'update',
        editedAt: '2026-12-08T20:00:00.000Z',
        probeCount: 2,
        probeDeletedCount: 2,
        probeChannelIds: ['ch-1', 'ch-2'],
        probeMessageIds: ['p-1', 'p-2'],
        imageCount: 3,
        autoBanEligible: false,
        timeoutSeconds: 900,
      },
      metadataJson: JSON.stringify({
        contentPreview: 'claim now',
        attachments: [
          { url: 'https://cdn.discordapp.com/1.png', name: '1.png' },
          { url: 'https://cdn.discordapp.com/2.png', name: '2.png' },
        ],
        embedUrls: ['https://evil-promo.example'],
      }),
    });

    expect(embed.description).toContain('Type: **Behavior**');
    expect(embed.description).toContain('Trigger: `MessageUpdate`');
    expect(embed.description).toContain('Trust: **80/100**');

    const actionField = embed.fields?.find((field) => field.name === 'Action & Enforcement');
    expect(actionField?.value).toContain('Not eligible (fail-safe)');
    expect(actionField?.value).toContain('900s applied');

    const messageField = embed.fields?.find((field) => field.name === 'Message & Channel');
    expect(messageField?.value).toContain('Edited message (`MessageUpdate`)');
    expect(messageField?.value).toContain('2026-12-08T20:00:00.000Z');
    expect(messageField?.value).toContain('Images in message:** 3');

    const behaviorField = embed.fields?.find(
      (field) => field.name === 'Behavior & Velocity Analysis',
    );
    expect(behaviorField?.value).toContain('Cross-Channel Probe + Images');
    expect(behaviorField?.value).toContain('Cross-channel (2 distinct channels)');
    expect(behaviorField?.value).toContain('2 detected (2 deleted)');
    expect(behaviorField?.value).toContain('<#ch-1>, <#ch-2>');
    expect(behaviorField?.value).toContain('`p-1`, `p-2`');

    const evidenceField = embed.fields?.find((field) => field.name === 'Evidence Snapshot');
    expect(evidenceField?.value).toContain('Attachments (2)');
    expect(evidenceField?.value).toContain('https://evil-promo.example');
  });

  it('formats detailed about embed with stats and guild settings', () => {
    const embed = EmbedBuilder.about({
      version: '0.1.0',
      globalDomainCount: 21903,
      globalHashCount: 12,
      guildCount: 3,
      guild: {
        enabled: true,
        actionMode: 1,
        phashThreshold: 8,
        phashStrictThreshold: 3,
        customDomainCount: 2,
        logChannelId: '1538466257110564884',
        guildHashCount: 14,
      },
    });

    expect(embed.title).toBe('Scam Lens For Discord');
    expect(embed.description).toContain('Open-source');
    expect(embed.fields?.find((field) => field.name === 'Detection')?.value).toContain('perceptual hash');
    expect(embed.fields?.find((field) => field.name === 'Database')?.value).toContain('21,903');
    expect(embed.fields?.find((field) => field.name === 'This Server')?.value).toContain('Enabled');
    expect(embed.footer?.text).toContain('v0.1.0');
  });

  it('formats telemetry embed with event footer', () => {
    const embed = EmbedBuilder.telemetry({
      event: 'guild_join',
      title: 'Bot joined server',
      fields: [
        { name: 'Server', value: '**Test** (`123`)', inline: false },
        { name: 'Members', value: '42', inline: true },
      ],
    });

    expect(embed.title).toBe('📡 Bot joined server');
    expect(embed.fields).toHaveLength(2);
    expect(embed.footer?.text).toContain('telemetry · guild_join');
  });
});
