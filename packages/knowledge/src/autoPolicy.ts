import type { KbContextSection } from '@voicechat/shared'

// SISL-1136: keep automatic delivery off until the paired replay passes.
export function kbAutoContextEnabled(): boolean {
  return false
}

// Document boosts and semantic labels alone cannot resolve a close race.
// Results may be interleaved by source or document, so check every rival.
export function strongLeader([top, ...others]: KbContextSection[]): boolean {
  return !!top && top.score >= 5 && top.matchTypes.length > 0 &&
    others.every(other => top.score - other.score >= 2)
}
