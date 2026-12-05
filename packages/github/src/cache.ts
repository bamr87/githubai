/**
 * The in-memory ETag cache (NFR6): a GET answered 200 with an ETag is kept, the next identical GET sends
 * `If-None-Match`, and GitHub's 304 (which costs no rate limit) is answered from here. Bounded and least
 * recently used first out; process memory only, never written anywhere (constitution I4).
 *
 * Keys are built by `cacheKey` from a SHA-256 digest of the token, never the token, so two users of one core
 * never see each other's cached answers.
 */
import type { CachedResponse, EtagCache } from "./types";

export const DEFAULT_CACHE_ENTRIES = 500;

export function createEtagCache(maxEntries: number = DEFAULT_CACHE_ENTRIES): EtagCache {
  const limit = Math.max(1, Math.floor(maxEntries));
  const entries = new Map<string, CachedResponse>();
  return {
    get(key) {
      const hit = entries.get(key);
      if (hit) {
        entries.delete(key);
        entries.set(key, hit);
      }
      return hit;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, value);
      while (entries.size > limit) {
        const oldest = entries.keys().next().value;
        if (oldest === undefined) break;
        entries.delete(oldest);
      }
    },
    clear() {
      entries.clear();
    },
    get size() {
      return entries.size;
    },
  };
}

/** The cache key of one GET: whose answer (token digest), in which media type, for which URL. */
export function cacheKey(tokenDigest: string, accept: string, url: string): string {
  return `${tokenDigest} ${accept} ${url}`;
}
