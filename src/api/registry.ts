import type { NetworkClient } from './client';
import type { Account } from './types';
import { AtprotoClient } from './atproto';
import { MastodonClient } from './mastodon';
import { MisskeyClient } from './misskey';
import { LemmyClient } from './lemmy';
import { PeerTubeClient } from './peertube';
import { SparkClient } from './spark';
import { SkylightClient } from './skylight';
import { NostrClient } from './nostr';
import { useAccounts } from '../state/accounts';

const clients = new Map<string, { client: NetworkClient; token: string }>();

function tokenOf(a: Account): string {
  if (a.protocol === 'nostr') return `${a.nostr?.secretKey ?? a.nostr?.pubkey}|${a.nostr?.relays.join(',')}|${a.nostr?.mediaServer ?? ''}`;
  return a.protocol === 'atproto' ? (a.atproto?.session.refreshJwt ?? '') : (a.activitypub?.accessToken ?? '');
}

/** API family: posts can only be answered within the same family. */
export type ApiFamily = 'bsky' | 'spark' | 'mastodon' | 'misskey' | 'lemmy' | 'peertube' | 'nostr';

export function apiFamily(a: Pick<Account, 'protocol' | 'software'>): ApiFamily {
  if (a.protocol === 'atproto') return a.software === 'spark' ? 'spark' : 'bsky';
  if (a.protocol === 'nostr') return 'nostr';
  if (a.software === 'misskey') return 'misskey';
  if (a.software === 'lemmy' || a.software === 'piefed') return 'lemmy';
  if (a.software === 'peertube') return 'peertube';
  return 'mastodon';
}

function create(account: Account): NetworkClient {
  switch (apiFamily(account)) {
    case 'spark':
      return new SparkClient(account);
    case 'bsky':
      return account.software === 'skylight' ? new SkylightClient(account) : new AtprotoClient(account);
    case 'misskey':
      return new MisskeyClient(account);
    case 'lemmy':
      return new LemmyClient(account);
    case 'peertube':
      return new PeerTubeClient(account);
    case 'nostr':
      return new NostrClient(account);
    default:
      return new MastodonClient(account);
  }
}

export function clientFor(account: Account): NetworkClient {
  const cached = clients.get(account.id);
  // The AT Protocol and PeerTube refresh tokens themselves – only recreate the client on a real new sign-in
  if (cached && (account.protocol === 'atproto' || account.software === 'peertube' || cached.token === tokenOf(account))) {
    return cached.client;
  }
  const client = create(account);
  clients.set(account.id, { client, token: tokenOf(account) });
  return client;
}

export function getClient(accountId: string): NetworkClient {
  const account = useAccounts.getState().accounts.find((a) => a.id === accountId);
  if (!account) throw new Error('Konto nicht gefunden – wurde es entfernt?');
  return clientFor(account);
}

export function dropClient(accountId: string) {
  clients.delete(accountId);
}

export function isMastodon(c: NetworkClient): c is MastodonClient {
  return c instanceof MastodonClient;
}

export function isAtproto(c: NetworkClient): c is AtprotoClient {
  return c instanceof AtprotoClient;
}

export function isMisskey(c: NetworkClient): c is MisskeyClient {
  return c instanceof MisskeyClient;
}

export function isNostr(c: NetworkClient): c is NostrClient {
  return c instanceof NostrClient;
}

/** Network name for display. */
export function networkLabel(a: Pick<Account, 'software' | 'protocol'>): string {
  const names: Record<string, string> = {
    bluesky: 'Bluesky',
    spark: 'Spark',
    skylight: 'Skylight',
    mastodon: 'Mastodon',
    glitch: 'Mastodon',
    hometown: 'Mastodon',
    pixelfed: 'Pixelfed',
    pleroma: 'Pleroma',
    akkoma: 'Akkoma',
    gotosocial: 'GoToSocial',
    friendica: 'Friendica',
    sharkey: 'Sharkey',
    iceshrimp: 'Iceshrimp',
    misskey: 'Misskey',
    lemmy: 'Lemmy',
    piefed: 'PieFed',
    peertube: 'PeerTube',
    nostr: 'Nostr',
  };
  return names[a.software] ?? (a.protocol === 'atproto' ? 'AT Protocol' : 'Fediverse');
}

/** Terms for "custom feeds" per network (Lemmy: communities). */
export function feedTerms(a: Pick<Account, 'protocol' | 'software'> | undefined) {
  const fam = a ? apiFamily(a) : 'bsky';
  if (fam === 'lemmy')
    return { plural: 'Communities', discover: 'Communities entdecken', search: 'Communities suchen (leer = beliebt)', popular: 'Beliebte Communities', count: 'Abonnenten', saved: 'abonniert', canSave: true };
  return {
    plural: 'Feeds',
    discover: 'Weitere Custom Feeds entdecken',
    search: 'Feeds suchen (leer = beliebt)',
    popular: 'Beliebte Feeds',
    count: 'Likes',
    saved: 'gespeichert',
    canSave: fam === 'bsky' || fam === 'spark',
  };
}

/** Does the account have searchable feeds/communities? */
export function hasFeedSearch(a: Account | undefined): boolean {
  if (!a) return false;
  const fam = apiFamily(a);
  return fam === 'bsky' || fam === 'spark' || fam === 'lemmy';
}
