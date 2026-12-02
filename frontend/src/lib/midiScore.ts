import { parseMidi } from "midi-file";

const DIVISIONS = 8; // One unit is a thirty-second note.
const MAX_NOTES = 5000;
const MAX_MEASURES = 600;

type Staff = 1 | 2;
type RawNote = { pitch: number; start: number; end: number };
type Meter = { numerator: number; denominator: number };
type Timed<T> = { tick: number; value: T };
type Chord = { start: number; end: number; pitches: number[] };
type Voice = { staff: Staff; number: number; chords: Chord[]; cursor: number };

const DURATIONS = [
  [48, "whole", true], [32, "whole", false],
  [24, "half", true], [16, "half", false],
  [12, "quarter", true], [8, "quarter", false],
  [6, "eighth", true], [4, "eighth", false],
  [3, "16th", true], [2, "16th", false], [1, "32nd", false],
] as const;
const PITCHES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

function xmlText(value: string) {
  return value.replace(/[&<>"']/g, (match) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;",
  })[match]!);
}

function midiEvents(bytes: Uint8Array) {
  try {
    // Check chunk sizes before handing the file to the event parser.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (view.getUint32(0) !== 0x4d546864 || view.getUint32(4) < 6) throw new Error();
    let cursor = 8 + view.getUint32(4);
    for (let track = 0; track < view.getUint16(10); track++) {
      if (view.getUint32(cursor) !== 0x4d54726b) throw new Error();
      cursor += 8 + view.getUint32(cursor + 4);
      if (cursor > bytes.length) throw new Error();
    }
    const midi = parseMidi(bytes);
    if (midi.tracks.length !== midi.header.numTracks) throw new Error();
    return midi;
  } catch {
    throw new Error("無法讀取這個 MIDI 檔。請從 OrbKord 重新匯出標準 MIDI。");
  }
}

function readTracks(bytes: Uint8Array) {
  const { header, tracks } = midiEvents(bytes);
  const { ticksPerBeat } = header;
  if (!ticksPerBeat || (header.format !== 0 && header.format !== 1)) {
    throw new Error("請匯出使用一般拍點的 MIDI 格式 0 或 1，再重新匯入。");
  }
  const tempos: Timed<number>[] = [];
  const meters: Timed<Meter>[] = [];
  const noteTracks: Array<{ name: string; notes: RawNote[] }> = [];
  let noteCount = 0;

  for (const events of tracks) {
    let tick = 0;
    let name = "";
    const pending = new Map<number, number[]>();
    const notes: RawNote[] = [];
    for (const event of events) {
      tick += event.deltaTime;
      if (event.type === "endOfTrack") break;
      if (event.type === "trackName" && !name) name = event.text;
      if (event.type === "setTempo" && event.microsecondsPerBeat > 0) {
        tempos.push({ tick, value: event.microsecondsPerBeat });
      }
      if (event.type === "timeSignature" && event.numerator > 0
        && [1, 2, 4, 8, 16, 32].includes(event.denominator)) {
        meters.push({ tick, value: { numerator: event.numerator, denominator: event.denominator } });
      }
      if (event.type !== "noteOn" && event.type !== "noteOff") continue;
      if (event.channel === 9 || event.noteNumber < 21 || event.noteNumber > 108) continue;

      const key = event.channel * 128 + event.noteNumber;
      const starts = pending.get(key);
      if (event.type === "noteOn" && event.velocity > 0) {
        if (++noteCount > MAX_NOTES) throw new Error("這首 MIDI 音符較多，請在 OrbKord 裁成較短的段落再匯入。");
        if (starts) starts.push(tick);
        else pending.set(key, [tick]);
      } else if (starts?.length) {
        const start = starts.shift()!;
        notes.push({ pitch: event.noteNumber, start, end: Math.max(start + 1, tick) });
        if (!starts.length) pending.delete(key);
      }
    }
    for (const [key, starts] of pending) {
      for (const start of starts) {
        notes.push({ pitch: key % 128, start, end: Math.max(start + ticksPerBeat / 8, tick) });
      }
    }
    if (notes.length) noteTracks.push({ name, notes });
  }

  if (!noteTracks.length) throw new Error("MIDI 內沒有可練習的鋼琴音符，請確認匯出的片段。");
  tempos.sort((a, b) => a.tick - b.tick);
  meters.sort((a, b) => a.tick - b.tick);
  return { noteTracks, ticksPerBeat, tempos, meters };
}

