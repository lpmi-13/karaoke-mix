import { useEffect, useRef, useState } from "react";
import { RotateCcw, Search } from "lucide-react";
import { MATCH_THRESHOLDS } from "./data";
import {
  MIN_TAPS,
  PAUSE_MS,
  addTap,
  marginPercent,
  preferredMultiplier,
  readTempo,
  tappedBeat,
  type PlacedTap,
  type TappedBeat,
  type TempoRange,
} from "./tempo";

/** Long enough not to talk over the tapping, short enough to feel like an answer. */
const ANNOUNCE_AFTER_MS = 1_000;

const STAFF_SLOTS = 12;
const STAFF_LINE_Y = 40;
/** A tap this share of a beat off the line sits at the edge of the staff. */
const STAFF_EDGE_OFFSET = 0.15;

function Note({ slot, offset = 0, open = false }: { slot: number; offset?: number; open?: boolean }) {
  const drift = Math.max(-1, Math.min(1, offset / STAFF_EDGE_OFFSET)) * 16;
  return (
    <g
      className={`tap-staff__note ${open ? "tap-staff__note--open" : ""}`}
      style={{ transform: `translate(${46 + slot * 30}px, ${STAFF_LINE_Y - drift}px)` }}
    >
      <ellipse rx="7.5" ry="5.5" transform="rotate(-22)" />
      <path d="M7 -2V-25" />
    </g>
  );
}

/**
 * One-line percussion staff. The line is the steady beat worked out so far and each
 * note is a tap: above the line is late, below is early.
 */
function TapStaff({ taps, placed }: { taps: number[]; placed: PlacedTap[] | null }) {
  const lastBeat = placed?.[placed.length - 1].beat ?? 0;
  const firstBeat = Math.max(0, lastBeat - STAFF_SLOTS + 1);

  return (
    <svg className="tap-staff" viewBox="0 0 400 68" aria-hidden="true">
      <path className="tap-staff__line" d={`M0 ${STAFF_LINE_Y}H400`} />
      <path className="tap-staff__clef" d={`M8 ${STAFF_LINE_Y - 11}v22M17 ${STAFF_LINE_Y - 11}v22`} />
      {placed
        ? placed
          .filter(({ beat }) => beat >= firstBeat)
          .map(({ time, beat, offset }) => <Note key={time} slot={beat - firstBeat} offset={offset} />)
        : Array.from({ length: Math.max(MIN_TAPS, taps.length) }, (_, slot) => (
          <Note key={taps[slot] ?? `open-${slot}`} slot={slot} open={slot >= taps.length} />
        ))}
    </svg>
  );
}

