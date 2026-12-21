import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { native, type UpdateStatus } from '../lib/native';
import { useSettings } from '../state/settings';
import { Icon } from '../icons/Icon';

/** Most recently reported update state (for the notice and the settings). */
export const useUpdateStatus = create<{ status: UpdateStatus; dismissed?: string; set: (s: UpdateStatus) => void; dismiss: (v?: string) => void }>()((set) => ({
  status: { state: 'idle' },
  set: (status) => set({ status }),
  dismiss: (v) => set({ dismissed: v }),
}));

const SIX_HOURS = 6 * 60 * 60 * 1000;

/** Listens to the app shell and checks automatically (after start and every 6 hours). */
export function useUpdateChecks() {
  const auto = useSettings((s) => s.autoUpdate);
  const set = useUpdateStatus((s) => s.set);
  useEffect(() => {
    const u = native?.updates;
    if (!u) return;
    u.status().then(set).catch(() => undefined);
    return u.onStatus(set);
  }, [set]);
  useEffect(() => {
    const u = native?.updates;
    if (!u || !auto) return;
    const first = setTimeout(() => u.check(false).catch(() => undefined), 20_000);
    const every = setInterval(() => u.check(false).catch(() => undefined), SIX_HOURS);
    return () => {
      clearTimeout(first);
      clearInterval(every);
    };
  }, [auto]);
}

/** Notice at the bottom left as soon as a new version is available. */
export function UpdateNotice() {
  useUpdateChecks();
  const { status, dismissed, dismiss } = useUpdateStatus();
  const [busy, setBusy] = useState(false);
  const u = native?.updates;
  if (!u) return null;
  const show = (status.state === 'available' && dismissed !== status.version) || status.state === 'downloading' || status.state === 'downloaded';
  if (!show) return null;
  return (
    <div className="update-notice" role="status">
      <Icon name="download" size={20} />
      <div className="grow">
        {status.state === 'available' && (
          <>
            <strong>AUTEVICO Mediaverse Feeds {status.version} ist da.</strong>
            <div className="small muted">{status.canInstall ? 'Wird heruntergeladen und beim Neustart installiert.' : 'Lade die neue Version herunter und ersetze damit die App.'}</div>
          </>
        )}
        {status.state === 'downloading' && (
          <>
            <strong>Update wird geladen … {status.percent ?? 0} %</strong>
            <div className="update-progress">
              <span style={{ width: `${status.percent ?? 0}%` }} />
            </div>
          </>
        )}
        {status.state === 'downloaded' && <strong>Version {status.version} ist bereit.</strong>}
      </div>
      {status.state === 'available' && (
        <>
          <button
            className="btn sm primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              await u.download().finally(() => setBusy(false));
            }}
          >
            {status.canInstall ? 'Aktualisieren' : 'Herunterladen'}
          </button>
          <button className="icon-btn sm" onClick={() => dismiss(status.version)} aria-label="Später">
            <Icon name="close" size={16} />
          </button>
        </>
      )}
      {status.state === 'downloaded' && (
        <button className="btn sm primary" onClick={() => u.install()}>
          Neu starten
        </button>
      )}
    </div>
  );
}
