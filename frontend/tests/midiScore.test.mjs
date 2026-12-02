import assert from "node:assert/strict";
import test from "node:test";
import { writeMidi } from "midi-file";
import { convertMidiToScore } from "../src/lib/midiScore.ts";

const noteOn = (noteNumber, deltaTime = 0, channel = 0) =>
  ({ type: "noteOn", deltaTime, channel, noteNumber, velocity: 80 });
const noteOff = (noteNumber, deltaTime = 0, channel = 0) =>
  ({ type: "noteOff", deltaTime, channel, noteNumber, velocity: 0 });
const trackName = (text) => ({ type: "trackName", deltaTime: 0, text });
const end = { type: "endOfTrack", deltaTime: 0 };

function encode(tracks, format = tracks.length === 1 ? 0 : 1) {
  return Uint8Array.from(writeMidi({
    header: { format, numTracks: tracks.length, ticksPerBeat: 480 },
    tracks: tracks.map((track) => [...track, end]),
  }));
}

test("converts an unlabelled single track into a grand staff and keeps chords together", () => {
  const bytes = encode([[
    { type: "setTempo", deltaTime: 0, microsecondsPerBeat: 600000 },
    noteOn(48), noteOn(60), noteOn(64),
    noteOff(60, 480), noteOff(64), noteOff(48, 1440),
  ]]);
  const { musicxml } = convertMidiToScore(bytes, "OrbKord <片段>");
  assert.match(musicxml, /<work-title>OrbKord &lt;片段&gt;<\/work-title>/);
  assert.match(musicxml, /<sound tempo="100"\/>/);
  assert.match(musicxml, /<staves>2<\/staves>/);
  assert.match(musicxml, /<chord\/><pitch><step>E<\/step><octave>4<\/octave>/);
  assert.match(musicxml, /<octave>3<\/octave><\/pitch><duration>32<\/duration>.*?<staff>2<\/staff>/);
});

test("keeps separate hand tracks and ties sustained notes across barlines", () => {
  const bytes = encode([
    [{ type: "timeSignature", deltaTime: 0, numerator: 3, denominator: 4, metronome: 24, thirtyseconds: 8 }],
    [trackName("Left Hand"), noteOn(64, 960), noteOff(64, 960)],
    [trackName("Right Hand"), noteOn(57), noteOff(57, 480)],
  ]);
  const { musicxml } = convertMidiToScore(bytes, "Two hands");
  assert.match(musicxml, /<beats>3<\/beats><beat-type>4<\/beat-type>/);
  assert.match(musicxml, /<step>A<\/step><octave>3<\/octave><\/pitch><duration>8<\/duration>.*?<staff>1<\/staff>/);
  assert.match(musicxml, /<step>E<\/step><octave>4<\/octave><\/pitch><duration>8<\/duration><tie type="start"\/>.*?<staff>2<\/staff>/);
  assert.match(musicxml, /<measure number="2">.*<tie type="stop"\/>/);
});

test("retains separate attacks of the same key even when MIDI durations overlap", () => {
  const bytes = encode([[noteOn(60), noteOn(60, 480), noteOff(60, 60), noteOff(60, 420)]]);
  const { musicxml } = convertMidiToScore(bytes, "Repeated C");
  assert.equal([...musicxml.matchAll(/<pitch>/g)].length, 2);
  assert.doesNotMatch(musicxml, /<tie type="start"\/>/);
});

test("rejects truncated MIDI and percussion-only MIDI", () => {
  const fixture = encode([[noteOn(60), noteOff(60, 480)]]);
  assert.throws(() => convertMidiToScore(fixture.subarray(0, fixture.length - 1), "bad"), /無法讀取/);
  assert.throws(() => convertMidiToScore(encode([[noteOn(36, 0, 9), noteOff(36, 480, 9)]]), "drums"), /沒有可練習/);
});
