import type { Account } from '../api/types';

/** Which Mastodon features the server software of an account actually offers */
const MASTODON = ['mastodon', 'hometown', 'glitch'];

export function hasScheduledPosts(a: Pick<Account, 'protocol' | 'software'>) {
  return a.protocol === 'activitypub' && [...MASTODON, 'pleroma', 'akkoma'].includes(a.software);
}

export function hasNotificationRequests(a: Pick<Account, 'protocol' | 'software'>) {
  return a.protocol === 'activitypub' && MASTODON.includes(a.software);
}

export function hasDomainBlocks(a: Pick<Account, 'protocol' | 'software'>) {
  return a.protocol === 'activitypub' && [...MASTODON, 'pleroma', 'akkoma', 'pixelfed', 'sharkey', 'iceshrimp'].includes(a.software);
}
