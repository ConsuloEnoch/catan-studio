import { useEffect, useRef, useState } from "react";
import type { Cue } from "../components/ActionFeedback";

const soundKey = "catan-studio.tableSound";

// A handful of short, quiet tones. The first value is Hz, the second the
// attack time relative to the start of the gesture, in seconds.
type Notes = [number, number][];
function motif(cue: Cue, won: boolean): Notes {
  if (won)
    return [
      [392, 0],
      [494, 0.1],
      [587, 0.2],
      [784, 0.32],
    ];
  switch (cue.action[1]) {
    case "ROLL":
      return [
        [260, 0],
        [183, 0.067],
        [245, 0.14],
        [160, 0.24],
        [325, 0.36],
      ];
    case "BUILD_CITY":
      return [
        [147, 0],
        [294, 0.08],
        [440, 0.16],
      ];
    case "BUILD_SETTLEMENT":
    case "BUILD_ROAD":
      return [
        [175, 0],
        [245, 0.07],
      ];
    case "MOVE_ROBBER":
    case "DISCARD_RESOURCE":
    case "REJECT_TRADE":
      return [
        [220, 0],
        [147, 0.11],
      ];
    case "MARITIME_TRADE":
    case "CONFIRM_TRADE":
      return [
        [523, 0],
        [659, 0.095],
      ];
    case "END_TURN":
      return [[294, 0]];
    default:
      return [
        [392, 0],
        [494, 0.07],
      ];
  }
}

function play(context: AudioContext, notes: Notes) {
  if (context.state !== "running" || document.hidden) return;
  for (const [pitch, offset] of notes) {
    const tone = context.createOscillator(),
      amp = context.createGain();
    const start = context.currentTime + offset;
    tone.type = "triangle";
    tone.frequency.setValueAtTime(pitch, start);
    amp.gain.setValueAtTime(0, start);
    amp.gain.linearRampToValueAtTime(0.085, start + 0.006);
    amp.gain.exponentialRampToValueAtTime(0.0001, start + 0.19);
    tone.connect(amp).connect(context.destination);
    tone.start(start);
    tone.stop(start + 0.2);
  }
}

export function useTableSound(cue: Cue | null, won: boolean) {
  const [enabled, setEnabled] = useState(
    () => localStorage.getItem(soundKey) === "on",
  );
  const audio = useRef<AudioContext | null>(null);
  function unlock() {
    if (!window.AudioContext) return;
    try {
      const context = (audio.current ??= new AudioContext());
      if (context.state === "suspended") void context.resume().catch(() => {});
    } catch {
      // Some devices deny Web Audio even after user interaction.
    }
  }

  useEffect(() => {
    if (!enabled) return;
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      void audio.current?.close().catch(() => {});
      audio.current = null;
    };
  }, [enabled]);

  useEffect(() => {
    if (!audio.current || !cue) return;
    const notes = motif(cue, won);
    if (cue.yourTurn) notes.push([587, 0.36], [784, 0.5]);
    play(audio.current, notes);
  }, [cue, won]);

  function toggle() {
    if (!enabled) {
      unlock();
      if (audio.current)
        play(audio.current, [
          [523, 0],
          [659, 0.09],
        ]);
    }
    localStorage.setItem(soundKey, enabled ? "off" : "on");
    setEnabled(!enabled);
  }
  return { enabled, toggle, available: !!window.AudioContext };
}
