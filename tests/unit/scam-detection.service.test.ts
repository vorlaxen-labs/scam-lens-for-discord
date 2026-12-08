import { describe, expect, it } from 'vitest';
import {
  computeTrustScore,
  shouldApplyQuarantineTimeout,
  shouldApplyTimeout,
  shouldAutoBan,
} from '../../src/services/scam-detection.service.js';

describe('ScamDetectionService moderation policy', () => {
  it('does not auto-ban on global domain match alone', () => {
    expect(
      shouldAutoBan(
        [{ domain: 'login.evil.com', blockedDomain: 'evil.com', source: 'global' }],
        [],
        3,
      ),
    ).toBe(false);
  });

  it('auto-bans on guild domain match', () => {
    expect(
      shouldAutoBan(
        [{ domain: 'login.evil.com', blockedDomain: 'evil.com', source: 'guild' }],
        [],
        3,
      ),
    ).toBe(true);
  });

  it('auto-bans on dual signal even with global domain', () => {
    expect(
      shouldAutoBan(
        [{ domain: 'login.evil.com', blockedDomain: 'evil.com', source: 'global' }],
        [{ hash: 'abc', matchedHash: 'abd', hammingDistance: 7, label: null, hashSource: 'seed' }],
        3,
      ),
    ).toBe(true);
  });

  it('auto-bans on strict pHash match', () => {
    expect(
      shouldAutoBan(
        [],
        [{ hash: 'abc', matchedHash: 'abd', hammingDistance: 2, label: null, hashSource: 'seed' }],
        3,
      ),
    ).toBe(true);
  });

  it('does not auto-ban on fuzzy pHash alone', () => {
    expect(
      shouldAutoBan(
        [],
        [{ hash: 'abc', matchedHash: 'xyz', hammingDistance: 7, label: null, hashSource: 'seed' }],
        3,
      ),
    ).toBe(false);
  });

  it('skips timeout when a ban will be issued', () => {
    expect(shouldApplyTimeout(true, true)).toBe(false);
  });

  it('applies quarantine timeout on behavior detections in ban mode without auto-banning', () => {
    expect(shouldApplyQuarantineTimeout(false, false, 0, true)).toBe(true);
    expect(shouldApplyQuarantineTimeout(false, false, 1, true)).toBe(false);
    expect(shouldApplyQuarantineTimeout(false, false, 2, true)).toBe(false);
    expect(shouldApplyQuarantineTimeout(true, false, 2, true)).toBe(true);
    expect(shouldApplyQuarantineTimeout(false, true, 0, true)).toBe(false);
  });

  it('boosts fuzzy image trust score when preceded by a probe', () => {
    const fuzzy = [{ hash: 'abc', matchedHash: 'xyz', hammingDistance: 7, label: null, hashSource: 'seed' }];
    expect(computeTrustScore([], fuzzy, 3, [], false)).toBe(44);
    expect(computeTrustScore([], fuzzy, 3, [], true)).toBe(59);
    expect(
      computeTrustScore([], [], 3, [
        {
          pattern: 'probe_image_burst',
          probeCount: 1,
          imageCount: 4,
          distinctChannels: 1,
          probeMessageIds: ['p-1'],
        },
      ]),
    ).toBe(75);
  });

  it('computes trust scores by signal type', () => {
    expect(
      computeTrustScore(
        [{ domain: 'x.evil.com', blockedDomain: 'evil.com', source: 'global' }],
        [],
        3,
      ),
    ).toBe(60);
    expect(
      computeTrustScore(
        [{ domain: 'x.evil.com', blockedDomain: 'evil.com', source: 'guild' }],
        [],
        3,
      ),
    ).toBe(90);
    expect(
      computeTrustScore(
        [{ domain: 'x.evil.com', blockedDomain: 'evil.com', source: 'global' }],
        [{ hash: 'abc', matchedHash: 'abd', hammingDistance: 0, label: null, hashSource: 'seed' }],
        3,
      ),
    ).toBe(95);
  });
});