function organizeVoices(tracks: ReturnType<typeof readTracks>["noteTracks"], quantize: (tick: number) => number) {
  const byStaff: Record<Staff, RawNote[]> = { 1: [], 2: [] };
  // Explicit hand labels take precedence. A single unlabelled piano track is split at middle C.
  for (const { name, notes } of tracks) {
    const hand = /(?:^|\b)(?:left|lh)(?:\b|$)|左手/i.test(name) ? 2
      : /(?:^|\b)(?:right|rh)(?:\b|$)|右手/i.test(name) ? 1 : undefined;
    for (const { pitch, start, end } of notes) {
      const staff = hand ?? (pitch >= 60 ? 1 : 2);
      const roundedStart = quantize(start);
      byStaff[staff].push({ pitch, start: roundedStart, end: Math.max(roundedStart + 1, quantize(end)) });
    }
  }

  let end = 0;
  const voices: Voice[] = [];
  for (const staff of [1, 2] as const) {
    const notes = byStaff[staff].sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    const lastPitch = new Map<number, RawNote>();
    const unique: RawNote[] = [];
    for (const note of notes) {
      const previous = lastPitch.get(note.pitch);
      if (previous?.start === note.start) {
        previous.end = Math.max(previous.end, note.end);
        continue;
      }
      if (previous) previous.end = Math.min(previous.end, note.start);
      unique.push(note);
      lastPitch.set(note.pitch, note);
    }

    const staffVoices: Voice[] = [{ staff, number: staff, chords: [], cursor: 0 }];
    const chords = new Map<string, Chord>();
    for (const note of unique) {
      const key = `${note.start}:${note.end}`;
      const chord = chords.get(key);
      if (chord) chord.pitches.push(note.pitch);
      else chords.set(key, { start: note.start, end: note.end, pitches: [note.pitch] });
      end = Math.max(end, note.end);
    }
    for (const chord of chords.values()) {
      let voice = staffVoices.find((lane) => (lane.chords.at(-1)?.end ?? 0) <= chord.start);
      if (!voice) {
        voice = { staff, number: 2 * staffVoices.length + staff, chords: [], cursor: 0 };
        staffVoices.push(voice);
      }
      voice.chords.push(chord);
    }
    voices.push(...staffVoices);
  }
  return { voices, end };
}

function renderDuration(voice: Voice, start: number, end: number, chord?: Chord) {
  const output: string[] = [];
  for (let cursor = start; cursor < end;) {
    const [units, type, dotted] = DURATIONS.find(([duration]) => duration <= end - cursor)!;
    const notation = `<voice>${voice.number}</voice><type>${type}</type>${dotted ? "<dot/>" : ""}<staff>${voice.staff}</staff>`;
    if (!chord) {
      const hidden = voice.number > 2 ? ' print-object="no"' : "";
      output.push(`<note${hidden}><rest/><duration>${units}</duration>${notation}</note>`);
    } else {
      const ties = [
        ...(cursor > chord.start ? ["stop"] : []),
        ...(cursor + units < chord.end ? ["start"] : []),
      ];
      const soundTies = ties.map((type) => `<tie type="${type}"/>`).join("");
      const writtenTies = ties.length
        ? `<notations>${ties.map((type) => `<tied type="${type}"/>`).join("")}</notations>`
        : "";
      chord.pitches.forEach((midi, index) => {
        const pitch = PITCHES[midi % 12];
        const alter = pitch.length > 1 ? "<alter>1</alter>" : "";
        output.push(`<note>${index ? "<chord/>" : ""}<pitch><step>${pitch[0]}</step>${alter}<octave>${Math.floor(midi / 12) - 1}</octave></pitch><duration>${units}</duration>${soundTies}${notation}${writtenTies}</note>`);
      });
    }
    cursor += units;
  }
  return output.join("");
}

