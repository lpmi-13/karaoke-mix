import { expect, test } from "@playwright/test";
import { getMatches, type Song } from "../src/data";
import {
  PAUSE_MS,
  TAP_WINDOW,
  addTap,
  bandForReading,
  beatCounts,
  preferredMultiplier,
  readTempo,
} from "../src/tempo";

// How far each tap lands from the beat, in milliseconds.
const WOBBLE = [0, 22, -18, 30, -9, 14, -25, 8, 26, -12, -20, 16, 5, -28, 11, 19];

function tapsAt(bpm: number, count = WOBBLE.length): number[] {
  return Array.from({ length: count }, (_, index) =>
    1_000 + (index * 60_000) / bpm + WOBBLE[index % WOBBLE.length]);
}

function percentOff(taps: number[], bpm: number): number {
  return Math.abs((100 * (readTempo(taps)!.bpm - bpm)) / bpm);
}

for (const bpm of [62, 82.4, 103, 128, 174]) {
  test(`finds ${bpm} BPM behind uneven taps`, () => {
    expect(percentOff(tapsAt(bpm), bpm)).toBeLessThan(0.5);
  });
}

test("needs four taps for a reading", () => {
  expect(readTempo(tapsAt(103, 3))).toBeNull();
  expect(readTempo(tapsAt(103, 4))).not.toBeNull();
});

test("isn't thrown by missed beats, extra taps, or one badly placed tap", () => {
  const taps = tapsAt(103);
  const missed = taps.filter((_, index) => index !== 5 && index !== 10);
  const extra = [...taps, taps[7] + 260].sort((left, right) => left - right);
  const lateFinish = [...taps.slice(0, -1), taps[taps.length - 1] + 170];

  expect(percentOff(missed, 103)).toBeLessThan(0.5);
  expect(percentOff(extra, 103)).toBeLessThan(0.5);
  expect(percentOff(lateFinish, 103)).toBeLessThan(0.7);

  // The missed beats show as gaps in the numbering rather than shifting later taps.
  expect(readTempo(missed)!.placed.map(({ beat }) => beat)).toEqual([0, 1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 13, 14, 15]);
  expect(readTempo(extra)!.taps).toBe(taps.length);
});

test("narrows its margin with more taps but never claims to be exact", () => {
  const margins = [4, 8, 16].map((count) => readTempo(tapsAt(103, count))!.margin);
  expect(margins[1]).toBeLessThan(margins[0]);
  expect(margins[2]).toBeLessThan(margins[1]);

  const perfect = Array.from({ length: 8 }, (_, index) => index * 500);
  expect(readTempo(perfect)!.bpm).toBeCloseTo(120);
  expect(readTempo(perfect)!.margin).toBeGreaterThan(0.5);
});

test("ignores bounces, starts again after a pause, and keeps only recent taps", () => {
  expect(addTap([1_000], 1_060)).toEqual([1_000]);
  expect(addTap([1_000, 1_500], 2_000)).toEqual([1_000, 1_500, 2_000]);
  expect(addTap([1_000, 1_500], 1_501 + PAUSE_MS)).toEqual([1_501 + PAUSE_MS]);

  const many = Array.from({ length: TAP_WINDOW + 6 }, (_, index) => index * 500).reduce(addTap, [] as number[]);
  expect(many).toHaveLength(TAP_WINDOW);
  expect(many[0]).toBe(6 * 500);
});

test("counts in half or double time to reach the catalog", () => {
  const range = { min: 62, max: 191.4 };
  expect(preferredMultiplier(103, range)).toBe(1);
  expect(preferredMultiplier(51, range)).toBe(2);
  expect(preferredMultiplier(240, range)).toBe(0.5);
  expect(beatCounts(82.4, range).map(({ label }) => label)).toEqual(["As tapped", "Double time"]);
  // A hair past either end is still close enough to match the songs there.
  expect(preferredMultiplier(61.5, range)).toBe(1);
  expect(beatCounts(96, range).map(({ label }) => label)).toContain("Double time");
  expect(beatCounts(103, range).map(({ label }) => label)).toEqual(["As tapped"]);
});

test("picks the narrowest band that allows for the margin", () => {
  expect(bandForReading({ bpm: 100, margin: 0.4 })).toBe("exact");
  expect(bandForReading({ bpm: 100, margin: 1.8 })).toBe("close");
  expect(bandForReading({ bpm: 100, margin: 4 })).toBe("exploratory");
});

test("ranks songs the taps can't tell apart by familiarity", () => {
  const song = (id: string, bpm: number, listenerRank: number): Song =>
    ({ id, title: id, artist: "Artist", genres: [], bpm, tempoQuality: 0.95, listenerRank });
  const songs = [song("closest", 100, 900), song("familiar", 101, 5), song("outside", 103, 1)];
  const order = (uncertainty?: number) =>
    getMatches(songs, { id: "tapped", bpm: 100 }, "exploratory", uncertainty).map((match) => match.song.id);

  expect(order()).toEqual(["closest", "familiar", "outside"]);
  expect(order(1.5)).toEqual(["familiar", "closest", "outside"]);
});
