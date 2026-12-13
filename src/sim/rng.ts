/**
 * Pure deterministic 32-bit seeded PRNG (Mulberry32).
 * Zero wall-clock or Math.random() dependencies; state is a plain uint32 integer
 * so StrategicState snapshots can serialize and restore exact RNG sequences.
 */

export const DEFAULT_RNG_SEED = 0x54494d45; // "TIME" in ASCII hex

export function normalizeSeed(seed: number): number {
  const normalized = seed >>> 0;
  return normalized === 0 ? DEFAULT_RNG_SEED : normalized;
}

export function stepRng(state: number): { value: number; nextState: number } {
  const nextState = (state + 0x6d2b79f5) >>> 0;
  let t = nextState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, nextState };
}

/**
 * Spatial-temporal deterministic seed hash `(baseSeed, turn, scopeKey)` so
 * timeline edits in one theater never shift RNG rolls on unrelated nodes/turns.
 */
export function hashSpatialTemporalSeed(
  baseSeed: number,
  turn: number,
  scopeKey: string,
): number {
  let h = (normalizeSeed(baseSeed) ^ Math.imul(turn, 0x9e3779b1)) >>> 0;
  for (let i = 0; i < scopeKey.length; i += 1) {
    h ^= scopeKey.charCodeAt(i);
    h = Math.imul(h, 0x85ebca6b) >>> 0;
    h ^= h >>> 13;
  }
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  return normalizeSeed(h);
}

export class SeededRng {
  private state: number;

  constructor(seed: number = DEFAULT_RNG_SEED) {
    this.state = normalizeSeed(seed);
  }

  public getState(): number {
    return this.state;
  }

  public setState(state: number): void {
    this.state = normalizeSeed(state);
  }

  /** Returns deterministic float in [0, 1). */
  public nextFloat(): number {
    const { value, nextState } = stepRng(this.state);
    this.state = nextState;
    return value;
  }

  /** Returns deterministic integer in [minInclusive, maxInclusive]. */
  public nextInt(minInclusive: number, maxInclusive: number): number {
    if (maxInclusive < minInclusive) {
      throw new Error(`Invalid nextInt bounds: [${minInclusive}, ${maxInclusive}]`);
    }
    const span = maxInclusive - minInclusive + 1;
    return minInclusive + Math.floor(this.nextFloat() * span);
  }
}
