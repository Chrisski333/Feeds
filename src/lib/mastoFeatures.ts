import type { Account } from '../api/types';

/**
 * Which features the server software of an account actually offers (Mastodon
 * family; PeerTube has its own scheduled videos and server blocklist).
 */
const MASTODON = ['mastodon', 'hometown', 'glitch'];

export function hasScheduledPosts(a: Pick<Account, 'protocol' | 'software'>) {
  return a.protocol === 'activitypub' && [...MASTODON, 'pleroma', 'akkoma', 'peertube'].includes(a.software);
}

export function hasNotificationRequests(a: Pick<Account, 'protocol' | 'software'>) {
  return a.protocol === 'activitypub' && MASTODON.includes(a.software);
}

export function hasDomainBlocks(a: Pick<Account, 'protocol' | 'software'>) {
  return a.protocol === 'activitypub' && [...MASTODON, 'pleroma', 'akkoma', 'pixelfed', 'sharkey', 'iceshrimp', 'peertube'].includes(a.software);
}
