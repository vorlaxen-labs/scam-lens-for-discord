import { describe, expect, it } from 'vitest';
import {
  isProbeMessage,
  ProbeTrackerService,
} from '../../src/services/probe-tracker.service.js';
import { createMockMessage } from '../helpers/mock-message.js';

describe('isProbeMessage', () => {
  it('detects short punctuation-only messages without attachments or embeds', () => {
    expect(isProbeMessage(createMockMessage({ content: '.' }))).toBe(true);
    expect(isProbeMessage(createMockMessage({ content: ' .. ' }))).toBe(true);
    expect(isProbeMessage(createMockMessage({ content: '?' }))).toBe(true);
    expect(isProbeMessage(createMockMessage({ content: '!?' }))).toBe(true);
    expect(isProbeMessage(createMockMessage({ content: '-' }))).toBe(true);
  });

  it('rejects normal text, empty messages, long punctuation, and media messages', () => {
    expect(isProbeMessage(createMockMessage({ content: '' }))).toBe(false);
    expect(isProbeMessage(createMockMessage({ content: '   ' }))).toBe(false);
    expect(isProbeMessage(createMockMessage({ content: 'ok' }))).toBe(false);
    expect(isProbeMessage(createMockMessage({ content: '1' }))).toBe(false);
    expect(isProbeMessage(createMockMessage({ content: '......' }))).toBe(false);
    expect(
      isProbeMessage(
        createMockMessage({
          content: '.',
          attachments: [{ url: 'https://cdn.discordapp.com/a.png', contentType: 'image/png' }],
        }),
      ),
    ).toBe(false);
    expect(
      isProbeMessage(
        createMockMessage({
          content: '.',
          embeds: [{ url: 'https://example.com' }],
        }),
      ),
    ).toBe(false);
  });
});

describe('ProbeTrackerService', () => {
  it('expires probe records after the TTL window', () => {
    let now = 1_000;
    const tracker = new ProbeTrackerService({ windowMs: 30_000, now: () => now });

    const probe = createMockMessage({ id: 'p-1', content: '.', channelId: 'ch-1' });
    expect(tracker.recordProbe(probe)).toBe(true);
    expect(tracker.getActiveProbes('guild-1', 'user-1')).toHaveLength(1);

    now += 29_999;
    expect(tracker.getActiveProbes('guild-1', 'user-1')).toHaveLength(1);

    now += 2;
    expect(tracker.getActiveProbes('guild-1', 'user-1')).toHaveLength(0);
  });

  it('detects probe followed by 3+ image burst', () => {
    let now = 1_000;
    const tracker = new ProbeTrackerService({ windowMs: 30_000, now: () => now });

    tracker.recordProbe(createMockMessage({ id: 'p-1', content: '.', channelId: 'ch-1' }));
    now += 2_000;

    const match = tracker.recordImageActivity(
      createMockMessage({ id: 'img-1', content: '', channelId: 'ch-1' }),
      4,
    );

    expect(match).toEqual({
      pattern: 'probe_image_burst',
      probeCount: 1,
      imageCount: 4,
      distinctChannels: 1,
      probeMessageIds: ['p-1'],
    });
  });

  it('does not trigger probe_image_burst for 1-2 images or when message has substantial text', () => {
    const tracker = new ProbeTrackerService({ windowMs: 30_000, now: () => 1_000 });
    tracker.recordProbe(createMockMessage({ id: 'p-1', content: '?', channelId: 'ch-1' }));

    expect(
      tracker.recordImageActivity(
        createMockMessage({ id: 'img-1', content: '', channelId: 'ch-1' }),
        2,
      ),
    ).toBeNull();

    expect(
      tracker.recordImageActivity(
        createMockMessage({
          id: 'img-2',
          content: 'Here are some photos from our team meetup today!',
          channelId: 'ch-1',
        }),
        3,
      ),
    ).toBeNull();
  });

  it('detects cross-channel probe and image activity while avoiding single-image false positives', () => {
    let now = 1_000;
    const tracker = new ProbeTrackerService({ windowMs: 30_000, now: () => now });

    tracker.recordProbe(createMockMessage({ id: 'p-1', content: '?', channelId: 'ch-1' }));
    now += 1_000;

    // Single ? in ch-1 + single image in ch-2 should not trigger
    expect(
      tracker.recordImageActivity(
        createMockMessage({ id: 'img-1', content: '', channelId: 'ch-2' }),
        1,
      ),
    ).toBeNull();

    // Second image or second channel triggers cross_channel_probe_images
    now += 1_000;
    const match = tracker.recordImageActivity(
      createMockMessage({ id: 'img-2', content: '', channelId: 'ch-2' }),
      1,
    );

    expect(match).toEqual({
      pattern: 'cross_channel_probe_images',
      probeCount: 1,
      imageCount: 2,
      distinctChannels: 2,
      probeMessageIds: ['p-1'],
    });
  });

  it('detects cross-channel image spam across 3+ channels even without a probe', () => {
    let now = 1_000;
    const tracker = new ProbeTrackerService({ windowMs: 30_000, now: () => now });

    expect(
      tracker.recordImageActivity(createMockMessage({ id: 'i-1', channelId: 'ch-1' }), 1),
    ).toBeNull();
    now += 1_000;
    expect(
      tracker.recordImageActivity(createMockMessage({ id: 'i-2', channelId: 'ch-2' }), 1),
    ).toBeNull();
    now += 1_000;

    const match = tracker.recordImageActivity(
      createMockMessage({ id: 'i-3', channelId: 'ch-3' }),
      1,
    );

    expect(match).toEqual({
      pattern: 'cross_channel_image_spam',
      probeCount: 0,
      imageCount: 3,
      distinctChannels: 3,
      probeMessageIds: [],
    });
  });

  it('bounds tracked users when maxTrackedUsers is exceeded', () => {
    let now = 1_000;
    const tracker = new ProbeTrackerService({
      windowMs: 30_000,
      maxTrackedUsers: 2,
      now: () => now,
    });

    tracker.recordProbe(
      createMockMessage({ id: 'p-1', content: '.', author: { id: 'u-1', username: 'u1' } }),
    );
    now += 10;
    tracker.recordProbe(
      createMockMessage({ id: 'p-2', content: '.', author: { id: 'u-2', username: 'u2' } }),
    );
    now += 10;
    tracker.recordProbe(
      createMockMessage({ id: 'p-3', content: '.', author: { id: 'u-3', username: 'u3' } }),
    );

    expect(tracker.getTrackedUserCount()).toBe(2);
    expect(tracker.getActiveProbes('guild-1', 'u-1')).toHaveLength(0);
    expect(tracker.getActiveProbes('guild-1', 'u-3')).toHaveLength(1);
  });
});
