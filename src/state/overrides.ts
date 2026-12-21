import { create } from 'zustand';
import type { UPost } from '../api/types';

/**
 * Optimistic changes to posts (likes, reposts, bookmarks …).
 * Applied across all views without rewriting query caches.
 */
export interface PostOverride {
  viewer?: Partial<UPost['viewer']>;
  counts?: Partial<UPost['counts']>;
  deleted?: boolean;
  /** hidden locally (e.g. after "Show less like this") */
  hidden?: boolean;
  poll?: UPost['poll'];
  content?: UPost['content'];
  moderation?: UPost['moderation'];
}

interface OverrideStore {
  map: Record<string, PostOverride>;
  patch: (key: string, o: PostOverride) => void;
}

export const useOverrides = create<OverrideStore>()((set) => ({
  map: {},
  patch: (key, o) =>
    set((s) => {
      const prev = s.map[key] ?? {};
      return {
        map: {
          ...s.map,
          [key]: {
            ...prev,
            ...o,
            viewer: { ...prev.viewer, ...o.viewer },
            counts: { ...prev.counts, ...o.counts },
          },
        },
      };
    }),
}));

export function applyOverride(post: UPost, o: PostOverride | undefined): UPost {
  if (!o) return post;
  return {
    ...post,
    viewer: { ...post.viewer, ...o.viewer },
    counts: { ...post.counts, ...o.counts },
    poll: o.poll ?? post.poll,
    content: o.content ?? post.content,
    moderation: o.moderation ? { ...post.moderation, ...o.moderation } : post.moderation,
  };
}

export function usePost(post: UPost): UPost & { deleted?: boolean; hidden?: boolean } {
  const o = useOverrides((s) => s.map[post.key]);
  const p = applyOverride(post, o);
  return o?.deleted || o?.hidden ? { ...p, deleted: o.deleted, hidden: o.hidden } : p;
}
