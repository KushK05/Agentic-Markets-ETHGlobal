/** What the officer remembers between cycles (`agents/data/officer-<ACCOUNT>.json`, gitignored). */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PriceSample } from "./types.js";

export type OfficerState = {
  /** Unix seconds of the last cycle that ran (not skipped). */
  lastCycleAt?: number;
  /** Highest audit seq already turned into signals. */
  lastEventSeq: number;
  /** Seller slabs at the last cycle (lower-case address -> slab). */
  sellerSlabs: Record<string, string>;
  /** Paid price samples, newest last (at most `MAX_SAMPLES`). */
  priceSamples: PriceSample[];
};

export const MAX_SAMPLES = 50;

export const emptyState = (): OfficerState => ({ lastEventSeq: 0, sellerSlabs: {}, priceSamples: [] });

export interface StateStore {
  load(): OfficerState;
  save(s: OfficerState): void;
}

export function fileState(file: string): StateStore {
  return {
    load: () => (existsSync(file) ? { ...emptyState(), ...(JSON.parse(readFileSync(file, "utf8")) as Partial<OfficerState>) } : emptyState()),
    save: (s) => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ ...s, priceSamples: s.priceSamples.slice(-MAX_SAMPLES) }, null, 2));
    },
  };
}

export function memoryState(initial: OfficerState = emptyState()): StateStore & { current: OfficerState } {
  const store = {
    current: initial,
    load: () => structuredClone(store.current),
    save: (s: OfficerState) => {
      store.current = structuredClone(s);
    },
  };
  return store;
}
