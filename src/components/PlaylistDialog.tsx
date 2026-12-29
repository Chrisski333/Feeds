import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { UPost } from '../api/types';
import { getClient } from '../api/registry';
import { Icon } from '../icons/Icon';
import { errorMessage, toast } from '../state/ui';
import { ErrorBox, Loading, Modal } from './ui';

/** Adds a PeerTube video to the user's playlists or removes it (checkbox per playlist). */
export function PlaylistDialog({ post, onClose }: { post: UPost; onClose: () => void }) {
  const client = getClient(post.sourceId);
  const qc = useQueryClient();
  const lists = useQuery({ queryKey: ['lists', post.sourceId], queryFn: () => client.getLists() });
  const contained = useQuery({ queryKey: ['playlistsOf', post.sourceId, post.id], queryFn: () => client.getPlaylistsOf!(post) });
  const [busy, setBusy] = useState<string | null>(null);
  const [name, setName] = useState('');

  const toggle = async (id: string, label: string, inList: boolean) => {
    setBusy(id);
    try {
      await client.setInPlaylist!(id, post, inList);
      toast(inList ? `Zu „${label}“ hinzugefügt` : `Aus „${label}“ entfernt`, 'success');
      await contained.refetch();
      qc.invalidateQueries({ queryKey: ['lists', post.sourceId] });
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  const create = async () => {
    if (!name.trim()) return;
    setBusy('new');
    try {
      const list = await client.createList({ name: name.trim() });
      setName('');
      await lists.refetch();
      await toggle(list.id, list.name, true);
    } catch (e) {
      toast(errorMessage(e), 'error');
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal title="Playlists" size="sm" onClose={onClose}>
      <div className="modal-body">
        {(lists.isLoading || contained.isLoading) && <Loading />}
        {lists.error ? <ErrorBox error={lists.error} /> : null}
        {lists.data?.map((l) => {
          const checked = !!contained.data?.includes(l.id);
          return (
            <label key={l.id} className="row" style={{ padding: '8px 0', gap: 10, cursor: 'pointer' }}>
              <input type="checkbox" checked={checked} disabled={busy !== null || !contained.data} onChange={() => toggle(l.id, l.name, !checked)} />
              <span className="grow">{l.name}</span>
              {l.memberCount !== undefined && <span className="small muted">{l.memberCount} Videos</span>}
            </label>
          );
        })}
        <form
          className="row mt"
          onSubmit={(e) => {
            e.preventDefault();
            create();
          }}
        >
          <input className="input grow" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Neue Playlist (privat)" aria-label="Name der neuen Playlist" />
          <button className="btn outline" disabled={!name.trim() || busy !== null}>
            <Icon name="plus" size={16} /> Anlegen
          </button>
        </form>
      </div>
    </Modal>
  );
}
