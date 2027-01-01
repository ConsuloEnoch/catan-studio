import { useEffect, useRef, useState } from "react";
import type { VisualCue as Cue } from "../components/ActionFeedback";

import { LocalAudio } from "@table/audioFallback";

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

type SoundOutput = AudioContext | LocalAudio;
function webAudio() {
  return (
    window.AudioContext ??
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  );
}
function canPlayPCM() {
  return (
    typeof Audio !== "undefined" &&
    !!document.createElement("audio").canPlayType?.("audio/wav") &&
    !!URL.createObjectURL
  );
}
function play(context: SoundOutput, notes: Notes, chat = false, strike?: number) {
  if (!chat && document.hidden) return;
  if (context instanceof LocalAudio) return context.play(notes, strike);
  if (context.state !== "running") return;
  if (strike != null) hit(context, strike);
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

function useAudioSetting(key: string, defaultOn: boolean) {
  const [enabled, setEnabled] = useState(() => {
    try {
      return (localStorage.getItem(key) ?? (defaultOn ? "on" : "off")) === "on";
    } catch {
      return defaultOn;
    }
  });
  const audio = useRef<SoundOutput | null>(null);
  const [failed, setFailed] = useState(false);
  const [available] = useState(() => !!webAudio() || canPlayPCM());
  function unlock() {
    const Factory = webAudio();
    try {
      if (!Factory) {
        if (!audio.current && canPlayPCM()) {
          const player = new LocalAudio(() => setFailed(true));
          audio.current = player;
          // The first pointer/keyboard gesture primes this media element.
          player.play([]);
        }
        return;
      }
      const context = (audio.current ??= new Factory());
      if (context instanceof LocalAudio) return;
      if (context.state === "suspended") void context.resume().catch(() => {});
    } catch {
      if (!audio.current && canPlayPCM()) audio.current = new LocalAudio(() => setFailed(true));
    }
  }

  useEffect(() => {
    if (!enabled || failed || !available) return;
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      void audio.current?.close().catch(() => {});
      audio.current = null;
    };
  }, [enabled, failed, available]);

  function toggle() {
    if (!enabled) {
      unlock();
      if (audio.current)
        play(audio.current, [
          [523, 0],
          [659, 0.09],
        ]);
    }
    try {
      localStorage.setItem(key, enabled ? "off" : "on");
    } catch {
      /* session only */
    }
    setEnabled(!enabled);
  }
  return { enabled: enabled && !failed, toggle, available, failed, audio };
}

// Original two-note raid cue lands with the pawn. A short, falling low
// transient adds weight on contact without turning up all other actions.
function hit(context: AudioContext, when: number) {
  if (context.state !== "running" || document.hidden) return;
  const start = context.currentTime + when;
  const body = context.createOscillator(),
    volume = context.createGain();
  body.type = "sine";
  body.frequency.setValueAtTime(190, start);
  body.frequency.exponentialRampToValueAtTime(52, start + 0.105);
  volume.gain.setValueAtTime(0.001, start);
  volume.gain.linearRampToValueAtTime(0.19, start + 0.006);
  volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.26);
  body.connect(volume).connect(context.destination);
  body.start(start);
  body.stop(start + 0.28);
}

export function useTableSound(cue: Cue | null, won: boolean) {
  const setting = useAudioSetting(soundKey, false);
  const { audio } = setting;
  useEffect(() => {
    if (!audio.current || !cue) return;
    const notes = motif(cue, won);
    let strike: number | undefined;
    if (cue.action[1] === "MOVE_ROBBER") {
      const delay = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? 0 : 0.43;
      for (const note of notes) note[1] += delay;
      strike = delay;
    }
    if (cue.yourTurn) notes.push([587, 0.36], [784, 0.5]);
    play(audio.current, notes, false, strike);
  }, [cue, won, audio]);
  return setting;
}

export function useChatSound(messages: { id: number; color: string }[], viewer: string) {
  const setting = useAudioSetting("catan-studio.chatSound", true);
  const { audio, enabled } = setting;
  const seen = useRef(new Set(messages.map((m) => m.id)));
  useEffect(() => {
    // Own sends and delayed polls can arrive in either order. Compare IDs,
    // not just the last item. Never replay the history on opening a room.
    const fresh = messages.some((m) => m.color !== viewer && !seen.current.has(m.id));
    seen.current = new Set(messages.map((m) => m.id));
    if (enabled && fresh && audio.current)
      play(
        audio.current,
        [
          [740, 0],
          [988, 0.08],
        ],
        true,
      );
  }, [messages, viewer, audio, enabled]);
  return setting;
}
