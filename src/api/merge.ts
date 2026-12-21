import type { Page, UPost } from './types';
import { errorMessage } from '../state/ui';

export interface MergeSource {
  key: string;
  fetch: (cursor?: string) => Promise<Page<UPost>>;
  /** Account feed behind the source (to sync the reading position with the server). */
  account?: { accountId: string; feedId: string };
}

interface SourceState {
  src: MergeSource;
  buffer: UPost[];
  cursor?: string;
  done: boolean;
  error?: string;
  started: boolean;
}

export interface MergeOptions {
  dedupe?: boolean;
  filter?: (p: UPost) => boolean;
}

/**
 * Merges several paginated feeds (accounts, lists, RSS) chronologically.
 * K-way merge: a post is only emitted once every still-active source has at
 * least one buffered post – this keeps the order correct across page
 * boundaries.
 */
export class MergedFeed {
  private states: SourceState[];
  private seen = new Set<string>();
  private loading: Promise<UPost[]> | null = null;

  constructor(
    sources: MergeSource[],
    private opts: MergeOptions = {},
  ) {
    this.states = sources.map((src) => ({ src, buffer: [], done: false, started: false }));
  }

  get exhausted(): boolean {
    return this.states.every((s) => s.done && s.buffer.length === 0);
  }

  get errors(): { key: string; error: string }[] {
    return this.states.filter((s) => s.error).map((s) => ({ key: s.src.key, error: s.error! }));
  }

  /** Loads the next `count` posts in chronological order. */
  next(count = 25): Promise<UPost[]> {
    if (!this.loading) {
      this.loading = this.run(count).finally(() => {
        this.loading = null;
      });
    }
    return this.loading;
  }

  private async fill() {
    const need = this.states.filter((s) => !s.done && s.buffer.length === 0);
    await Promise.all(
      need.map(async (s) => {
        try {
          const requested = s.started ? s.cursor : undefined;
          const page = await s.src.fetch(requested);
          s.started = true;
          const items = this.opts.filter ? page.items.filter(this.opts.filter) : page.items;
          s.buffer.push(...items);
          s.cursor = page.cursor;
          // A source is exhausted when no cursor comes back, the page was empty
          // or the server returns the same cursor again (no progress)
          if (!page.cursor || page.items.length === 0 || (requested !== undefined && page.cursor === requested)) s.done = true;
        } catch (e) {
          s.error = errorMessage(e);
          s.done = true;
        }
      }),
    );
  }

  private async run(count: number): Promise<UPost[]> {
    const out: UPost[] = [];
    let guard = 0;
    while (out.length < count && guard++ < 200) {
      await this.fill();
      // Sources that could still deliver more but are empty → fill them again
      const pending = this.states.some((s) => !s.done && s.buffer.length === 0);
      if (pending) continue;
      let best: SourceState | undefined;
      let bestT = -Infinity;
      for (const s of this.states) {
        if (!s.buffer.length) continue;
        const t = Date.parse(s.buffer[0].sortAt) || 0;
        if (t > bestT) {
          bestT = t;
          best = s;
        }
      }
      if (!best) break; // everything exhausted
      const post = best.buffer.shift()!;
      if (this.opts.dedupe) {
        const k = post.repostedBy ? `${post.canonical}|rp|${post.repostedBy.handle}` : post.canonical;
        if (this.seen.has(k) || this.seen.has(post.canonical)) continue;
        this.seen.add(k);
        this.seen.add(post.canonical);
      }
      out.push(post);
    }
    return out;
  }
}
