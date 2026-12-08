import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message } from 'discord.js';
import MessageCreateEvent from '../../src/events/message-create.event.js';
import MessageUpdateEvent from '../../src/events/message-update.event.js';
import { client } from '../../src/infra/bot/client.js';
import { createMockMessage, getMessageDeleteMock } from '../helpers/mock-message.js';
import { createScenarioWorld, seedBlocklist, type ScenarioWorld } from '../shared/scenario-world.js';

function createImageAttachments(count: number) {
  return Array.from({ length: count }, (_, idx) => ({
    url: `https://cdn.discordapp.com/attachments/1/2/scam-${idx + 1}.png`,
    contentType: 'image/png',
    name: `scam-${idx + 1}.png`,
  }));
}

function attachTimeoutableMember(message: Message) {
  const timeout = vi.fn(async () => undefined);
  const ban = vi.fn(async () => undefined);
  Object.assign(message, {
    member: {
      id: message.author.id,
      guild: { members: { me: { permissions: { has: () => true } } } },
      roles: { cache: { some: () => false } },
      bannable: true,
      moderatable: true,
      ban,
      timeout,
    },
  });
  return { timeout, ban };
}

describe('probe tracking, cross-channel velocity, and message edit protection', () => {
  let world: ScenarioWorld;

  afterEach(() => {
    client.services = null;
    world?.close();
  });

  it('catches dot probe followed by 4 unknown scam images, deletes probe + images, and quarantines without permaban', async () => {
    world = createScenarioWorld();
    const settings = world.guildSettings.getOrCreate('guild-1');
    world.guildSettings.update({
      ...settings,
      actionMode: 0,
      timeoutEnabled: false,
      quarantineDurationSeconds: 900,
    });
    client.services = world.asServices();
    vi.spyOn(world.phash, 'scanUrl').mockResolvedValue(null);

    const probe = createMockMessage({
      id: 'm-probe-1',
      channelId: 'ch-1',
      content: '.',
    });
    await MessageCreateEvent.execute(probe);
    expect(world.records).toHaveLength(0);
    expect(getMessageDeleteMock(probe)).not.toHaveBeenCalled();

    const burst = createMockMessage({
      id: 'm-burst-1',
      channelId: 'ch-1',
      content: '',
      attachments: createImageAttachments(4),
    });
    const { timeout, ban } = attachTimeoutableMember(burst);
    await MessageCreateEvent.execute(burst);

    expect(getMessageDeleteMock(burst)).toHaveBeenCalledTimes(1);
    expect(getMessageDeleteMock(probe)).toHaveBeenCalledTimes(1);
    expect(ban).not.toHaveBeenCalled();
    expect(timeout).toHaveBeenCalledWith(900_000, 'Scam Lens: suspicious probe/image spam detected');
    expect(world.records).toHaveLength(1);
    expect(world.records[0]).toMatchObject({
      detectionType: 'behavior',
      actionTaken: 'delete+timeout',
      trustScore: 75,
      forensics: {
        source: 'create',
        probeCount: 1,
        probeDeletedCount: 1,
        probeChannelIds: ['ch-1'],
        probeMessageIds: ['m-probe-1'],
        imageCount: 3,
        autoBanEligible: false,
        timeoutSeconds: 900,
      },
    });
  });

  it('catches cross-channel probe + image spam across multiple channels', async () => {
    world = createScenarioWorld();
    const settings = world.guildSettings.getOrCreate('guild-1');
    world.guildSettings.update({ ...settings, actionMode: 0 });
    client.services = world.asServices();
    vi.spyOn(world.phash, 'scanUrl').mockResolvedValue(null);

    const probe1 = createMockMessage({ id: 'p-1', channelId: 'ch-1', content: '.' });
    const probe2 = createMockMessage({ id: 'p-2', channelId: 'ch-2', content: '.' });
    const img = createMockMessage({
      id: 'img-1',
      channelId: 'ch-2',
      content: '',
      attachments: createImageAttachments(1),
    });
    const { timeout } = attachTimeoutableMember(img);

    await MessageCreateEvent.execute(probe1);
    await MessageCreateEvent.execute(probe2);
    await MessageCreateEvent.execute(img);

    expect(getMessageDeleteMock(img)).toHaveBeenCalledTimes(1);
    expect(getMessageDeleteMock(probe1)).toHaveBeenCalledTimes(1);
    expect(getMessageDeleteMock(probe2)).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledTimes(1);
    expect(world.records[0]).toMatchObject({
      detectionType: 'behavior',
      trustScore: 80,
    });
  });

  it('catches cross-channel image spam across 3+ channels even without a probe', async () => {
    world = createScenarioWorld();
    const settings = world.guildSettings.getOrCreate('guild-1');
    world.guildSettings.update({ ...settings, actionMode: 1 });
    client.services = world.asServices();
    vi.spyOn(world.phash, 'scanUrl').mockResolvedValue(null);

    await MessageCreateEvent.execute(
      createMockMessage({ id: 'i-1', channelId: 'ch-1', attachments: createImageAttachments(1) }),
    );
    await MessageCreateEvent.execute(
      createMockMessage({ id: 'i-2', channelId: 'ch-2', attachments: createImageAttachments(1) }),
    );
    const third = createMockMessage({
      id: 'i-3',
      channelId: 'ch-3',
      attachments: createImageAttachments(1),
    });
    await MessageCreateEvent.execute(third);

    expect(getMessageDeleteMock(third)).toHaveBeenCalledTimes(1);
    expect(world.records).toHaveLength(1);
    expect(world.records[0]).toMatchObject({
      detectionType: 'behavior',
      actionTaken: 'delete',
    });
  });

  it('does not false-positive when a normal user sends ? followed by a single image', async () => {
    world = createScenarioWorld();
    client.services = world.asServices();
    vi.spyOn(world.phash, 'scanUrl').mockResolvedValue(null);

    const probe = createMockMessage({ id: 'q-1', channelId: 'ch-1', content: '?' });
    const meme = createMockMessage({
      id: 'meme-1',
      channelId: 'ch-1',
      content: 'lol',
      attachments: createImageAttachments(1),
    });

    await MessageCreateEvent.execute(probe);
    await MessageCreateEvent.execute(meme);

    expect(world.records).toHaveLength(0);
    expect(getMessageDeleteMock(probe)).not.toHaveBeenCalled();
    expect(getMessageDeleteMock(meme)).not.toHaveBeenCalled();
  });

  it('detects scam links added via message edit and deduplicates identical edits', async () => {
    world = createScenarioWorld();
    seedBlocklist(world, { globalDomains: ['evil.com'] });
    const settings = world.guildSettings.getOrCreate('guild-1');
    world.guildSettings.update({ ...settings, actionMode: 1 });
    client.services = world.asServices();

    const oldMsg = createMockMessage({ id: 'edit-1', content: '.' });
    await MessageCreateEvent.execute(oldMsg);
    expect(world.records).toHaveLength(0);

    const editedMsg = createMockMessage({ id: 'edit-1', content: 'https://login.evil.com/claim' });
    Object.assign(editedMsg, { editedTimestamp: 123456 });

    await MessageUpdateEvent.execute(oldMsg, editedMsg);
    await MessageUpdateEvent.execute(oldMsg, editedMsg);

    expect(world.records).toHaveLength(1);
    expect(world.records[0]).toMatchObject({
      messageId: 'edit-1',
      detectionType: 'domain',
      matchedValue: 'evil.com',
      actionTaken: 'delete',
      forensics: {
        source: 'update',
        autoBanEligible: false,
      },
    });
    expect(getMessageDeleteMock(editedMsg)).toHaveBeenCalledTimes(1);
  });

  it('stays fail-safe when phash scan throws on one image URL', async () => {
    world = createScenarioWorld();
    seedBlocklist(world, { globalDomains: ['evil.com'] });
    const settings = world.guildSettings.getOrCreate('guild-1');
    world.guildSettings.update({ ...settings, actionMode: 1 });
    client.services = world.asServices();
    vi.spyOn(world.phash, 'scanUrl').mockRejectedValue(new Error('network timeout'));

    const msg = createMockMessage({
      id: 'err-1',
      content: 'https://login.evil.com',
      attachments: createImageAttachments(1),
    });

    await MessageCreateEvent.execute(msg);
    expect(world.records).toHaveLength(1);
    expect(world.records[0]).toMatchObject({
      detectionType: 'domain',
      actionTaken: 'delete',
    });
  });
});
