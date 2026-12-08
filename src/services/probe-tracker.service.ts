import type { Message } from 'discord.js';
import type { BehaviorMatch, BehaviorPattern } from '../shared/types/index.js';

const PROBE_CONTENT_REGEX = /^[.,!?~\-_*`'"|/\\:;]+$/;
const MAX_PROBE_LENGTH = 5;
const SUBSTANTIAL_TEXT_LENGTH = 20;

export interface ProbeRecord {
  messageId: string;
  channelId: string;
  timestamp: number;
  message: Message;
}

interface ImageActivityRecord {
  messageId: string;
  channelId: string;
  imageCount: number;
  hasSubstantialText: boolean;
  timestamp: number;
}

interface UserBehaviorState {
  probes: ProbeRecord[];
  images: ImageActivityRecord[];
  lastSeenAt: number;
}

export interface ProbeTrackerOptions {
  windowMs?: number;
  burstImageThreshold?: number;
  crossChannelThreshold?: number;
  crossChannelImageOnlyThreshold?: number;
  maxTrackedUsers?: number;
  now?: () => number;
}

export function isProbeMessage(
  message: Pick<Message, 'content' | 'attachments' | 'embeds'>,
): boolean {
  if (message.attachments.size > 0 || message.embeds.length > 0) {
    return false;
  }

  const trimmed = (message.content ?? '').trim();
  if (trimmed.length === 0 || trimmed.length > MAX_PROBE_LENGTH) {
    return false;
  }

  return PROBE_CONTENT_REGEX.test(trimmed);
}

export class ProbeTrackerService {
  private readonly windowMs: number;
  private readonly burstImageThreshold: number;
  private readonly crossChannelThreshold: number;
  private readonly crossChannelImageOnlyThreshold: number;
  private readonly maxTrackedUsers: number;
  private readonly now: () => number;
  private readonly states = new Map<string, UserBehaviorState>();

  constructor(options: ProbeTrackerOptions = {}) {
    this.windowMs = options.windowMs ?? 30_000;
    this.burstImageThreshold = options.burstImageThreshold ?? 3;
    this.crossChannelThreshold = options.crossChannelThreshold ?? 2;
    this.crossChannelImageOnlyThreshold = options.crossChannelImageOnlyThreshold ?? 3;
    this.maxTrackedUsers = options.maxTrackedUsers ?? 5_000;
    this.now = options.now ?? (() => Date.now());
  }

  recordProbe(message: Message): boolean {
    if (!message.guildId || !isProbeMessage(message)) {
      return false;
    }

    const currentTime = this.now();
    const state = this.getOrCreateState(message.guildId, message.author.id, currentTime);

    const existing = state.probes.find((probe) => probe.messageId === message.id);
    if (!existing) {
      state.probes.push({
        messageId: message.id,
        channelId: message.channel.id,
        timestamp: currentTime,
        message,
      });
    }
    state.lastSeenAt = currentTime;
    return true;
  }

  getActiveProbes(guildId: string, userId: string): ProbeRecord[] {
    const key = this.buildKey(guildId, userId);
    const state = this.states.get(key);
    if (!state) return [];

    this.pruneState(key, state, this.now());
    return [...state.probes];
  }

  consumeProbes(guildId: string, userId: string): ProbeRecord[] {
    const key = this.buildKey(guildId, userId);
    const state = this.states.get(key);
    if (!state) return [];

    this.pruneState(key, state, this.now());
    const probes = [...state.probes];
    state.probes = [];
    if (state.images.length === 0) {
      this.states.delete(key);
    }
    return probes;
  }

  recordImageActivity(message: Message, imageCount: number): BehaviorMatch | null {
    if (!message.guildId || imageCount <= 0) {
      return null;
    }

    const currentTime = this.now();
    const state = this.getOrCreateState(message.guildId, message.author.id, currentTime);
    const trimmedContent = (message.content ?? '').trim();
    const hasSubstantialText = trimmedContent.length > SUBSTANTIAL_TEXT_LENGTH;

    const existing = state.images.find((entry) => entry.messageId === message.id);
    if (existing) {
      existing.imageCount = imageCount;
      existing.hasSubstantialText = hasSubstantialText;
      existing.timestamp = currentTime;
    } else {
      state.images.push({
        messageId: message.id,
        channelId: message.channel.id,
        imageCount,
        hasSubstantialText,
        timestamp: currentTime,
      });
    }
    state.lastSeenAt = currentTime;

    return this.evaluateBehavior(state);
  }

  clearUser(guildId: string, userId: string): void {
    this.states.delete(this.buildKey(guildId, userId));
  }

  getTrackedUserCount(): number {
    return this.states.size;
  }

  private evaluateBehavior(state: UserBehaviorState): BehaviorMatch | null {
    const probeChannels = new Set(state.probes.map((probe) => probe.channelId));
    const imageChannels = new Set(state.images.map((entry) => entry.channelId));
    const allChannels = new Set([...probeChannels, ...imageChannels]);
    const totalImages = state.images.reduce((sum, entry) => sum + entry.imageCount, 0);
    const probeMessageIds = state.probes.map((probe) => probe.messageId);

    const buildMatch = (pattern: BehaviorPattern): BehaviorMatch => ({
      pattern,
      probeCount: state.probes.length,
      imageCount: totalImages,
      distinctChannels: allChannels.size,
      probeMessageIds,
    });

    if (imageChannels.size >= this.crossChannelImageOnlyThreshold) {
      return buildMatch('cross_channel_image_spam');
    }

    if (
      state.probes.length > 0 &&
      allChannels.size >= this.crossChannelThreshold &&
      (probeChannels.size >= 2 || imageChannels.size >= 2 || totalImages >= 2)
    ) {
      return buildMatch('cross_channel_probe_images');
    }

    const lowTextImages = state.images
      .filter((entry) => !entry.hasSubstantialText)
      .reduce((sum, entry) => sum + entry.imageCount, 0);
    if (state.probes.length > 0 && lowTextImages >= this.burstImageThreshold) {
      return buildMatch('probe_image_burst');
    }

    return null;
  }

  private getOrCreateState(guildId: string, userId: string, currentTime: number): UserBehaviorState {
    const key = this.buildKey(guildId, userId);
    const existing = this.states.get(key);
    if (existing) {
      this.pruneState(key, existing, currentTime);
      // Refresh insertion order for LRU-like eviction when bounded
      this.states.delete(key);
      this.states.set(key, existing);
      return existing;
    }

    if (this.states.size >= this.maxTrackedUsers) {
      this.evictOldest(currentTime);
    }

    const created: UserBehaviorState = {
      probes: [],
      images: [],
      lastSeenAt: currentTime,
    };
    this.states.set(key, created);
    return created;
  }

  private pruneState(key: string, state: UserBehaviorState, currentTime: number): void {
    const cutoff = currentTime - this.windowMs;
    state.probes = state.probes.filter((probe) => probe.timestamp > cutoff);
    state.images = state.images.filter((entry) => entry.timestamp > cutoff);
    if (state.probes.length === 0 && state.images.length === 0) {
      this.states.delete(key);
    }
  }

  private evictOldest(currentTime: number): void {
    const cutoff = currentTime - this.windowMs;
    for (const [key, state] of this.states) {
      if (state.lastSeenAt <= cutoff) {
        this.states.delete(key);
      }
    }

    while (this.states.size >= this.maxTrackedUsers) {
      const oldestKey = this.states.keys().next().value;
      if (!oldestKey) break;
      this.states.delete(oldestKey);
    }
  }

  private buildKey(guildId: string, userId: string): string {
    return `${guildId}:${userId}`;
  }
}
