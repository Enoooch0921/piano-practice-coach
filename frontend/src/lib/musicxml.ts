import { repeatOrder } from "./repeatOrder";

export const NOTE_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"] as const;
export const SOLFEGE_NAMES = [
  "Do",
  "#Do",
  "Re",
  "#Re",
  "Mi",
  "Fa",
  "#Fa",
  "Sol",
  "#Sol",
  "La",
  "#La",
  "Si",
] as const;

const STEP_TO_SEMITONE: Record<string, number> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
};

const DYNAMIC_VELOCITY_MAP: Record<string, number> = {
  ppp: 0.25,
  pp: 0.34,
  p: 0.46,
  mp: 0.58,
  mf: 0.72,
  f: 0.86,
  ff: 0.96,
  fff: 1.0,
  fp: 0.82,
  sfz: 0.94,
  rfz: 0.9,
};

export function midiToName(midi: number): string {
  const octave = Math.floor(midi / 12) - 1;
  return `${NOTE_NAMES[((midi % 12) + 12) % 12]}${octave}`;
}

export function midiToSolfege(midi: number): string {
  return SOLFEGE_NAMES[((midi % 12) + 12) % 12];
}

export function midiToFriendlyLabel(midi: number, showSolfege = true): string {
  const name = midiToName(midi);
  return showSolfege ? `${name} (${midiToSolfege(midi)})` : name;
}

export function isBlackKey(midi: number): boolean {
  const pc = ((midi % 12) + 12) % 12;
  return pc === 1 || pc === 3 || pc === 6 || pc === 8 || pc === 10;
}

export interface ParsedNote {
  midi: number;
  staff: number; // 1 = right hand (treble), 2 = left hand (bass)
  measure: number;
  measureIndex: number;
  beat: number;
  onsetBeats: number;
  durationBeats: number;
  staccato?: boolean;
  accent?: boolean;
  tenuto?: boolean;
  fermata?: boolean;
}

export interface PracticeStep {
  stepIndex: number;
  measure: number;
  measureIndex: number;
  beat: number;
  onsetBeats: number;
  durationBeats: number;
  notes: ParsedNote[];
  /** MIDI pitches from earlier steps that are still legally sustaining during this step (e.g., left-hand half/whole notes) */
  sustainingMidis: number[];
  /** Musical expression metadata parsed from MusicXML */
  velocity: number;
  dynamicLabel?: string;
  pedalDown: boolean;
  pedalChange: boolean;
  staccato: boolean;
  accent: boolean;
  fermata: boolean;
}

export interface ParsedScore {
  title: string;
  totalMeasures: number;
  hasTwoHands: boolean;
  hasPedalMarks: boolean;
  timeSignature: string;
  beatsPerMeasure: number;
  defaultBpm: number;
  steps: PracticeStep[];
}

export type HandFilter = "both" | "right" | "left";

interface DynamicEvent {
  onsetBeats: number;
  label: string;
  velocity: number;
}

interface WedgeEvent {
  onsetBeats: number;
  type: "crescendo" | "diminuendo" | "stop";
}

interface PedalEvent {
  onsetBeats: number;
  type: "start" | "change" | "stop";
}

