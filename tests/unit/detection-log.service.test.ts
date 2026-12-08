import { describe, expect, it, vi } from 'vitest';
import { DetectionLogService } from '../../src/services/detection-log.service.js';
import * as connection from '../../src/infra/database/connection.js';
import { scamConfig } from '../../src/config/index.js';
import { createTestDb } from '../helpers/test-db.js';
import { GuildSettingsRepository } from '../../src/infra/database/repositories/guild-settings.repository.js';

describe('DetectionLogService', () => {
  const repository = {
    insert: vi.fn(),
    findByOperationId: vi.fn(),
    markRestored: vi.fn(),
  };

  const client = {
    channels: { fetch: vi.fn() },
    guilds: { fetch: vi.fn() },
    user: { id: 'bot-id' },
  };

  const service = new DetectionLogService(repository as never, client as never);

  it('creates SL-prefixed operation ids', () => {
    expect(service.createOperationId()).toMatch(/^SL-/);
  });

  it('delegates repository lookups and restore markers', () => {
    repository.findByOperationId.mockReturnValue({ operationId: 'SL-TEST' });
    repository.markRestored.mockReturnValue(true);

    expect(service.findByOperationId('SL-TEST')).toEqual({ operationId: 'SL-TEST' });
    expect(service.markRestored('SL-TEST', 'mod-1')).toBe(true);
  });

  it('builds about embed payload with link buttons', () => {
    const payload = service.buildAboutEmbed({
      version: '0.1.0',
      globalDomainCount: 100,
      globalHashCount: 10,
      guildCount: 2,
      guild: {
        enabled: true,
        actionMode: 1,
        phashThreshold: 8,
        phashStrictThreshold: 3,
        customDomainCount: 1,
        logChannelId: 'channel-1',
        guildHashCount: 4,
      },
    });

    expect(payload.embeds).toHaveLength(1);
    expect(payload.components).toHaveLength(1);
    expect(payload.components[0]?.components).toHaveLength(4);
    expect(payload.components[0]?.components[0]?.data.label).toBe('Add to Server');
  });

  it('sends simple non-technical embed to guild log channel and full technical embed to central log channel', async () => {
    const db = createTestDb();
    const dbSpy = vi.spyOn(connection, 'getDb').mockReturnValue(db);
    const guildRepo = new GuildSettingsRepository(db);
    guildRepo.create({
      guildId: 'guild-1',
      logChannelId: 'guild-log-ch',
      phashThreshold: 8,
      phashStrictThreshold: 3,
      actionMode: 1,
      enabled: true,
      exemptRoleIds: [],
      skipWebhooks: false,
      skipBots: true,
      timeoutEnabled: false,
      timeoutDurationSeconds: 3600,
      quarantineFuzzyImages: false,
      quarantineDurationSeconds: 900,
    });

    const guildSend = vi.fn(async () => undefined);
    const centralSend = vi.fn(async () => undefined);
    const makeChannel = (send: ReturnType<typeof vi.fn>) => ({
      isTextBased: () => true,
      permissionsFor: () => ({ has: () => true }),
      send,
    });

    const routingClient = {
      channels: {
        fetch: vi.fn(async (id: string) => {
          if (id === 'guild-log-ch') return makeChannel(guildSend);
          if (id === 'central-log-ch') return makeChannel(centralSend);
          return null;
        }),
      },
      guilds: { fetch: vi.fn(async () => ({ name: 'Test Guild' })) },
      user: { id: 'bot-id' },
    };

    const originalCentral = scamConfig.centralLogChannelId;
    (scamConfig as { centralLogChannelId: string | null }).centralLogChannelId = 'central-log-ch';

    try {
      const routingService = new DetectionLogService(repository as never, routingClient as never);
      await routingService.record({
        operationId: 'SL-ROUTE1',
        guildId: 'guild-1',
        userId: 'user-1',
        username: 'scammer',
        messageId: 'msg-1',
        channelId: 'ch-1',
        detectionType: 'behavior',
        matchedValue: 'probe_image_burst (probes:1, images:3, channels:1)',
        hammingDistance: null,
        actionTaken: 'delete+timeout',
        actionResult: 'delete:success,timeout:success',
        metadataJson: JSON.stringify({ contentPreview: '.' }),
        domainMatches: [],
        imageMatches: [],
        behaviorMatches: [
          {
            pattern: 'probe_image_burst',
            probeCount: 1,
            imageCount: 3,
            distinctChannels: 1,
            probeMessageIds: ['p-1'],
          },
        ],
        forensics: {
          source: 'create',
          probeCount: 1,
          probeDeletedCount: 1,
          probeChannelIds: ['ch-1'],
          probeMessageIds: ['p-1'],
          imageCount: 3,
          autoBanEligible: false,
          timeoutSeconds: 900,
        },
        phashThreshold: 8,
        phashStrictThreshold: 3,
        actionMode: 0,
        trustScore: 75,
      });

      expect(guildSend).toHaveBeenCalledTimes(1);
      expect(centralSend).toHaveBeenCalledTimes(1);

      const guildEmbed = (guildSend.mock.calls[0]?.[0] as { embeds: Array<{ title?: string }> }).embeds[0];
      const centralEmbed = (centralSend.mock.calls[0]?.[0] as { embeds: Array<{ title?: string }> }).embeds[0];

      expect(guildEmbed?.title).toBe('Scam Detected');
      expect(centralEmbed?.title).toBe('Scam Detected · Technical Report');

      // When central log channel is unset, guild log channel receives only 1 simple embed (no duplicate)
      (scamConfig as { centralLogChannelId: string | null }).centralLogChannelId = null;
      guildSend.mockClear();
      await routingService.record({
        operationId: 'SL-ROUTE2',
        guildId: 'guild-1',
        userId: 'user-1',
        username: 'scammer',
        messageId: 'msg-2',
        channelId: 'ch-1',
        detectionType: 'domain',
        matchedValue: 'evil.com',
        hammingDistance: null,
        actionTaken: 'delete',
        actionResult: 'delete:success',
        metadataJson: JSON.stringify({ contentPreview: 'https://evil.com' }),
        domainMatches: [{ domain: 'evil.com', blockedDomain: 'evil.com', source: 'global' }],
        imageMatches: [],
        phashThreshold: 8,
        phashStrictThreshold: 3,
        actionMode: 1,
        trustScore: 60,
      });
      expect(guildSend).toHaveBeenCalledTimes(1);
    } finally {
      (scamConfig as { centralLogChannelId: string | null }).centralLogChannelId = originalCentral;
      dbSpy.mockRestore();
      db.close();
    }
  });
});