function renderVoice(voice: Voice, start: number, end: number) {
  while (voice.cursor < voice.chords.length && voice.chords[voice.cursor].end <= start) voice.cursor++;
  const firstChord = voice.chords[voice.cursor];
  if ((!firstChord || firstChord.start >= end) && voice.number > 2) return "";

  const output: string[] = [];
  let cursor = start;
  for (let index = voice.cursor; index < voice.chords.length; index++) {
    const chord = voice.chords[index];
    if (chord.start >= end) break;
    const clippedStart = Math.max(start, chord.start);
    const clippedEnd = Math.min(end, chord.end);
    output.push(renderDuration(voice, cursor, clippedStart), renderDuration(voice, clippedStart, clippedEnd, chord));
    cursor = clippedEnd;
  }
  output.push(renderDuration(voice, cursor, end));
  return output.join("");
}

export function convertMidiToScore(bytes: Uint8Array, title: string) {
  if (bytes.length > 2 * 1024 * 1024) throw new Error("MIDI 檔超過 2 MB，請裁成較短的段落再匯入。");
  const { noteTracks, ticksPerBeat, tempos, meters } = readTracks(bytes);
  const quantize = (tick: number) => Math.round(tick * DIVISIONS / ticksPerBeat);
  const { voices, end } = organizeVoices(noteTracks, quantize);
  const tempo = Math.round(60_000_000 / (tempos.findLast(({ tick }) => tick === 0)?.value ?? tempos[0]?.value ?? 500_000));
  const bpm = Math.max(40, Math.min(144, tempo || 80));
  const meterChanges = new Map([[0, { numerator: 4, denominator: 4 }], ...meters.map(({ tick, value }) => [quantize(tick), value] as const)]);
  const changes = [...meterChanges].sort((a, b) => a[0] - b[0]);
  const measures: string[] = [];
  let changeIndex = 0;
  for (let start = 0; start < end;) {
    if (measures.length >= MAX_MEASURES) throw new Error("這首 MIDI 超過 600 小節，請裁成較短的段落再匯入。");
    const first = start === 0;
    const hasMeter = changes[changeIndex + 1]?.[0] === start;
    if (hasMeter) changeIndex++;
    const { numerator, denominator } = changes[changeIndex][1];
    const barEnd = Math.min(start + numerator * DIVISIONS * 4 / denominator, changes[changeIndex + 1]?.[0] ?? Infinity);
    const parts = voices.map((voice) => renderVoice(voice, start, barEnd)).filter(Boolean);
    const layout = first ? `<divisions>${DIVISIONS}</divisions>` : "";
    const clefs = first ? '<staves>2</staves><clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef>' : "";
    const attributes = first || hasMeter
      ? `<attributes>${layout}<time><beats>${numerator}</beats><beat-type>${denominator}</beat-type></time>${clefs}</attributes>`
      : "";
    const tempoMark = first
      ? `<direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${bpm}</per-minute></metronome></direction-type><sound tempo="${bpm}"/></direction>`
      : "";
    measures.push(`<measure number="${measures.length + 1}">${attributes}${tempoMark}${parts.join(`<backup><duration>${barEnd - start}</duration></backup>`)}</measure>`);
    start = barEnd;
  }
  const musicxml = `<?xml version="1.0" encoding="UTF-8"?>
<score-partwise version="4.0">
<work><work-title>${xmlText(title)}</work-title></work>
<part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>
<part id="P1">${measures.join("\n")}</part>
</score-partwise>`;
  const warnings = ["請先試聽，確認節奏和左右手分譜。"];
  if (bpm !== tempo || new Set(tempos.map(({ value }) => value)).size > 1) {
    warnings.push(`練習譜使用固定速度 ${bpm} BPM，可在練習時調整。`);
  }
  return { musicxml, warnings };
}