export function TapTempo({ range, onMatch }: { range: TempoRange; onMatch: (beat: TappedBeat) => void }) {
  const [taps, setTaps] = useState<number[]>([]);
  const [pressed, setPressed] = useState(false);
  const [paused, setPaused] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const padRef = useRef<HTMLButtonElement>(null);
  const lastPointerRef = useRef<{ id: number; time: number; tapsBefore: number[] } | null>(null);

  const reading = readTempo(taps);
  const multiplier = reading ? preferredMultiplier(reading.bpm, range) : 1;
  const beat = reading && tappedBeat(reading, multiplier);

  let headline = "Tap";
  let detail = "Click, touch or press space in time with the song.";
  if (reading) {
    headline = reading.bpm.toFixed(1);
    if (paused) detail = `Averaged from ${reading.taps} taps. Tap to start a new count.`;
    else if (marginPercent(reading) > MATCH_THRESHOLDS.close) {
      detail = `Give or take ${reading.margin.toFixed(1)} BPM. Keep going to narrow it.`;
    } else detail = `Give or take ${reading.margin.toFixed(1)} BPM. Steady enough to match.`;
  } else if (taps.length) {
    const remaining = Math.max(1, MIN_TAPS - taps.length);
    detail = `Keep going, ${remaining} more ${remaining === 1 ? "tap" : "taps"} for a reading.`;
  }

  const summary = reading
    ? `${reading.bpm.toFixed(1)} BPM, give or take ${reading.margin.toFixed(1)}, averaged from ${reading.taps} taps.`
    : detail;

  useEffect(() => {
    setPaused(false);
    if (!taps.length) return;
    const announceTimer = window.setTimeout(() => setAnnouncement(summary), ANNOUNCE_AFTER_MS);
    const pauseTimer = window.setTimeout(() => {
      // Too few taps to read: that count is over, so go back to the start.
      if (reading) setPaused(true);
      else setTaps([]);
    }, PAUSE_MS);
    return () => {
      window.clearTimeout(announceTimer);
      window.clearTimeout(pauseTimer);
    };
    // The summary and reading are both derived from the taps.
  }, [taps]);

  // Event timestamps record when the finger landed. Reading the clock here instead
  // would add however long the browser took to get round to running this code.
  const tap = (time: number) => setTaps((current) => addTap(current, time));

  const startOver = () => {
    setTaps([]);
    setAnnouncement("");
    padRef.current?.focus();
  };

  return (
    <section className="tap-tempo" id="tap-tempo" aria-labelledby="tap-tempo-heading">
      <h2 id="tap-tempo-heading">Or tap the beat in your head</h2>
      <button
        type="button"
        ref={padRef}
        className={`tap-pad ${pressed ? "tap-pad--pressed" : ""}`}
        aria-label="Tap the beat"
        aria-describedby="tap-tempo-hint tap-tempo-note"
        onPointerDown={(event) => {
          if (event.pointerType === "mouse" && event.button !== 0) return;
          lastPointerRef.current = { id: event.pointerId, time: event.nativeEvent.timeStamp, tapsBefore: taps };
          setPressed(true);
          tap(event.nativeEvent.timeStamp);
        }}
        onPointerUp={() => setPressed(false)}
        onPointerLeave={() => setPressed(false)}
        onPointerCancel={(event) => {
          // The touch turned out to be a scroll, so it was never a tap.
          setPressed(false);
          if (lastPointerRef.current?.id === event.pointerId) setTaps(lastPointerRef.current.tapsBefore);
        }}
        onKeyDown={(event) => {
          if (event.key !== " " && event.key !== "Enter") return;
          event.preventDefault();
          if (event.repeat) return;
          setPressed(true);
          tap(event.nativeEvent.timeStamp);
        }}
        onKeyUp={(event) => {
          // Firefox still sends a click for the space bar unless the key-up is cancelled too.
          if (event.key === " ") event.preventDefault();
          setPressed(false);
        }}
        onBlur={() => setPressed(false)}
        onClick={(event) => {
          // Screen readers and voice control send a click without a pointer or key press.
          const time = event.nativeEvent.timeStamp;
          if (event.detail === 0 && time - (lastPointerRef.current?.time ?? -Infinity) > 500) tap(time);
        }}
      >
        <span className="tap-pad__headline">{headline}{reading && <small>BPM</small>}</span>
        <span className="tap-pad__detail">{detail}</span>
        <TapStaff taps={taps} placed={reading?.placed ?? null} />
      </button>
      <p className="visually-hidden" id="tap-tempo-hint">Click, touch or press space in time with the song.</p>
      <p className="visually-hidden" role="status">{announcement}</p>

      <div className="tap-tempo__actions">
        <button type="button" className="tap-tempo__find" disabled={!beat} onClick={() => beat && onMatch(beat)}>
          <Search size={17} aria-hidden="true" />
          {beat ? `Find songs at ${beat.bpm.toFixed(1)} BPM` : "Find songs at this tempo"}
        </button>
        <button type="button" className="tap-tempo__reset" disabled={!taps.length} onClick={startOver}>
          <RotateCcw size={16} aria-hidden="true" /> Start over
        </button>
      </div>
      {/* Always present, so nothing around the pad moves while someone is tapping. */}
      <p className="tap-tempo__note" id="tap-tempo-note">
        {multiplier === 1
          ? "Four taps give a first reading. Eight or more bring it closer."
          : `Songs here run from ${range.min.toFixed(0)} to ${range.max.toFixed(0)} BPM, so this matches at ${multiplier === 2 ? "double" : "half"} time.`}
      </p>
    </section>
  );
}
