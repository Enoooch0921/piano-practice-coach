"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Upload,
  Check,
  CircleDot,
  Keyboard,
  Loader2,
  Mic,
  MicOff,
  Minus,
  Plus,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
  Square,
  Usb,
  Volume2,
  Waves,
} from "lucide-react";
import SheetMusicViewer, { type StepVisualStatus } from "@/components/SheetMusicViewer";
import PianoKeyboard from "@/components/PianoKeyboard";
import UploadModal from "@/components/UploadModal";
import PracticeReportModal from "@/components/PracticeReportModal";
import TextbookLibraryModal from "@/components/TextbookLibraryModal";
import {
  deleteSavedScore,
  evaluateAudioRecording,
  fetchHealth,
  getSavedScore,
  listSavedScores,
  type BackendHealth,
  type PracticeReport,
  type SavedScoreMeta,
} from "@/lib/api";
import {
  midiToFriendlyLabel,
  parseMusicXml,
  type HandFilter,
} from "@/lib/musicxml";
import { pianoSynth } from "@/lib/pianoSynth";
import { MicrophonePitchDetector, type PolyphonicEngineMode } from "@/lib/pitchDetector";
import { SAMPLE_SCORES } from "@/lib/sampleScores";
import {
  TEXTBOOK_BOOKS,
  TEXTBOOK_SCORES,
  fetchTextbookMusicXml,
  type TextbookScore,
} from "@/lib/textbooks";
import { WebMidiController, type MidiDeviceInfo } from "@/lib/webMidi";

import { evaluatePractice } from "@/lib/evaluatePractice";
import { deleteLocalScore, getLocalScore, isLocalScore, listLocalScores } from "@/lib/localScores";
import { readBookmark, rememberAssessment, saveBookmark, type AssessmentSummary, type PracticeBookmark } from "@/lib/practiceHistory";
import { API_BASE, STATIC_SITE, ASSET_BASE } from "@/lib/siteConfig";

type PracticeMode = "wait" | "freeplay";
type InputSource = "mic" | "midi" | "virtual";

interface RecordedMidiNote {
  midi: number;
  start: number;
  end: number;
  velocity: number;
}

// Default to Ode to Joy (two-hand grand staff) so two-hand polyphony is immediately visible!
const DEFAULT_SCORE = SAMPLE_SCORES[1];

