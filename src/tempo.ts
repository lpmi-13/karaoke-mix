import { MATCH_THRESHOLDS, type MatchBand, type Song } from "./data";

/** Fewest taps that give a reading. Three gaps is the least a median can say anything about. */
export const MIN_TAPS = 4;
/** A gap this long ends the count; the next tap starts a new one. */
export const PAUSE_MS = 3_000;
/** Only recent taps count, so a shaky start fades out as the person settles in. */
export const TAP_WINDOW = 24;

/** Faster than anyone taps a beat: a finger bounce, or two thumbs landing together. */
const BOUNCE_MS = 180;
/** A tap that arrives before this share of a beat has passed is an extra, not the next beat. */
const EARLIEST_NEXT_BEAT = 0.6;

/** Typical spread between one person's taps, as a share of the beat. */
const TYPICAL_SPREAD = 0.04;
/** How many taps' worth of evidence that typical spread counts for. */
const TYPICAL_SPREAD_WEIGHT = 4;

export type TempoReading = {
  bpm: number;
  /** About 95% of readings land within this many BPM of the tempo being tapped. */
  margin: number;
  /** Taps that counted towards the reading. */
  taps: number;
};

/** A tap placed against the steady beat. */
export type PlacedTap = {
  time: number;
  /** Which beat it belongs to, from 0. Missed beats leave gaps. */
  beat: number;
  /** How far off that beat it landed, as a share of a beat. Positive is late. */
  offset: number;
};

export type TempoRange = { min: number; max: number };

export type BeatCount = { multiplier: 0.5 | 1 | 2; label: string; bpm: number };

/** A tapped tempo standing in for a starting song. */
export type TappedBeat = {
  kind: "tapped";
  id: string;
  /** The tempo to match, after any half- or double-time adjustment. */
  bpm: number;
  margin: number;
  /** The tempo exactly as tapped. */
  reading: TempoReading;
};

/** A reading just past the slowest or fastest song can still match it. */
const EDGE_ALLOWANCE = MATCH_THRESHOLDS.close / 100;

const BEAT_COUNTS: Omit<BeatCount, "bpm">[] = [
  { multiplier: 0.5, label: "Half time" },
  { multiplier: 1, label: "As tapped" },
  { multiplier: 2, label: "Double time" },
];

function median(values: number[]): number {
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Adds a tap (in milliseconds) to the current count, or starts a new count after a pause. */
export function addTap(taps: number[], time: number): number[] {
  const last = taps[taps.length - 1];
  if (last === undefined || time - last > PAUSE_MS) return [time];
  if (time - last < BOUNCE_MS) return taps;
  return [...taps, time].slice(-TAP_WINDOW);
}

/**
 * Finds the steady beat behind a run of uneven taps.
 *
 * 1. The median gap gives a first guess at the beat that one bad gap can't move.
 * 2. That guess numbers the taps. A missed beat leaves a gap in the numbering and
 *    an extra tap is left out, so neither one shifts the taps that follow.
 * 3. The beat length is the slope of the line through (beat number, tap time),
 *    taken as the median slope over every pair of taps (Theil–Sen). Every tap
 *    contributes, unlike averaging the gaps, where everything between the first
 *    and last tap cancels out. And a few badly placed taps can't drag it away,
 *    unlike a least-squares fit.
 */
export function readTempo(taps: number[]): (TempoReading & { placed: PlacedTap[] }) | null {
  if (taps.length < MIN_TAPS) return null;

  const roughBeat = median(taps.slice(1).map((time, index) => time - taps[index]));
  const counted = [{ beat: 0, time: taps[0] }];
  for (const time of taps.slice(1)) {
    const previous = counted[counted.length - 1];
    const elapsed = (time - previous.time) / roughBeat;
    if (elapsed < EARLIEST_NEXT_BEAT) continue;
    counted.push({ beat: previous.beat + Math.max(1, Math.round(elapsed)), time });
  }
  if (counted.length < 3) return null;

  const slopes: number[] = [];
  for (let later = 1; later < counted.length; later += 1) {
    for (let earlier = 0; earlier < later; earlier += 1) {
      slopes.push(
        (counted[later].time - counted[earlier].time) / (counted[later].beat - counted[earlier].beat),
      );
    }
  }
  const beatMs = median(slopes);
  const start = median(counted.map(({ beat, time }) => time - beat * beatMs));

  // How far the gaps stray from the beat, blended with a typical person's spread so
  // that four lucky taps don't claim to be exact.
  const gaps = counted.slice(1).map(({ beat, time }, index) => {
    const span = beat - counted[index].beat;
    return ((time - counted[index].time) / beatMs - span) / Math.sqrt(span);
  });
  const variance = (
    TYPICAL_SPREAD_WEIGHT * TYPICAL_SPREAD ** 2 + gaps.reduce((sum, gap) => sum + gap * gap, 0)
  ) / (TYPICAL_SPREAD_WEIGHT + gaps.length);
  const bpm = 60_000 / beatMs;

  return {
    bpm,
    margin: (2 * bpm * Math.sqrt(variance)) / Math.sqrt(counted[counted.length - 1].beat),
    taps: counted.length,
    placed: counted.map(({ beat, time }) => ({ time, beat, offset: (time - start) / beatMs - beat })),
  };
}

export function tempoRange(songs: Song[]): TempoRange {
  return songs.reduce(
    (range, { bpm }) => ({ min: Math.min(range.min, bpm), max: Math.max(range.max, bpm) }),
    { min: Infinity, max: -Infinity },
  );
}

/**
 * The ways of counting a tapped beat that land where the catalog has songs. People
 * and tempo detectors often disagree about which pulse is the beat, so a song tapped
 * at 82 may well be listed at 164.
 */
export function beatCounts(tappedBpm: number, range: TempoRange): BeatCount[] {
  return BEAT_COUNTS
    .map((count) => ({ ...count, bpm: tappedBpm * count.multiplier }))
    .filter(({ bpm }) => bpm * (1 + EDGE_ALLOWANCE) >= range.min && bpm * (1 - EDGE_ALLOWANCE) <= range.max);
}

/** Matches at the tapped tempo when it can, or at half or double time when the catalog doesn't go that slow or fast. */
export function preferredMultiplier(tappedBpm: number, range: TempoRange): BeatCount["multiplier"] {
  const counts = beatCounts(tappedBpm, range);
  return counts.length && !counts.some(({ multiplier }) => multiplier === 1) ? counts[0].multiplier : 1;
}

export function tappedBeat({ bpm, margin, taps }: TempoReading, multiplier: BeatCount["multiplier"]): TappedBeat {
  const matchedBpm = bpm * multiplier;
  return {
    kind: "tapped",
    id: `tapped-${matchedBpm.toFixed(1)}`,
    bpm: matchedBpm,
    margin: margin * multiplier,
    reading: { bpm, margin, taps },
  };
}

/** The margin as a share of the tempo, so it can be compared with the match bands. */
export function marginPercent({ bpm, margin }: Pick<TempoReading, "bpm" | "margin">): number {
  return (100 * margin) / bpm;
}

/** The narrowest match band that still allows for the uncertainty in the tapping. */
export function bandForReading(reading: Pick<TempoReading, "bpm" | "margin">): MatchBand {
  const percent = marginPercent(reading);
  if (percent <= MATCH_THRESHOLDS.exact) return "exact";
  return percent <= MATCH_THRESHOLDS.close ? "close" : "exploratory";
}
