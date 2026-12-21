import { create } from 'zustand';

export interface PlayerTrack {
  url: string;
  title: string;
  subtitle?: string;
  artwork?: string;
  link?: string;
}

interface PlayerStore {
  track: PlayerTrack | null;
  playing: boolean;
  play: (t: PlayerTrack) => void;
  setPlaying: (p: boolean) => void;
  stop: () => void;
  /** Playback position per URL (resume podcasts) */
  positions: Record<string, number>;
  savePosition: (url: string, sec: number) => void;
}

export const usePlayer = create<PlayerStore>()((set) => ({
  track: null,
  playing: false,
  play: (t) => set({ track: t, playing: true }),
  setPlaying: (p) => set({ playing: p }),
  stop: () => set({ track: null, playing: false }),
  positions: JSON.parse(localStorage.getItem('amf.player.positions') ?? '{}'),
  savePosition: (url, sec) =>
    set((s) => {
      const positions = { ...s.positions, [url]: sec };
      try {
        localStorage.setItem('amf.player.positions', JSON.stringify(positions));
      } catch {
        /* storage full */
      }
      return { positions };
    }),
}));
