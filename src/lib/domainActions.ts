import { getClient } from '../api/registry';
import { getSettings } from '../state/settings';
import { errorMessage, toast } from '../state/ui';
import { normalizeDomain } from './domains';

export function isDomainMuted(domain: string) {
  return getSettings().mutedDomains.includes(normalizeDomain(domain));
}

/** Mutes a server locally (only inside AUTEVICO Mediaverse Feeds) or shows it again */
export function toggleDomainMute(domain: string) {
  const d = normalizeDomain(domain);
  const s = getSettings();
  const muted = s.mutedDomains.includes(d);
  s.set({ mutedDomains: muted ? s.mutedDomains.filter((x) => x !== d) : [...s.mutedDomains, d] });
  toast(muted ? `${d} wird wieder angezeigt` : `${d} stummgeschaltet – Beiträge von dort werden ausgeblendet`, 'success');
}

/** Blocks a server on the server side through the account (Mastodon and others) */
export async function blockDomainVia(accountId: string, domain: string) {
  try {
    await getClient(accountId).blockDomain!(normalizeDomain(domain), true);
    toast(`${normalizeDomain(domain)} blockiert`, 'success');
  } catch (e) {
    toast(errorMessage(e), 'error');
  }
}

/** Server domain of an account, taken from the server address */
export function accountDomain(server: string) {
  return normalizeDomain(server);
}