export default function PianoCompanionPage() {
  const [mounted, setMounted] = useState(false);

  // Score & Library State
  const [activeScoreId, setActiveScoreId] = useState<string>(DEFAULT_SCORE.id);
  const [scoreTitle, setScoreTitle] = useState<string>(DEFAULT_SCORE.title);
  const [musicxml, setMusicxml] = useState<string>(DEFAULT_SCORE.musicxml);
  const [savedScores, setSavedScores] = useState<SavedScoreMeta[]>([]);
  const [resume, setResume] = useState<PracticeBookmark>();
  const [resumeTarget, setResumeTarget] = useState<PracticeBookmark>();
  const [backendHealth, setBackendHealth] = useState<BackendHealth | null>(null);

  // Practice Settings
  const [mode, setMode] = useState<PracticeMode>("wait");
  const [inputSource, setInputSource] = useState<InputSource>("virtual");
  const [hand, setHand] = useState<HandFilter>("both");
  const [bpm, setBpm] = useState<number>(DEFAULT_SCORE.bpm);
  const [showSolfege, setShowSolfege] = useState<boolean>(true);
  const [metronomeOn, setMetronomeOn] = useState<boolean>(true);
  const [loopStart, setLoopStart] = useState<number | undefined>(undefined);
  const [loopEnd, setLoopEnd] = useState<number | undefined>(undefined);
  const [showSettingsDrawer, setShowSettingsDrawer] = useState<boolean>(false);

  // Real-time Practice & Polyphonic Chord Assembly State
  const [currentStepIndex, setCurrentStepIndex] = useState<number>(0);
  const [stepStatuses, setStepStatuses] = useState<Record<number, StepVisualStatus>>({});
  const [matchedInStep, setMatchedInStep] = useState<number[]>([]);
  const [activeKeys, setActiveKeys] = useState<number[]>([]);
  const [wrongKeys, setWrongKeys] = useState<number[]>([]);
  const [correctKeys, setCorrectKeys] = useState<number[]>([]);
  const [pedalDown, setPedalDown] = useState<boolean>(false);
  const [pianoAudioReady, setPianoAudioReady] = useState<boolean>(false);
  const [coachHint, setCoachHint] = useState<{
    tone: "neutral" | "success" | "error";
    text: string;
  }>({
    tone: "neutral",
    text: "準備就緒",
  });

  // Wait Mode counters & A-B loop counter
  const [waitMistakes, setWaitMistakes] = useState<number>(0);
  const [waitCompleted, setWaitCompleted] = useState<boolean>(false);
  const [loopRound, setLoopRound] = useState<number>(1);

  // Audio / MIDI Hardware State
  const [micActive, setMicActive] = useState<boolean>(false);
  const [micLevel, setMicLevel] = useState<number>(0);
  const [micSensitivity, setMicSensitivity] = useState<number>(0.55);
  const [polyEngine, setPolyEngine] = useState<PolyphonicEngineMode>("neural-ws");
  const [preferNeuralWs, setPreferNeuralWs] = useState<boolean>(true);
  const [polyLatencyMs, setPolyLatencyMs] = useState<number | null>(null);
  const [micError, setMicError] = useState<string | null>(null);
  const [midiDevices, setMidiDevices] = useState<MidiDeviceInfo[]>([]);
  const [midiError, setMidiError] = useState<string | null>(null);

  // Demo Playback State
  const [isDemoPlaying, setIsDemoPlaying] = useState<boolean>(false);
  const demoTimersRef = useRef<number[]>([]);

  // Free Play Recording & Evaluation State
  const [freePlayPhase, setFreePlayPhase] = useState<"idle" | "countin" | "recording" | "grading">("idle");
  const [countInBeat, setCountInBeat] = useState<number>(0);
  const [previousAssessment, setPreviousAssessment] = useState<AssessmentSummary>();
  const [reportScope, setReportScope] = useState("");
  const [report, setReport] = useState<PracticeReport | null>(null);
  const [reportModalOpen, setReportModalOpen] = useState<boolean>(false);
  const [uploadOpen, setUploadOpen] = useState<boolean>(false);
  const [libraryOpen, setLibraryOpen] = useState<boolean>(false);

  // Refs for real-time audio/MIDI callbacks
  const detectorRef = useRef<MicrophonePitchDetector | null>(null);
  const midiControllerRef = useRef<WebMidiController | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordedMidiNotesRef = useRef<RecordedMidiNote[]>([]);
  const attemptRef = useRef(0);
  const microphoneRequestRef = useRef(0);
  const scoreRequestRef = useRef(0);
  const recordStartTimeRef = useRef<number>(0);
  const freePlayTimersRef = useRef<number[]>([]);
  const matchedInCurrentStepRef = useRef<Set<number>>(new Set());
  const wrongClearTimerRef = useRef<number | null>(null);
  const correctClearTimerRef = useRef<number | null>(null);
  const loopRestartTimerRef = useRef<number | null>(null);
  const isLoopActiveRef = useRef<boolean>(false);

  // Parse MusicXML client-side after mount (zero SSR hydration mismatch)
  const parsedScore = useMemo(
    () => (mounted ? parseMusicXml(musicxml, hand, loopStart, loopEnd) : parseMusicXml("", hand)),
    [mounted, musicxml, hand, loopStart, loopEnd]
  );

  const scope = JSON.stringify([activeScoreId, hand, loopStart, loopEnd]);
  const recordingAvailable = inputSource !== "mic" || Boolean(backendHealth?.basic_pitch_available);

  // Keep refs synced for real-time callbacks
  const modeRef = useRef(mode);
  const freePlayPhaseRef = useRef(freePlayPhase);
  const stepsRef = useRef(parsedScore.steps);
  const stepIndexRef = useRef(currentStepIndex);
  const showSolfegeRef = useRef(showSolfege);
  useEffect(() => {
    modeRef.current = mode;
    freePlayPhaseRef.current = freePlayPhase;
    stepsRef.current = parsedScore.steps;
    stepIndexRef.current = currentStepIndex;
    showSolfegeRef.current = showSolfege;
    isLoopActiveRef.current = loopStart !== undefined && loopEnd !== undefined;
  }, [mode, freePlayPhase, parsedScore.steps, currentStepIndex, showSolfege, loopStart, loopEnd]);

  const refreshSavedScores = useCallback(async () => {
    const [local, server] = await Promise.all([listLocalScores().catch(() => []), listSavedScores()]);
    setSavedScores([...local, ...server].sort((a, b) => b.created_at - a.created_at));
  }, []);

  useEffect(() => {
    setMounted(true);
    setResume(readBookmark());
    void fetchHealth().then(setBackendHealth);
    void refreshSavedScores();
    const unsub = pianoSynth.onReady(() => setPianoAudioReady(true));
    void pianoSynth.preload();
    return unsub;
  }, [refreshSavedScores]);

  const stopAllPlaybackAndRecording = useCallback(() => {
    attemptRef.current++;
    demoTimersRef.current.forEach((id) => window.clearTimeout(id));
    demoTimersRef.current = [];
    setIsDemoPlaying(false);
    pianoSynth.stopAllNotes();
    setPedalDown(false);

    freePlayTimersRef.current.forEach((id) => window.clearTimeout(id));
    freePlayTimersRef.current = [];
    setCountInBeat(0);
    freePlayPhaseRef.current = "idle";
    setFreePlayPhase("idle");

    if (loopRestartTimerRef.current) {
      window.clearTimeout(loopRestartTimerRef.current);
      loopRestartTimerRef.current = null;
    }

    if (mediaRecorderRef.current) {
      try {
        if (mediaRecorderRef.current.state !== "inactive") {
          mediaRecorderRef.current.stop();
        }
      } catch {
        // ignore
      }
      mediaRecorderRef.current = null;
    }
  }, []);

  const resetPractice = useCallback(() => {
    stopAllPlaybackAndRecording();
    setCurrentStepIndex(0);
    setStepStatuses({});
    setMatchedInStep([]);
    setWrongKeys([]);
    setCorrectKeys([]);
    setWaitMistakes(0);
    setWaitCompleted(false);
    setLoopRound(1);
    matchedInCurrentStepRef.current.clear();
    setCoachHint({
      tone: "neutral",
      text: "準備就緒",
    });
  }, [stopAllPlaybackAndRecording]);

  useEffect(() => {
    resetPractice();
  }, [musicxml, hand, loopStart, loopEnd, resetPractice]);

  useEffect(() => {
    if (!resumeTarget || resumeTarget.scoreId !== activeScoreId) return;
    if (hand !== resumeTarget.hand || loopStart !== resumeTarget.loopStart || loopEnd !== resumeTarget.loopEnd) return;
    const index = parsedScore.steps.findIndex((step) => step.measure === resumeTarget.measure);
    if (index >= 0) setCurrentStepIndex(index);
    setResumeTarget(undefined);
  }, [activeScoreId, hand, loopStart, loopEnd, parsedScore.steps, resumeTarget]);

  useEffect(() => {
    if (!mounted || !parsedScore.steps.length || isDemoPlaying || freePlayPhase === "countin" || resumeTarget) return;
    if (activeScoreId === DEFAULT_SCORE.id && bpm === DEFAULT_SCORE.bpm && hand === "both"
      && currentStepIndex === 0 && loopStart === undefined && loopEnd === undefined) return;
    saveBookmark({
      scoreId: activeScoreId, title: scoreTitle, hand, bpm, loopStart, loopEnd,
      measure: parsedScore.steps[currentStepIndex]?.measure ?? parsedScore.steps[0].measure,
    });
  }, [mounted, activeScoreId, scoreTitle, hand, bpm, loopStart, loopEnd, currentStepIndex, parsedScore.steps, isDemoPlaying, freePlayPhase, resumeTarget]);

  /**
   * True Polyphonic Two-Hand Note Evaluator (handles simultaneous chords, rolled hands, AND sustaining bass notes!).
   * Accepts an array of simultaneously struck/sounding MIDIs from Basic Pitch Neural WS, MIDI keyboard, or virtual keys.
   */
  const handlePolyphonicNotes = useCallback(
    (struckMidis: number[], velocity = 0.8, strictWrongEligibleMidis?: number[]) => {
      if (struckMidis.length === 0) return;

      // Free Play recording (MIDI / virtual keyboard)
      if (modeRef.current === "freeplay" && freePlayPhaseRef.current === "recording") {
        const elapsedSec = Math.max(0, (performance.now() - recordStartTimeRef.current) / 1000);
        struckMidis.forEach((midi) => {
          recordedMidiNotesRef.current.push({
            midi,
            start: elapsedSec,
            end: elapsedSec + 0.35,
            velocity,
          });
        });
        return;
      }

      if (modeRef.current !== "wait") return;
      const steps = stepsRef.current;
      const idx = stepIndexRef.current;
      if (idx >= steps.length) return;

      const currentStep = steps[idx];
      const expectedMidis = currentStep.notes.map((n) => n.midi);
      const sustainingSet = new Set(currentStep.sustainingMidis);
      const strictSet = strictWrongEligibleMidis ? new Set(strictWrongEligibleMidis) : null;

      const matchedNow: number[] = [];
      const wrongNow: number[] = [];

      for (const midi of struckMidis) {
        if (expectedMidis.includes(midi)) {
          matchedInCurrentStepRef.current.add(midi);
          matchedNow.push(midi);
        } else if (sustainingSet.has(midi)) {
          // Legally sustaining note from an earlier beat — NEVER mark wrong!
          continue;
        } else if (strictSet === null || strictSet.has(midi)) {
          // For microphone input, ONLY count as a wrong note if verified as a genuine crisp piano strike!
          // Non-piano sounds (speech, humming, knocks, ambient noise) are silently ignored instead of flagged wrong!
          wrongNow.push(midi);
        }
      }

    if (matchedNow.length > 0) {
      setMatchedInStep(Array.from(matchedInCurrentStepRef.current));
      setWrongKeys([]);
      setCorrectKeys((prev) => Array.from(new Set([...prev, ...matchedNow])));
      if (correctClearTimerRef.current) window.clearTimeout(correctClearTimerRef.current);
      correctClearTimerRef.current = window.setTimeout(() => setCorrectKeys([]), 420);

      const allHit = expectedMidis.every((m) => matchedInCurrentStepRef.current.has(m));
      if (allHit) {
        matchedInCurrentStepRef.current.clear();
        setMatchedInStep([]);
        setStepStatuses((prev) => ({
          ...prev,
          [idx]: prev[idx] === "wrong" ? "partial" : "correct",
        }));

        const nextIdx = idx + 1;
        if (nextIdx >= steps.length) {
          if (isLoopActiveRef.current) {
            stepIndexRef.current = steps.length;
            // True A-B Loop: celebrate round & smoothly auto-restart to the start of the loop!
            setCoachHint({
              tone: "success",
              text: "完成一輪 · 自動循環！",
            });
            if (loopRestartTimerRef.current) window.clearTimeout(loopRestartTimerRef.current);
            loopRestartTimerRef.current = window.setTimeout(() => {
              matchedInCurrentStepRef.current.clear();
              setMatchedInStep([]);
              setStepStatuses({});
              stepIndexRef.current = 0;
              setCurrentStepIndex(0);
              setLoopRound((r) => r + 1);
              setCoachHint({ tone: "neutral", text: "繼續下一輪循環" });
            }, 650);
          } else {
            stepIndexRef.current = steps.length;
            setWaitCompleted(true);
            setCurrentStepIndex(idx);
            setCoachHint({
              tone: "success",
              text: "完成全曲練習！",
            });
          }
        } else {
          stepIndexRef.current = nextIdx;
          setCurrentStepIndex(nextIdx);
          setCoachHint({
            tone: "success",
            text: "正確",
          });
        }
        return;
      } else {
        setCoachHint({
          tone: "neutral",
          text: "繼續彈完這個和弦",
        });
        return;
      }
    }

    // Concise, zero-clutter directional micro-hint (never wraps or jumps layout!)
    if (wrongNow.length > 0) {
      const badMidi = wrongNow[0];
      setWaitMistakes((c) => c + 1);
      setStepStatuses((prev) => ({ ...prev, [idx]: "wrong" }));
      setWrongKeys(wrongNow);
      if (wrongClearTimerRef.current) window.clearTimeout(wrongClearTimerRef.current);
      wrongClearTimerRef.current = window.setTimeout(() => setWrongKeys([]), 650);

      const unhitExpected = expectedMidis.filter((m) => !matchedInCurrentStepRef.current.has(m));
      const pool = unhitExpected.length > 0 ? unhitExpected : expectedMidis;
      const closest = pool.reduce((best, cur) =>
        Math.abs(cur - badMidi) < Math.abs(best - badMidi) ? cur : best
      );
      const diff = closest - badMidi;
      const arrow = diff > 0 ? "往右" : "往左";
      const badName = midiToFriendlyLabel(badMidi, false);
      const targetName = midiToFriendlyLabel(closest, false);

      setCoachHint({
        tone: "error",
        text: `彈到 ${badName} · ${arrow}彈 ${targetName}`,
      });
    }
  }, []);

  // Microphone Lifecycle (Neural Basic Pitch WebSocket + 16384-FFT Fallback)
  const stopMicrophone = useCallback(() => {
    microphoneRequestRef.current++;
    detectorRef.current?.stop();
    detectorRef.current = null;
    setMicActive(false);
    setMicLevel(0);
    setPolyLatencyMs(null);
    setActiveKeys([]);
  }, []);

  const startMicrophone = useCallback(async () => {
    setMicError(null);
    stopMicrophone();
    const request = microphoneRequestRef.current;
    const detector = new MicrophonePitchDetector({
      onNotesDetected: (activeMidis, newlyStruckMidis, level, engine, latencyMs, strictPianoMidis) => {
        setMicLevel(level);
        setActiveKeys(activeMidis);
        setPolyEngine(engine);
        if (latencyMs !== undefined) setPolyLatencyMs(latencyMs);

        // STRICT onset-only triggering + strict piano-only wrong-note gating:
        // Non-piano speech/humming/noise is silently ignored rather than falsely counted as wrong notes!
        if (newlyStruckMidis.length > 0) {
          handlePolyphonicNotes(newlyStruckMidis, 0.8, strictPianoMidis ?? []);
        }
      },
      onEngineChanged: (eng) => setPolyEngine(eng),
      onError: (msg) => { if (request === microphoneRequestRef.current) setMicError(msg); },
    });
    detector.sensitivity = micSensitivity;
    detector.preferNeuralWs = Boolean(API_BASE) && preferNeuralWs;
    try {
      await detector.start();
      if (request !== microphoneRequestRef.current) {
        detector.stop();
        return;
      }
      detectorRef.current = detector;
      setMicActive(true);
      setCoachHint({
        tone: "neutral",
        text: API_BASE ? "麥克風已啟動，請彈奏譜面上的音符。" : "本機收音已啟動，請彈奏譜面上的音符。",
      });
    } catch {
      if (request === microphoneRequestRef.current) setMicActive(false);
    }
  }, [handlePolyphonicNotes, micSensitivity, preferNeuralWs, stopMicrophone]);

  useEffect(() => {
    detectorRef.current?.setSensitivity(micSensitivity);
  }, [micSensitivity]);

  // Web MIDI Lifecycle
  const stopMidi = useCallback(() => {
    midiControllerRef.current?.disconnect();
    midiControllerRef.current = null;
    setActiveKeys([]);
  }, []);

  const startMidi = useCallback(async () => {
    setMidiError(null);
    stopMidi();
    const ctrl = new WebMidiController({
      onNoteOn: (midi, vel) => {
        setActiveKeys((prev) => Array.from(new Set([...prev, midi])));
        handlePolyphonicNotes([midi], vel);
      },
      onNoteOff: (midi) => {
        setActiveKeys((prev) => prev.filter((k) => k !== midi));
      },
      onPedalChange: (down) => {
        setPedalDown(down);
        pianoSynth.setSustainPedal(down);
      },
      onDevicesChanged: (devs) => setMidiDevices(devs),
      onError: (msg) => setMidiError(msg),
    });
    midiControllerRef.current = ctrl;
    const devs = await ctrl.connect();
    if (devs.length > 0) {
      setCoachHint({
        tone: "success",
        text: `已連線電鋼琴：${devs.map((d) => d.name).join("、")}，直接雙手彈奏即可。`,
      });
    }
  }, [handlePolyphonicNotes, stopMidi]);

  const handleSwitchInput = async (next: InputSource) => {
    if (freePlayPhase !== "idle") stopAllPlaybackAndRecording();
    setInputSource(next);
    if (next === "mic") {
      stopMidi();
      await startMicrophone();
    } else if (next === "midi") {
      stopMicrophone();
      await startMidi();
    } else {
      stopMicrophone();
      stopMidi();
      setCoachHint({
        tone: "neutral",
        text: "試彈模式：可依序點擊左右手目標琴鍵，體驗雙手和弦對齊與糾錯。",
      });
    }
  };

  useEffect(() => {
    return () => {
      microphoneRequestRef.current++;
      detectorRef.current?.stop();
      midiControllerRef.current?.disconnect();
      demoTimersRef.current.forEach((id) => window.clearTimeout(id));
      freePlayTimersRef.current.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  // Expressive Demo Playback (with real Sustain Pedal, Dynamics, Hairpins, Staccato, Accent & Fermata!)
  const toggleDemoPlay = () => {
    if (isDemoPlaying) {
      demoTimersRef.current.forEach((id) => window.clearTimeout(id));
      demoTimersRef.current = [];
      pianoSynth.stopAllNotes();
      setPedalDown(false);
      setIsDemoPlaying(false);
      setActiveKeys([]);
      return;
    }

    const steps = parsedScore.steps;
    if (steps.length === 0) return;

    pianoSynth.stopAllNotes();
    setPedalDown(false);
    setIsDemoPlaying(true);
    const secPerBeat = 60 / Math.max(40, bpm);
    const baseBeat = steps[0].onsetBeats;

    steps.forEach((step, idx) => {
      const delayMs = Math.max(0, (step.onsetBeats - baseBeat) * secPerBeat * 1000);
      demoTimersRef.current.push(
        window.setTimeout(() => {
          setCurrentStepIndex(idx);

          if (step.pedalChange) {
            pianoSynth.repedal();
            setPedalDown(true);
          } else if (step.pedalDown) {
            if (!pianoSynth.isSustainPedalDown()) {
              pianoSynth.setSustainPedal(true);
            }
            setPedalDown(true);
          } else {
            if (pianoSynth.isSustainPedalDown()) {
              pianoSynth.setSustainPedal(false);
            }
            setPedalDown(false);
          }

          const midis = step.notes.map((n) => n.midi);
          setActiveKeys(midis);

          const holdSec = step.fermata
            ? Math.max(0.55, step.durationBeats * secPerBeat * 1.65)
            : step.staccato
            ? Math.max(0.12, step.durationBeats * secPerBeat * 0.45)
            : Math.max(0.25, step.durationBeats * secPerBeat * 0.94);

          pianoSynth.playChord(midis, holdSec, step.velocity, { staccato: step.staccato });
        }, delayMs)
      );
    });

    const last = steps[steps.length - 1];
    const fermataExtra = last.fermata ? last.durationBeats * secPerBeat * 650 : 0;
    const endMs = (last.onsetBeats - baseBeat + last.durationBeats) * secPerBeat * 1000 + 420 + fermataExtra;
    demoTimersRef.current.push(
      window.setTimeout(() => {
        pianoSynth.setSustainPedal(false);
        setPedalDown(false);
        setIsDemoPlaying(false);
        setActiveKeys([]);
      }, endMs)
    );
  };

  // Free Play Recording & Grading
  const clearFreePlayTimers = () => {
    freePlayTimersRef.current.forEach((id) => window.clearTimeout(id));
    freePlayTimersRef.current = [];
  };

  const startFreePlay = async () => {
    if (!parsedScore.steps.length || !recordingAvailable || freePlayPhaseRef.current !== "idle") return;
    freePlayPhaseRef.current = "countin";
    setFreePlayPhase("countin");
    const attempt = ++attemptRef.current;
    if (isDemoPlaying) toggleDemoPlay();

    setStepStatuses({});
    setCurrentStepIndex(0);
    setReport(null);
    recordedMidiNotesRef.current = [];
    recordedChunksRef.current = [];

    if (inputSource === "mic" && !detectorRef.current?.getMediaStream()) {
      await startMicrophone();
      if (attempt !== attemptRef.current) return;
      if (!detectorRef.current?.getMediaStream()) {
        stopAllPlaybackAndRecording();
        return;
      }
    }

    const beatMs = (60 / Math.max(40, bpm)) * 1000;
    const countBeats = Math.max(2, Math.round(parsedScore.beatsPerMeasure));

    for (let b = 0; b < countBeats; b++) {
      freePlayTimersRef.current.push(
        window.setTimeout(() => {
          setCountInBeat(b + 1);
          pianoSynth.playMetronomeClick(b === 0);
        }, b * beatMs)
      );
    }

    freePlayTimersRef.current.push(
      window.setTimeout(() => {
        setCountInBeat(0);
        recordStartTimeRef.current = performance.now();
        freePlayPhaseRef.current = "recording";
        setFreePlayPhase("recording");

        if (inputSource === "mic") {
          const stream = detectorRef.current?.getMediaStream();
          try {
            if (!stream) throw new Error("沒有可用的麥克風");
            const recorder = new MediaRecorder(stream);
            recordedChunksRef.current = [];
            recorder.ondataavailable = (event) => {
              if (event.data.size > 0) recordedChunksRef.current.push(event.data);
            };
            recorder.start();
            mediaRecorderRef.current = recorder;
          } catch {
            stopAllPlaybackAndRecording();
            setCoachHint({ tone: "error", text: "無法開始錄音，請重新連接麥克風，或改用 MIDI 評測。" });
            return;
          }
        }

        const steps = parsedScore.steps;
        const baseBeat = steps[0].onsetBeats;
        const totalBeats = steps[steps.length - 1].onsetBeats - baseBeat + steps[steps.length - 1].durationBeats;

        steps.forEach((step, idx) => {
          freePlayTimersRef.current.push(
            window.setTimeout(() => setCurrentStepIndex(idx), (step.onsetBeats - baseBeat) * beatMs)
          );
        });

        if (metronomeOn) {
          const numClicks = Math.ceil(totalBeats) + 2;
          for (let c = 0; c < numClicks; c++) {
            freePlayTimersRef.current.push(
              window.setTimeout(() => pianoSynth.playMetronomeClick(c % countBeats === 0), c * beatMs)
            );
          }
        }

        setCoachHint({
          tone: "neutral",
          text: "請跟著節拍演奏，彈完按「停止並批改」。",
        });
      }, countBeats * beatMs)
    );
  };

  const stopAndGradeFreePlay = async () => {
    if (freePlayPhaseRef.current !== "recording") return;
    const attempt = ++attemptRef.current;
    freePlayPhaseRef.current = "grading";
    clearFreePlayTimers();
    setCountInBeat(0);
    setFreePlayPhase("grading");
    setCoachHint({
      tone: "neutral",
      text: "正在分析音準與節奏…",
    });

    try {
      let evalReport: PracticeReport;
      if (inputSource === "mic" && mediaRecorderRef.current) {
        const recorder = mediaRecorderRef.current;
        const audioBlob = await new Promise<Blob>((resolve, reject) => {
          recorder.onerror = () => reject(new Error("錄音中斷，請重新開始評測。"));
          recorder.onstop = () => {
            resolve(new Blob(recordedChunksRef.current, { type: recorder.mimeType || "audio/webm" }));
          };
          if (recorder.state !== "inactive") recorder.stop();
          else resolve(new Blob(recordedChunksRef.current, { type: recorder.mimeType || "audio/webm" }));
        });
        if (attempt !== attemptRef.current) return;
        mediaRecorderRef.current = null;

        evalReport = await evaluateAudioRecording({
          audioBlob,
          musicxml,
          targetBpm: bpm,
          hand,
          startMeasure: loopStart,
          endMeasure: loopEnd,
        });
      } else {
        if (inputSource === "mic") throw new Error("沒有錄到聲音，請重新啟動收音。");
        const notes = recordedMidiNotesRef.current;
        if (!notes.length) throw new Error("這次沒有收到琴音，請在預備拍後開始彈奏。");
        evalReport = evaluatePractice(parsedScore.steps, notes, bpm);
      }

      if (attempt !== attemptRef.current) return;
      setReportScope(scope);
      setPreviousAssessment(rememberAssessment(JSON.stringify([scope, bpm, inputSource]), {
        pitchAccuracy: evalReport.pitch_accuracy,
        rhythmScore: evalReport.rhythm_score,
        }));

      const newStatuses: Record<number, StepVisualStatus> = {};
      evalReport.step_results.forEach((sr) => {
        newStatuses[sr.step_index] = sr.status;
      });
      setStepStatuses(newStatuses);
      setReport(evalReport);
      setReportModalOpen(true);
      setCoachHint({
        tone: evalReport.overall_score >= 80 ? "success" : "error",
        text: `批改完成：${Math.round(evalReport.overall_score)} 分（音準 ${evalReport.pitch_accuracy}%）`,
      });
    } catch (err) {
      if (attempt !== attemptRef.current) return;
      setCoachHint({
        tone: "error",
        text: err instanceof Error ? err.message : "評測失敗，請確認 Python 後端服務運行中。",
      });
    } finally {
      if (attempt === attemptRef.current) {
        freePlayPhaseRef.current = "idle";
        setFreePlayPhase("idle");
      }
    }
  };

  const handleSelectTextbookScore = async (tb: TextbookScore) => {
    const request = ++scoreRequestRef.current;
    stopAllPlaybackAndRecording();
    setLoopStart(undefined);
    setLoopEnd(undefined);
    setHand("both");
    setReport(null);
    setReportModalOpen(false);
    try {
      const xml = await fetchTextbookMusicXml(tb.file);
      if (request !== scoreRequestRef.current) return false;
      setActiveScoreId(tb.id);
      setScoreTitle(tb.title);
      setMusicxml(xml);
      setBpm(tb.bpm);
      return true;
    } catch {
      if (request === scoreRequestRef.current) setCoachHint({ tone: "error", text: `載入《${tb.title}》失敗` });
      return false;
    }
  };

  const handleDeleteSavedScore = async (id: string) => {
    try {
      await (isLocalScore(id) ? deleteLocalScore(id) : deleteSavedScore(id));
      setSavedScores((prev) => prev.filter((s) => s.id !== id));
      if (activeScoreId === id) {
        setActiveScoreId(DEFAULT_SCORE.id);
        setScoreTitle(DEFAULT_SCORE.title);
        setMusicxml(DEFAULT_SCORE.musicxml);
        setBpm(DEFAULT_SCORE.bpm);
      }
    } catch {
      setCoachHint({ tone: "error", text: "刪除掃描樂譜失敗" });
    }
  };

  const handleSkipStep = useCallback(() => {
    if (modeRef.current !== "wait") return;
    const steps = stepsRef.current;
    const idx = stepIndexRef.current;
    if (idx >= steps.length) return;
    matchedInCurrentStepRef.current.clear();
    setMatchedInStep([]);
    setStepStatuses((prev) => ({ ...prev, [idx]: prev[idx] ?? "missed" }));
    if (idx + 1 < steps.length) {
      setCurrentStepIndex(idx + 1);
      setCoachHint({ tone: "neutral", text: "已跳過此拍" });
    } else if (isLoopActiveRef.current) {
      setCoachHint({ tone: "success", text: "完成一輪 · 自動循環！" });
      if (loopRestartTimerRef.current) window.clearTimeout(loopRestartTimerRef.current);
      loopRestartTimerRef.current = window.setTimeout(() => {
        matchedInCurrentStepRef.current.clear();
        setMatchedInStep([]);
        setStepStatuses({});
        setCurrentStepIndex(0);
        setLoopRound((r) => r + 1);
        setCoachHint({ tone: "neutral", text: "繼續下一輪循環" });
      }, 500);
    } else {
      setWaitCompleted(true);
    }
  }, []);

  const handlePrevStep = useCallback(() => {
    if (modeRef.current !== "wait") return;
    const idx = stepIndexRef.current;
    if (idx <= 0) return;
    matchedInCurrentStepRef.current.clear();
    setMatchedInStep([]);
    setWaitCompleted(false);
    setCurrentStepIndex(idx - 1);
    setCoachHint({ tone: "neutral", text: "回到上一拍" });
  }, []);

  // Convenient single-hand keyboard shortcuts when sitting at the piano (Space / Arrows / R)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (uploadOpen || libraryOpen || reportModalOpen) return;
      const target = e.target;
      if (target instanceof HTMLElement && target.closest("button, input, textarea, select, a, [contenteditable], [role=button]")) return;
      if (e.altKey || e.ctrlKey || e.metaKey || freePlayPhase !== "idle") return;

      if (e.code === "Space") {
        e.preventDefault();
        toggleDemoPlay();
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        handleSkipStep();
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        handlePrevStep();
      } else if (e.key === "r" || e.key === "R") {
        e.preventDefault();
        resetPractice();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [uploadOpen, libraryOpen, reportModalOpen, handleSkipStep, handlePrevStep, resetPractice, isDemoPlaying, bpm, parsedScore.steps, freePlayPhase]);

  const handleSelectScore = async (id: string) => {
    const request = ++scoreRequestRef.current;
    stopAllPlaybackAndRecording();
    setLoopStart(undefined);
    setLoopEnd(undefined);
    setHand("both");
    setReport(null);
    setReportModalOpen(false);

    const sample = SAMPLE_SCORES.find((s) => s.id === id);
    if (sample) {
      setActiveScoreId(sample.id);
      setScoreTitle(sample.title);
      setMusicxml(sample.musicxml);
      setBpm(sample.bpm);
      return true;
    }

    const textbook = TEXTBOOK_SCORES.find((t) => t.id === id);
    if (textbook) {
      return handleSelectTextbookScore(textbook);
    }

    try {
      const saved = await (isLocalScore(id) ? getLocalScore(id) : getSavedScore(id));
      if (request !== scoreRequestRef.current) return false;
      setActiveScoreId(saved.id);
      setScoreTitle(saved.title);
      setMusicxml(saved.musicxml);
      setBpm("bpm" in saved ? Math.max(40, Math.min(144, Math.round(Number(saved.bpm) || 80))) : 80);
      return true;
    } catch {
      if (request === scoreRequestRef.current) setCoachHint({ tone: "error", text: "讀取已儲存樂譜失敗。" });
      return false;
    }
  };

  const handleResume = async () => {
    if (!resume || !await handleSelectScore(resume.scoreId)) return;
    setHand(resume.hand);
    setBpm(resume.bpm);
    setLoopStart(resume.loopStart);
    setLoopEnd(resume.loopEnd);
    setResumeTarget(resume);
    setResume(undefined);
  };

  const handleSelectMeasure = (measure: number) => {
    const idx = parsedScore.steps.findIndex((s) => s.measure === measure);
    if (idx >= 0) {
      setCurrentStepIndex(idx);
      matchedInCurrentStepRef.current.clear();
      setMatchedInStep([]);
      setCoachHint({ tone: "neutral", text: `已跳至第 ${measure} 小節。` });
    }
  };

  const handlePracticeHotspotMeasure = (measure: number, nextHand = hand) => {
    setMode("wait");
    setHand(nextHand);
    setBpm((current) => Math.max(40, Math.round(current * 0.8)));
    setLoopStart(measure);
    setLoopEnd(measure);
    setCurrentStepIndex(0);
    setStepStatuses({});
    setCoachHint({ tone: "neutral", text: `已鎖定第 ${measure} 小節反覆單練。` });
  };

  // Current target keys & sustaining notes
  const currentStep = parsedScore.steps[currentStepIndex];
  const matchedSet = useMemo(() => new Set(matchedInStep), [matchedInStep]);

  const targetKeys = useMemo(() => {
    if (!currentStep || waitCompleted) return [];
    return currentStep.notes.map((n) => ({
      midi: n.midi,
      staff: n.staff,
      hit: matchedSet.has(n.midi),
    }));
  }, [currentStep, waitCompleted, matchedSet]);

  const keyboardRange = useMemo(() => {
    if (parsedScore.steps.length === 0) return { min: 48, max: 84 };
    const allMidis = parsedScore.steps.flatMap((s) => s.notes.map((n) => n.midi));
    const minC = Math.max(21, Math.floor((Math.min(...allMidis) - 3) / 12) * 12);
    const maxC = Math.min(108, Math.ceil((Math.max(...allMidis) + 4) / 12) * 12);
    if (maxC - minC < 36) {
      return { min: Math.max(36, minC), max: Math.min(96, Math.max(36, minC) + 36) };
    }
    return { min: minC, max: maxC };
  }, [parsedScore.steps]);

  const progressPercent =
    parsedScore.steps.length > 0
      ? Math.round(
          ((waitCompleted ? parsedScore.steps.length : currentStepIndex) / parsedScore.steps.length) * 100
        )
      : 0;

  return (
    <div className="min-h-screen flex flex-col bg-[#F4EFE6] text-[#1A1816]">
      <a href="#practice-workspace" className="sr-only focus:not-sr-only focus:absolute focus:z-40 focus:bg-[#FFFDF8] focus:p-3">跳到練習區</a>
      {/* Minimal Editorial Top Header */}
      <header className="sticky top-0 z-30 bg-[#F4EFE6]/92 backdrop-blur-md border-b border-[#E2D9C8]">
        <div className="max-w-7xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-3.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#1A1816] text-[#E8C58E] flex items-center justify-center font-editorial font-bold text-sm shrink-0">
              琴
            </div>
            <div className="min-w-0">
              <h1 className="font-editorial text-lg font-bold tracking-tight text-[#1A1816] leading-none">
                鋼琴陪練師
              </h1>
              <p className="text-[11px] text-[#7A7165] mt-0.5 hidden sm:block">
                讀譜、跟彈與分段練習
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <select
              value={activeScoreId}
              onChange={(e) => void handleSelectScore(e.target.value)}
              aria-label="選擇練習樂譜"
              className="hidden sm:block sm:max-w-[240px] px-3 py-2 rounded-xl border border-[#D8CEBC] bg-[#FFFDF8] text-xs sm:text-sm font-medium text-[#1A1816] focus:border-[#A67232] cursor-pointer"
            >
              <optgroup label="快速體驗（雙手示範）">
                {SAMPLE_SCORES.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </optgroup>
              {TEXTBOOK_BOOKS.map((book) => (
                <optgroup key={book.id} label={`${book.name}（${book.level}）`}>
                  {TEXTBOOK_SCORES.filter((t) => t.bookId === book.id).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </optgroup>
              ))}
              {savedScores.length > 0 && (
                <optgroup label="我的樂譜">
                  {savedScores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            <button
              type="button"
              onClick={() => setLibraryOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#D8CEBC] bg-[#FFFDF8] hover:bg-[#EFE9DD] text-[#1A1816] text-xs sm:text-sm font-medium transition cursor-pointer shrink-0"
            >
              <BookOpen className="w-3.5 h-3.5 text-[#A67232]" />
              <span>{TEXTBOOK_SCORES.length ? "教本曲庫" : "我的樂譜"}</span>
              <span className="hidden md:inline text-[11px] text-[#7A7165] tabular-nums">
                {TEXTBOOK_SCORES.length || ""}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setUploadOpen(true)}
              className="inline-flex items-center gap-1.5 px-3.5 sm:px-4 py-2 rounded-xl bg-[#1A1816] hover:bg-[#332E29] text-[#FAF6EE] text-xs sm:text-sm font-medium transition cursor-pointer shrink-0"
            >
              <Upload className="w-3.5 h-3.5 text-[#E8C58E]" aria-hidden="true" />
              <span>匯入樂譜</span>
            </button>
          </div>
        </div>
      </header>

      {/* Main Studio Workspace */}
      <main id="practice-workspace" className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-8 py-5 space-y-4">
        {resume && (
          <button type="button" onClick={() => void handleResume()} className="piano-press flex w-full items-center gap-2 rounded-xl border border-[#DFD6C5] bg-[#FFFDF8] px-4 py-3 text-left text-sm hover:bg-[#FAF6EE]">
            <RotateCcw className="size-4 shrink-0 text-[#875A24]" aria-hidden="true" />
            <span className="shrink-0 font-semibold">繼續上次練習</span>
            <span className="min-w-0 truncate text-[#6C6458]">{resume.title} · 第 {resume.measure} 小節</span>
          </button>
        )}
        {/* Clean Single-Row Studio Transport Bar */}
        <section className="bg-[#FFFDF8] rounded-2xl border border-[#DFD6C5] shadow-[0_2px_14px_rgba(26,24,22,0.04)] px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            {/* Left Group: Mode + Hand */}
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="inline-flex p-0.5 rounded-xl bg-[#EFE9DD] border border-[#E2D9C8]">
                <button
                  type="button"
                  onClick={() => {
                    stopAllPlaybackAndRecording();
                    setStepStatuses({});
                    setMode("wait");
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    mode === "wait"
                      ? "bg-[#1A1816] text-[#FAF6EE]"
                      : "text-[#6C6458] hover:text-[#1A1816]"
                  }`}
                >
                  逐音等待
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopAllPlaybackAndRecording();
                    setMode("freeplay");
                    setCoachHint({
                      tone: "neutral",
                      text: "按下「開始評測」照節拍雙手彈完，AI 將逐音批改。",
                    });
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    mode === "freeplay"
                      ? "bg-[#1A1816] text-[#FAF6EE]"
                      : "text-[#6C6458] hover:text-[#1A1816]"
                  }`}
                >
                  連彈評測
                </button>
              </div>

              {parsedScore.hasTwoHands && (
                <div className="inline-flex p-0.5 rounded-xl bg-[#EFE9DD] border border-[#E2D9C8]">
                  {(
                    [
                      { id: "both", label: "雙手" },
                      { id: "right", label: "右手" },
                      { id: "left", label: "左手" },
                    ] as const
                  ).map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setHand(item.id)}
                      className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                        hand === item.id
                          ? "bg-[#FFFDF8] text-[#1A1816] shadow-xs"
                          : "text-[#6C6458] hover:text-[#1A1816]"
                      }`}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}

              {/* Input Source */}
              <div className="inline-flex p-0.5 rounded-xl bg-[#EFE9DD] border border-[#E2D9C8]">
                <button
                  type="button"
                  onClick={() => void handleSwitchInput("mic")}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    inputSource === "mic"
                      ? "bg-[#2E6B54] text-white"
                      : "text-[#6C6458] hover:text-[#1A1816]"
                  }`}
                >
                  {micActive ? <Mic className="w-3.5 h-3.5" /> : <MicOff className="w-3.5 h-3.5" />}
                  {STATIC_SITE ? "麥克風" : "AI 複音收音"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSwitchInput("midi")}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    inputSource === "midi"
                      ? "bg-[#A67232] text-white"
                      : "text-[#6C6458] hover:text-[#1A1816]"
                  }`}
                >
                  <Usb className="w-3.5 h-3.5" />
                  MIDI
                  {midiDevices.length > 0 && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                </button>
                <button
                  type="button"
                  onClick={() => void handleSwitchInput("virtual")}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold transition cursor-pointer ${
                    inputSource === "virtual"
                      ? "bg-[#FFFDF8] text-[#1A1816] shadow-xs"
                      : "text-[#6C6458] hover:text-[#1A1816]"
                  }`}
                >
                  <Keyboard className="w-3.5 h-3.5" />
                  試彈
                </button>
              </div>
            </div>

            {/* Right Group: BPM + Demo + Primary Transport + Settings */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center rounded-xl border border-[#DFD6C5] bg-[#FAF6EE] px-1.5 py-1 text-xs">
                <button
                  type="button"
                  onClick={() => setBpm((b) => Math.max(40, b - 4))}
                  className="p-1 text-[#6C6458] hover:text-[#1A1816] cursor-pointer"
                  title="放慢速度"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <span className="px-2 font-semibold tabular-nums text-[#1A1816]">{bpm} BPM</span>
                <button
                  type="button"
                  onClick={() => setBpm((b) => Math.min(144, b + 4))}
                  className="p-1 text-[#6C6458] hover:text-[#1A1816] cursor-pointer"
                  title="加快速度"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              <button
                type="button"
                onClick={toggleDemoPlay}
                disabled={freePlayPhase !== "idle"}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition cursor-pointer disabled:opacity-40 ${
                  isDemoPlaying
                    ? "bg-[#FAF2E3] border-[#D8B477] text-[#875A24]"
                    : "bg-[#FFFDF8] border-[#DFD6C5] text-[#3C362E] hover:bg-[#FAF6EE]"
                }`}
              >
                {isDemoPlaying ? <Square className="w-3 h-3" /> : <Volume2 className="w-3.5 h-3.5" />}
                {isDemoPlaying ? "停止" : "試聽"}
              </button>

              {mode === "freeplay" ? (
                freePlayPhase === "idle" ? (
                  <button
                    type="button"
                    disabled={!recordingAvailable}
                    onClick={() => void startFreePlay()}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-[#B8423A] hover:bg-[#9E352E] text-white cursor-pointer disabled:opacity-50"
                  >
                    <CircleDot className="w-3.5 h-3.5" />
                    {recordingAvailable ? "開始評測" : "錄音批改需本機版"}
                  </button>
                ) : freePlayPhase === "grading" ? (
                  <button
                    type="button"
                    disabled
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-[#1A1816] text-[#FAF6EE] opacity-80"
                  >
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    批改中...
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => freePlayPhase === "countin" ? stopAllPlaybackAndRecording() : void stopAndGradeFreePlay()}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-semibold bg-[#1A1816] text-white cursor-pointer"
                  >
                    <Square className="w-3 h-3" />
                    {freePlayPhase === "countin" ? `取消預備拍 ${countInBeat}` : "停止並批改"}
                  </button>
                )
              ) : (
                <button
                  type="button"
                  onClick={resetPractice}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#FFFDF8] border border-[#DFD6C5] text-[#3C362E] hover:bg-[#FAF6EE] cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  重來
                </button>
              )}

              {mode === "wait" && loopStart !== undefined && loopEnd !== undefined && recordingAvailable && (
                <button type="button" onClick={() => {
                  setMode("freeplay");
                  void startFreePlay();
                }} className="piano-press rounded-xl border border-[#DFD6C5] bg-[#FFFDF8] px-3 py-1.5 text-xs font-semibold hover:bg-[#FAF6EE]">重測這段</button>
              )}
              {report && (
                <button
                  type="button"
                  onClick={() => setReportModalOpen(true)}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#EEF6F1] border border-[#BDD8C9] text-[#2E6B54] hover:bg-[#E1EFE7] cursor-pointer tabular-nums"
                >
                  報告 {Math.round(report.overall_score)}分
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowSettingsDrawer((v) => !v)}
                className={`p-2 rounded-xl border transition cursor-pointer ${
                  showSettingsDrawer
                    ? "bg-[#1A1816] border-[#1A1816] text-[#FAF6EE]"
                    : "bg-[#FFFDF8] border-[#DFD6C5] text-[#5C544A] hover:bg-[#FAF6EE]"
                }`}
                aria-label="分段循環、唱名與收音設定"
                aria-expanded={showSettingsDrawer}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* Collapsible Secondary Controls Drawer (keeps main view museum-clean!) */}
          {showSettingsDrawer && (
            <div className="mt-3 pt-3 border-t border-[#EAE2D2] flex flex-wrap items-center justify-between gap-4 text-xs text-[#5C544A]">
              <div className="flex flex-wrap items-center gap-4">
                <div className="inline-flex items-center gap-1.5">
                  <span className="font-medium">分段循環：</span>
                  <select
                    value={loopStart ?? ""}
                    onChange={(e) => {
                      const v = e.target.value ? Number(e.target.value) : undefined;
                      setLoopStart(v);
                      if (v !== undefined && (loopEnd === undefined || loopEnd < v)) setLoopEnd(v);
                    }}
                    className="bg-[#FAF6EE] border border-[#D8CEBC] rounded-lg px-2 py-1 text-[#1A1816] cursor-pointer"
                  >
                    <option value="">全曲</option>
                    {Array.from({ length: parsedScore.totalMeasures }, (_, i) => i + 1).map((m) => (
                      <option key={m} value={m}>
                        第 {m} 小節
                      </option>
                    ))}
                  </select>
                  {loopStart !== undefined && (
                    <>
                      <span>至</span>
                      <select
                        value={loopEnd ?? loopStart}
                        onChange={(e) => setLoopEnd(Number(e.target.value))}
                        className="bg-[#FAF6EE] border border-[#D8CEBC] rounded-lg px-2 py-1 text-[#1A1816] cursor-pointer"
                      >
                        {Array.from(
                          { length: Math.max(1, parsedScore.totalMeasures - loopStart + 1) },
                          (_, i) => loopStart + i
                        ).map((m) => (
                          <option key={m} value={m}>
                            第 {m} 小節
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          setLoopStart(undefined);
                          setLoopEnd(undefined);
                        }}
                        className="text-[#A67232] hover:underline cursor-pointer"
                      >
                        清除
                      </button>
                    </>
                  )}
                </div>

                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={showSolfege}
                    onChange={(e) => setShowSolfege(e.target.checked)}
                    className="accent-[#1A1816]"
                  />
                  <span>顯示唱名 (Do/Re/Mi)</span>
                </label>

                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={metronomeOn}
                    onChange={(e) => setMetronomeOn(e.target.checked)}
                    className="accent-[#1A1816]"
                  />
                  <span>連彈節拍器</span>
                </label>

                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={preferNeuralWs}
                    onChange={(e) => {
                      const nextVal = e.target.checked;
                      setPreferNeuralWs(nextVal);
                      if (micActive) {
                        void stopMicrophone();
                      }
                    }}
                    className="accent-[#2E6B54]"
                  />
                  <span>Basic Pitch AI 雙手複音串流（推薦）</span>
                </label>
              </div>

              <div className="flex items-center gap-2">
                <span>收音靈敏度</span>
                <input
                  type="range"
                  min={0.2}
                  max={0.9}
                  step={0.05}
                  value={micSensitivity}
                  onChange={(e) => setMicSensitivity(Number(e.target.value))}
                  className="w-24 accent-[#2E6B54] cursor-pointer"
                />
                <span className="tabular-nums w-8 text-right">{Math.round(micSensitivity * 100)}%</span>
              </div>
            </div>
          )}

          {(micError || midiError) && (
            <div className="mt-2.5 text-xs text-[#B8423A] bg-[#FBECEB] border border-[#EABFB9] rounded-xl px-3 py-2">
              {micError || midiError}
            </div>
          )}
        </section>

        {/* Fixed-Height Non-Jumping Live Two-Hand Stage Strip */}
        <section className="h-12 bg-[#FFFDF8] rounded-2xl border border-[#DFD6C5] px-4 sm:px-5 flex items-center justify-between gap-3 overflow-hidden">
          {/* Left: Expected Notes in Current Chord */}
          <div className="flex items-center gap-2 min-w-0 overflow-hidden">
            {currentStep && !waitCompleted && mode === "wait" ? (
              <>
                <span className="text-[11px] font-semibold text-[#7A7165] shrink-0">
                  應彈
                </span>
                <div className="flex items-center gap-1.5 overflow-x-auto flex-nowrap">
                  {currentStep.notes.map((n) => {
                    const hit = matchedSet.has(n.midi);
                    const isLeft = n.staff === 2;
                    return (
                      <span
                        key={`${n.staff}-${n.midi}`}
                        className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-semibold border transition shrink-0 ${
                          hit
                            ? "bg-[#2E6B54] border-[#2E6B54] text-white"
                            : isLeft
                            ? "bg-[#EEF6F1] border-[#BDD8C9] text-[#235743]"
                            : "bg-[#FAF2E3] border-[#E6CFA8] text-[#875A24]"
                        }`}
                      >
                        {hit && <Check className="w-3 h-3" />}
                        <span className="opacity-75">{isLeft ? "左" : "右"}</span>
                        {midiToFriendlyLabel(n.midi, showSolfege)}
                      </span>
                    );
                  })}
                  {currentStep.sustainingMidis.length > 0 && (
                    <span className="hidden sm:inline-block text-[11px] px-2 py-0.5 rounded-lg bg-[#F4EFE6] text-[#7A7165] border border-[#E2D9C8] shrink-0">
                      延音 {currentStep.sustainingMidis.map((m) => midiToFriendlyLabel(m, false)).join(" ")}
                    </span>
                  )}
                </div>
              </>
            ) : waitCompleted && mode === "wait" ? (
              <div className="flex items-center gap-2.5 text-xs font-semibold text-[#2E6B54]">
                <span>
                  完成全曲 · 正確率{" "}
                  {parsedScore.steps.length > 0
                    ? Math.max(
                        0,
                        Math.round(
                          (parsedScore.steps.length / (parsedScore.steps.length + waitMistakes)) * 100
                        )
                      )
                    : 100}
                  %（錯音 {waitMistakes}）
                </span>
                <button
                  type="button"
                  onClick={resetPractice}
                  className="px-2.5 py-0.5 rounded-md bg-[#2E6B54] text-white hover:bg-[#235743] cursor-pointer"
                >
                  再練一次
                </button>
                <button
                  type="button"
                  onClick={() => {
                    resetPractice();
                    setMode("freeplay");
                  }}
                  className="px-2.5 py-0.5 rounded-md border border-[#BDD8C9] bg-[#EEF6F1] text-[#235743] hover:bg-[#E1EFE7] cursor-pointer"
                >
                  挑戰連彈評測
                </button>
              </div>
            ) : (
              <span
                className={`text-xs sm:text-sm font-medium truncate ${
                  coachHint.tone === "success"
                    ? "text-[#2E6B54]"
                    : coachHint.tone === "error"
                    ? "text-[#B8423A]"
                    : "text-[#4A433A]"
                }`}
              >
                {coachHint.text}
              </span>
            )}
          </div>

          {/* Right: Compact Fixed-Slot Status, Skip, & Mic Readout */}
          <div className="flex items-center gap-2.5 text-xs shrink-0">
            {currentStep && !waitCompleted && mode === "wait" && coachHint.tone !== "neutral" && (
              <span
                className={`px-2.5 py-0.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
                  coachHint.tone === "error"
                    ? "bg-[#FBECEB] text-[#B8423A] border border-[#EABFB9]"
                    : "bg-[#EEF6F1] text-[#2E6B54] border border-[#C3DEC9]"
                }`}
              >
                {coachHint.text}
              </span>
            )}

            {mode === "wait" && !waitCompleted && (
              <button
                type="button"
                onClick={handleSkipStep}
                title="跳過這顆音（快捷鍵 →）"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[#DFD6C5] bg-[#FAF6EE] hover:bg-[#EFE9DD] text-[11px] font-medium text-[#5C544A] cursor-pointer"
              >
                <SkipForward className="w-3 h-3" />
                跳過
              </button>
            )}

            {loopStart !== undefined && loopEnd !== undefined && mode === "wait" && (
              <span className="hidden sm:inline-block px-2 py-0.5 rounded-md bg-[#FAF2E3] border border-[#E6CFA8] text-[11px] font-semibold text-[#875A24] tabular-nums">
                第 {loopRound} 輪
              </span>
            )}

            {inputSource === "mic" && (
              <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-lg bg-[#FAF6EE] border border-[#E2D9C8]">
                <Waves className={`w-3.5 h-3.5 ${micActive ? "text-[#2E6B54]" : "text-[#9A9082]"}`} />
                <div className="w-10 h-1.5 rounded-full bg-[#E5DDD0] overflow-hidden">
                  <div
                    className="h-full origin-left bg-[#2E6B54] motion-safe:transition-transform motion-safe:duration-75"
                    style={{ transform: `scaleX(${Math.min(1, micLevel)})` }}
                  />
                </div>
                <span className="text-[11px] font-semibold text-[#1A1816] tabular-nums max-w-[90px] truncate">
                  {activeKeys.length > 0
                    ? activeKeys.map((m) => midiToFriendlyLabel(m, false)).join(" ")
                    : "待收音"}
                </span>
                <span className="hidden lg:inline text-[10px] text-[#7A7165] border-l border-[#DFD6C5] pl-1.5">
                  {polyEngine === "neural-ws"
                    ? `AI${polyLatencyMs !== null ? ` ${polyLatencyMs}ms` : ""}`
                    : "本地"}
                </span>
              </div>
            )}

            <div className="flex items-center gap-2 text-[11px] text-[#6C6458] tabular-nums">
              {mode === "wait" && (
                <span>
                  <strong className="text-[#1A1816]">{progressPercent}%</strong>
                  {waitMistakes > 0 && <span className="ml-1.5 text-[#B8423A]">錯 {waitMistakes}</span>}
                </span>
              )}
              <span
                title={
                  pianoAudioReady
                    ? "Yamaha C5 平台鋼琴真實取樣音色已就緒"
                    : "載入平台鋼琴音色中..."
                }
                className="hidden xl:inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#FAF6EE] border border-[#E5DDD0] text-[10px] text-[#6C6458]"
              >
                <span className={`w-1.5 h-1.5 rounded-full ${pianoAudioReady ? "bg-[#A67232]" : "bg-[#C7BFB1]"}`} />
                {pianoAudioReady ? "Yamaha C5 音色" : "載入音色..."}
              </span>
              {!STATIC_SITE && <span
                title={backendHealth?.status === "ok" ? "AI 複音與掃描後端已連線" : "後端未連線"}
                className={`w-2 h-2 rounded-full ${
                  backendHealth?.status === "ok" ? "bg-[#2E6B54]" : "bg-[#C4842D]"
                }`}
              />}
            </div>
          </div>
        </section>

        {/* Hero Sheet Music Stage */}
        <SheetMusicViewer
          musicxml={musicxml}
          steps={parsedScore.steps}
          currentStepIndex={currentStepIndex}
          stepStatuses={stepStatuses}
          noteEvaluations={scope === reportScope ? report?.step_results : undefined}
          loopStart={loopStart}
          loopEnd={loopEnd}
          onSelectMeasure={handleSelectMeasure}
        />

        {/* Sculpted Grand Piano Keybed */}
        <PianoKeyboard
          minMidi={keyboardRange.min}
          maxMidi={keyboardRange.max}
          targetKeys={targetKeys}
          sustainingKeys={currentStep?.sustainingMidis ?? []}
          activeKeys={activeKeys}
          wrongKeys={wrongKeys}
          correctKeys={correctKeys}
          showSolfege={showSolfege}
          pedalDown={pedalDown}
          scorePedalHint={!isDemoPlaying && Boolean(currentStep?.pedalDown)}
          currentDynamic={currentStep?.dynamicLabel}
          onTogglePedal={() => {
            const next = !pedalDown;
            setPedalDown(next);
            pianoSynth.setSustainPedal(next);
          }}
          onKeyPress={(midi) => {
            if (isDemoPlaying) {
              demoTimersRef.current.forEach((id) => window.clearTimeout(id));
              demoTimersRef.current = [];
              setIsDemoPlaying(false);
            }
            const vel = currentStep?.velocity ?? 0.76;
            pianoSynth.playNote(midi, 0.75, vel);
            setActiveKeys((prev) => Array.from(new Set([...prev, midi])));
            handlePolyphonicNotes([midi], vel);
          }}
          onKeyRelease={(midi) => {
            setActiveKeys((prev) => prev.filter((k) => k !== midi));
          }}
        />
      </main>

      {/* Modals */}
      {uploadOpen && (
        <UploadModal
          onClose={() => setUploadOpen(false)}
          backendOnline={Boolean(backendHealth?.homr_available)}
          onScoreReady={(title, xml, savedId, tempo) => {
            scoreRequestRef.current++;
            stopAllPlaybackAndRecording();
            setReport(null);
            setReportModalOpen(false);
            setScoreTitle(title);
            setMusicxml(xml);
            setLoopStart(undefined);
            setLoopEnd(undefined);
            setHand("both");
            setMode("wait");
            setBpm(Math.max(40, Math.min(144, Math.round(tempo || 80))));
            setActiveScoreId(savedId);
            void refreshSavedScores();
          }}
        />
      )}

      <PracticeReportModal
        report={reportModalOpen ? report : null}
        scoreTitle={scoreTitle}
        previousAssessment={previousAssessment}
        canPracticeHands={parsedScore.hasTwoHands}
        onClose={() => setReportModalOpen(false)}
        onPracticeMeasure={handlePracticeHotspotMeasure}
      />

      <TextbookLibraryModal
        open={libraryOpen}
        activeScoreId={activeScoreId}
        savedScores={savedScores}
        onClose={() => setLibraryOpen(false)}
        onSelectTextbook={(tb) => void handleSelectTextbookScore(tb)}
        onSelectSample={(id) => void handleSelectScore(id)}
        onSelectSaved={(s) => void handleSelectScore(s.id)}
        onDeleteSaved={(id) => void handleDeleteSavedScore(id)}
      />
      <footer className="mx-auto px-4 pb-4 text-xs text-[#6C6458]">
        <a className="underline underline-offset-4" href={`${ASSET_BASE}/credits.txt`}>鋼琴音色與樂譜來源</a>
      </footer>
    </div>
  );
}
