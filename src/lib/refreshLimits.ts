import { fetchInstanceLimits } from '../api/mastodon';
import { apiFamily, dropClient } from '../api/registry';
import { useAccounts } from '../state/accounts';

/**
 * Queries server capabilities again at start (e.g. after an upgrade to
 * Mastodon 5.0) so new features become available without signing in again.
 */
export async function refreshInstanceLimits() {
  const { accounts, update } = useAccounts.getState();
  await Promise.all(
    accounts
      .filter((a) => apiFamily(a) === 'mastodon' && a.activitypub?.instance)
      .map(async (a) => {
        try {
          const limits = await fetchInstanceLimits(a.activitypub!.instance);
          if (JSON.stringify(limits) === JSON.stringify(a.limits)) return;
          update(a.id, { limits: { ...a.limits, ...limits } });
          dropClient(a.id);
        } catch {
          /* server unreachable – try again on the next start */
        }
      }),
  );
}