export function parseMusicXml(
  xmlString: string,
  hand: HandFilter = "both",
  startMeasure?: number,
  endMeasure?: number
): ParsedScore {
  if (typeof DOMParser === "undefined" || !xmlString.trim()) {
    return {
      title: "載入中...",
      totalMeasures: 0,
      hasTwoHands: false,
      hasPedalMarks: false,
      timeSignature: "4/4",
      beatsPerMeasure: 4,
      defaultBpm: 80,
      steps: [],
    };
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlString, "application/xml");

  const title =
    doc.querySelector("work-title")?.textContent?.trim() ||
    doc.querySelector("movement-title")?.textContent?.trim() ||
    "未命名樂譜";

  const parts = Array.from(doc.querySelectorAll("part"));
  const allNotes: ParsedNote[] = [];
  const firstMeasures = Array.from(parts[0]?.children ?? []).filter((el) => el.localName === "measure");
  const order = repeatOrder(firstMeasures);
  const dynamicEvents: DynamicEvent[] = [];
  const wedgeEvents: WedgeEvent[] = [];
  const pedalEvents: PedalEvent[] = [];
  let totalMeasures = 0;
  let timeBeats = 4;
  let timeBeatType = 4;
  let defaultBpm = 80;
  const stavesSeen = new Set<number>();

  parts.forEach((part, partIdx) => {
    let divisions = 1;
    let measureStartBeats = 0;
    const tiedNotes = new Map<string, ParsedNote>();
    const measures = Array.from(part.children).filter((el) => el.localName === "measure");
    totalMeasures = Math.max(totalMeasures, measures.length);

    const partOrder = order.length && measures.length === firstMeasures.length
      ? order : measures.map((_, index) => index);
    partOrder.forEach((mIdx) => {
      const measureEl = measures[mIdx];
      const mAttr = measureEl.getAttribute("number") || String(mIdx + 1);
      const parsedNum = parseInt(mAttr.replace(/\D/g, ""), 10);
      const measureNum = Number.isFinite(parsedNum) ? parsedNum : mIdx + 1;

      let cursorDiv = 0;
      let lastNoteOnsetDiv = 0;
      let maxDivInMeasure = 0;

      Array.from(measureEl.children).forEach((child) => {
        const tag = child.localName;

        if (tag === "attributes") {
          const divText = child.querySelector("divisions")?.textContent;
          if (divText) divisions = Math.max(1, Math.round(parseFloat(divText)));
          const beatsText = child.querySelector("time > beats")?.textContent;
          const beatTypeText = child.querySelector("time > beat-type")?.textContent;
          if (beatsText) timeBeats = parseInt(beatsText, 10) || 4;
          if (beatTypeText) timeBeatType = parseInt(beatTypeText, 10) || 4;
        } else if (tag === "direction") {
          const curOnset = Number((measureStartBeats + cursorDiv / divisions).toFixed(4));

          const sound = child.querySelector("sound[tempo]");
          const tempoVal = sound?.getAttribute("tempo");
          if (tempoVal) {
            const parsedTempo = parseFloat(tempoVal);
            if (Number.isFinite(parsedTempo) && parsedTempo > 20) defaultBpm = Math.round(parsedTempo);
          }

          // Parse <dynamics> (p, mp, mf, f, etc.)
          const dynEl = child.querySelector("dynamics");
          if (dynEl) {
            const firstDynChild = Array.from(dynEl.children)[0];
            const dynName = firstDynChild?.localName?.toLowerCase();
            if (dynName && DYNAMIC_VELOCITY_MAP[dynName] !== undefined) {
              dynamicEvents.push({
                onsetBeats: curOnset,
                label: dynName,
                velocity: DYNAMIC_VELOCITY_MAP[dynName],
              });
            }
          }

          // Parse <wedge> (crescendo / diminuendo / stop)
          const wedgeEl = child.querySelector("wedge");
          if (wedgeEl) {
            const wType = wedgeEl.getAttribute("type")?.toLowerCase();
            if (wType === "crescendo" || wType === "diminuendo" || wType === "stop") {
              wedgeEvents.push({ onsetBeats: curOnset, type: wType });
            }
          }

          // Parse <pedal> (start / change / stop)
          const pedalEl = child.querySelector("pedal");
          if (pedalEl) {
            const pType = pedalEl.getAttribute("type")?.toLowerCase();
            if (pType === "start" || pType === "change" || pType === "stop") {
              pedalEvents.push({ onsetBeats: curOnset, type: pType });
            }
          }
        } else if (tag === "backup") {
          const durText = child.querySelector("duration")?.textContent;
          if (durText) cursorDiv = Math.max(0, cursorDiv - Math.round(parseFloat(durText)));
        } else if (tag === "forward") {
          const durText = child.querySelector("duration")?.textContent;
          if (durText) {
            cursorDiv += Math.round(parseFloat(durText));
            maxDivInMeasure = Math.max(maxDivInMeasure, cursorDiv);
          }
        } else if (tag === "note") {
          if (child.querySelector("grace")) return;

          const isChord = Boolean(child.querySelector("chord"));
          const isRest = Boolean(child.querySelector("rest"));
          const durText = child.querySelector("duration")?.textContent;
          const durDiv = durText ? Math.round(parseFloat(durText)) : divisions;

          const onsetDiv = isChord ? lastNoteOnsetDiv : cursorDiv;
          if (!isChord) {
            lastNoteOnsetDiv = onsetDiv;
            cursorDiv += durDiv;
            maxDivInMeasure = Math.max(maxDivInMeasure, cursorDiv);
          }

          const ties = Array.from(child.querySelectorAll("tie")).map((t) => t.getAttribute("type"));
          if (isRest) return;

          const stepText = child.querySelector("pitch > step")?.textContent?.trim().toUpperCase();
          const octText = child.querySelector("pitch > octave")?.textContent?.trim();
          const alterText = child.querySelector("pitch > alter")?.textContent?.trim();
          if (!stepText || !octText) return;

          const octave = parseInt(octText, 10);
          const alter = alterText ? Math.round(parseFloat(alterText)) : 0;
          const midi = (octave + 1) * 12 + (STEP_TO_SEMITONE[stepText] ?? 0) + alter;

          const staffText = child.querySelector("staff")?.textContent?.trim();
          const staff = staffText ? parseInt(staffText, 10) : partIdx === 1 ? 2 : 1;
          stavesSeen.add(staff);

          const onsetBeats = Number((measureStartBeats + onsetDiv / divisions).toFixed(4));
          const beat = Number((1 + onsetDiv / divisions).toFixed(3));
          const durationBeats = Number((durDiv / divisions).toFixed(4));
          const voice = child.querySelector("voice")?.textContent?.trim() || "1";
          const tieKey = `${staff}:${voice}:${midi}`;
          if (ties.includes("stop")) {
            const previous = tiedNotes.get(tieKey);
            if (previous && Math.abs(previous.onsetBeats + previous.durationBeats - onsetBeats) < 0.002) {
              previous.durationBeats = onsetBeats + durationBeats - previous.onsetBeats;
            }
            if (!ties.includes("start")) tiedNotes.delete(tieKey);
            return;
          }

          const staccato = Boolean(child.querySelector("notations > articulations > staccato"));
          const accent = Boolean(
            child.querySelector("notations > articulations > accent, notations > articulations > strong-accent")
          );
          const tenuto = Boolean(child.querySelector("notations > articulations > tenuto"));
          const fermata = Boolean(child.querySelector("notations > fermata"));

          const note: ParsedNote = {
            midi,
            staff,
            measure: measureNum,
            measureIndex: mIdx,
            beat,
            onsetBeats,
            durationBeats,
            staccato,
            accent,
            tenuto,
            fermata,
          };
          allNotes.push(note);
          if (ties.includes("start")) tiedNotes.set(tieKey, note);
        }
      });

      const expectedMeasureBeats = timeBeats * (4 / timeBeatType);
      const actualMeasureBeats = maxDivInMeasure > 0 ? maxDivInMeasure / divisions : expectedMeasureBeats;
      measureStartBeats += actualMeasureBeats;
    });
  });

  dynamicEvents.sort((a, b) => a.onsetBeats - b.onsetBeats);
  wedgeEvents.sort((a, b) => a.onsetBeats - b.onsetBeats);
  pedalEvents.sort((a, b) => a.onsetBeats - b.onsetBeats);

  const filtered = allNotes.filter((n) => {
    if (hand === "right" && n.staff !== 1) return false;
    if (hand === "left" && n.staff !== 2) return false;
    if (startMeasure !== undefined && n.measure < startMeasure) return false;
    if (endMeasure !== undefined && n.measure > endMeasure) return false;
    return true;
  });

  filtered.sort((a, b) => a.onsetBeats - b.onsetBeats || a.staff - b.staff || a.midi - b.midi);

  const steps: PracticeStep[] = [];
  for (const note of filtered) {
    const prev = steps[steps.length - 1];
    if (prev && Math.abs(note.onsetBeats - prev.onsetBeats) <= 0.02) {
      if (!prev.notes.some((existing) => existing.midi === note.midi)) {
        prev.notes.push(note);
      }
      prev.durationBeats = Math.min(prev.durationBeats, note.durationBeats);
      prev.staccato = prev.staccato || Boolean(note.staccato);
      prev.accent = prev.accent || Boolean(note.accent);
      prev.fermata = prev.fermata || Boolean(note.fermata);
    } else {
      steps.push({
        stepIndex: steps.length,
        measure: note.measure,
        measureIndex: note.measureIndex,
        beat: note.beat,
        onsetBeats: note.onsetBeats,
        durationBeats: note.durationBeats,
        notes: [note],
        sustainingMidis: [],
        velocity: 0.72,
        dynamicLabel: undefined,
        pedalDown: false,
        pedalChange: false,
        staccato: Boolean(note.staccato),
        accent: Boolean(note.accent),
        fermata: Boolean(note.fermata),
      });
    }
  }

  // Evaluate dynamics, wedges, and sustain pedal states at each PracticeStep onset
  let dIdx = 0;
  let wIdx = 0;
  let pIdx = 0;
  let activeDynamicLabel: string | undefined = undefined;
  let baseVelocity = 0.72;
  let activeWedge: { type: "crescendo" | "diminuendo"; startBeat: number } | null = null;
  let isPedalDown = false;
  const heldUntil = new Map<number, number>();

  for (let i = 0; i < steps.length; i++) {
    const cur = steps[i];
    const t = cur.onsetBeats + 0.02;

    while (dIdx < dynamicEvents.length && dynamicEvents[dIdx].onsetBeats <= t) {
      activeDynamicLabel = dynamicEvents[dIdx].label;
      baseVelocity = dynamicEvents[dIdx].velocity;
      dIdx++;
    }

    while (wIdx < wedgeEvents.length && wedgeEvents[wIdx].onsetBeats <= t) {
      const ev = wedgeEvents[wIdx];
      if (ev.type === "stop") {
        activeWedge = null;
      } else {
        activeWedge = { type: ev.type, startBeat: ev.onsetBeats };
      }
      wIdx++;
    }

    let stepPedalChange = false;
    while (pIdx < pedalEvents.length && pedalEvents[pIdx].onsetBeats <= t) {
      const ev = pedalEvents[pIdx];
      if (ev.type === "start") {
        if (isPedalDown) stepPedalChange = true;
        isPedalDown = true;
      } else if (ev.type === "change") {
        stepPedalChange = true;
        isPedalDown = true;
      } else if (ev.type === "stop") {
        isPedalDown = false;
      }
      pIdx++;
    }

    let vel = baseVelocity;
    if (activeWedge) {
      const deltaBeats = Math.max(0, cur.onsetBeats - activeWedge.startBeat);
      const shift = Math.min(0.22, deltaBeats * 0.032);
      vel = activeWedge.type === "crescendo" ? vel + shift : vel - shift;
    }
    if (cur.accent) {
      vel += 0.14;
    }

    cur.velocity = Number(Math.max(0.28, Math.min(0.98, vel)).toFixed(2));
    cur.dynamicLabel = activeDynamicLabel;
    cur.pedalDown = isPedalDown;
    cur.pedalChange = stepPedalChange;

    const currentPitches = new Set(cur.notes.map((note) => note.midi));
    for (const [midi, end] of heldUntil) {
      if (end <= cur.onsetBeats + 0.04) heldUntil.delete(midi);
      else if (!currentPitches.has(midi)) cur.sustainingMidis.push(midi);
    }
    for (const note of cur.notes) {
      heldUntil.set(note.midi, Math.max(heldUntil.get(note.midi) ?? 0, note.onsetBeats + note.durationBeats));
    }
  }

  return {
    title,
    totalMeasures,
    hasTwoHands: stavesSeen.size >= 2,
    hasPedalMarks: pedalEvents.length > 0,
    timeSignature: `${timeBeats}/${timeBeatType}`,
    beatsPerMeasure: timeBeats * (4 / timeBeatType),
    defaultBpm,
    steps,
  };
}
