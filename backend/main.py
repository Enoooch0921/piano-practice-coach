from __future__ import annotations

import asyncio
import json
import re
import time
from pathlib import Path
from typing import Any

import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from alignment_service import align_and_evaluate, parse_musicxml_steps
from audio_service import (
    BASIC_PITCH_WINDOW_SAMPLES,
    RealtimePolyphonicSession,
    get_basic_pitch_model,
    has_basic_pitch,
    has_ffmpeg,
    infer_realtime_polyphonic_window,
    transcribe_piano_audio,
)
from omr_service import find_homr_binary, recognize_sheet_music

SCORES_DIR = Path(__file__).parent / "scores"
SCORES_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="鋼琴陪練師 API", version="0.2.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:3001",
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
async def warmup_models() -> None:
    """Warm up Basic Pitch ONNX on startup so the first real-time polyphonic chord is ~13ms."""
    if has_basic_pitch():
        try:
            await asyncio.to_thread(get_basic_pitch_model)
            dummy = np.zeros(BASIC_PITCH_WINDOW_SAMPLES, dtype=np.float32)
            await asyncio.to_thread(infer_realtime_polyphonic_window, dummy, 0.55)
        except Exception as exc:
            print(f"[startup] Basic Pitch warmup skipped: {exc}")


class EvaluateNotesRequest(BaseModel):
    musicxml: str
    played_notes: list[dict[str, Any]]
    target_bpm: float = 80.0
    hand: str = "both"
    start_measure: int | None = None
    end_measure: int | None = None


class SaveScoreRequest(BaseModel):
    title: str
    musicxml: str
    source: str = "omr"


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {
        "status": "ok",
        "homr_available": find_homr_binary() is not None,
        "basic_pitch_available": has_basic_pitch(),
        "realtime_polyphony_ws": has_basic_pitch(),
        "ffmpeg_available": has_ffmpeg(),
    }


@app.websocket("/ws/polyphonic")
async def ws_realtime_polyphonic(websocket: WebSocket) -> None:
    """
    Real-time two-hand polyphonic piano transcription over WebSocket using Basic Pitch ONNX.
    Uses per-session adaptive room noise floor + acoustic piano tonality gate + rising-edge onset tracker.
    """
    await websocket.accept()
    session = RealtimePolyphonicSession()
    sensitivity = 0.55

    try:
        while True:
            msg = await websocket.receive()
            if msg["type"] == "websocket.disconnect":
                break

            if msg.get("text"):
                try:
                    cfg = json.loads(msg["text"])
                    if "sensitivity" in cfg:
                        sensitivity = max(0.15, min(0.95, float(cfg["sensitivity"])))
                    if cfg.get("reset"):
                        session.reset()
                except Exception:
                    pass
                continue

            raw_bytes = msg.get("bytes")
            if not raw_bytes:
                continue

            chunk = np.frombuffer(raw_bytes, dtype=np.float32)
            if chunk.size == 0:
                continue

            if chunk.size >= BASIC_PITCH_WINDOW_SAMPLES:
                session.ring[:] = chunk[-BASIC_PITCH_WINDOW_SAMPLES:]
            else:
                session.ring[:-chunk.size] = session.ring[chunk.size:]
                session.ring[-chunk.size:] = chunk

            result = await asyncio.to_thread(
                infer_realtime_polyphonic_window,
                session.ring.copy(),
                sensitivity,
                session,
            )
            await websocket.send_json(result)
    except WebSocketDisconnect:
        return
    except Exception as exc:
        try:
            await websocket.send_json({"error": str(exc), "active_midis": [], "onset_midis": []})
        except Exception:
            pass


@app.post("/api/omr/recognize")
async def omr_recognize(
    file: UploadFile = File(...),
    page: int = Form(1),
) -> dict[str, Any]:
    raw_bytes = await file.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="上傳檔案是空的。")

    try:
        result = await recognize_sheet_music(raw_bytes, file.filename or "sheet.png", page=page)
        return result
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))


@app.post("/api/evaluate/audio")
async def evaluate_audio(
    audio: UploadFile = File(...),
    musicxml: str = Form(...),
    target_bpm: float = Form(80.0),
    hand: str = Form("both"),
    start_measure: int | None = Form(None),
    end_measure: int | None = Form(None),
) -> dict[str, Any]:
    raw_bytes = await audio.read()
    if not raw_bytes:
        raise HTTPException(status_code=400, detail="未收到錄音檔案。")

    try:
        transcription = await transcribe_piano_audio(raw_bytes, audio.filename or "recording.webm")
        report = align_and_evaluate(
            musicxml=musicxml,
            played_notes=transcription["notes"],
            target_bpm=target_bpm,
            hand=hand,
            start_measure=start_measure,
            end_measure=end_measure,
        )
        report["transcription_engine"] = transcription["engine"]
        report["transcription_ms"] = transcription["processing_ms"]
        report["detected_notes_count"] = len(transcription["notes"])
        return report
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"音訊評測失敗：{exc}")


@app.post("/api/evaluate/notes")
async def evaluate_notes(req: EvaluateNotesRequest) -> dict[str, Any]:
    try:
        report = align_and_evaluate(
            musicxml=req.musicxml,
            played_notes=req.played_notes,
            target_bpm=req.target_bpm,
            hand=req.hand,
            start_measure=req.start_measure,
            end_measure=req.end_measure,
        )
        report["transcription_engine"] = "direct-midi-or-realtime"
        return report
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"樂譜比對失敗：{exc}")


@app.get("/api/scores")
async def list_saved_scores() -> dict[str, Any]:
    items = []
    for meta_file in sorted(SCORES_DIR.glob("*.json"), reverse=True):
        try:
            meta = json.loads(meta_file.read_text(encoding="utf-8"))
            xml_file = SCORES_DIR / f"{meta['id']}.musicxml"
            if xml_file.exists():
                items.append(meta)
        except Exception:
            continue
    return {"scores": items}


@app.get("/api/scores/{score_id}")
async def get_saved_score(score_id: str) -> dict[str, Any]:
    safe_id = re.sub(r"[^a-zA-Z0-9_-]", "", score_id)
    meta_file = SCORES_DIR / f"{safe_id}.json"
    xml_file = SCORES_DIR / f"{safe_id}.musicxml"
    if not meta_file.exists() or not xml_file.exists():
        raise HTTPException(status_code=404, detail="找不到該樂譜。")
    meta = json.loads(meta_file.read_text(encoding="utf-8"))
    meta["musicxml"] = xml_file.read_text(encoding="utf-8")
    return meta


@app.post("/api/scores")
async def save_score(req: SaveScoreRequest) -> dict[str, Any]:
    _, stats = parse_musicxml_steps(req.musicxml)
    score_id = f"score_{int(time.time() * 1000)}"
    meta = {
        "id": score_id,
        "title": req.title.strip() or stats["title"],
        "source": req.source,
        "created_at": int(time.time()),
        "total_measures": stats["total_measures"],
        "total_notes": stats["total_notes"],
        "has_two_hands": stats["has_two_hands"],
        "time_signature": stats["time_signature"],
    }
    (SCORES_DIR / f"{score_id}.musicxml").write_text(req.musicxml, encoding="utf-8")
    (SCORES_DIR / f"{score_id}.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    return meta


@app.delete("/api/scores/{score_id}")
async def delete_score(score_id: str) -> dict[str, str]:
    safe_id = re.sub(r"[^a-zA-Z0-9_-]", "", score_id)
    for ext in (".json", ".musicxml"):
        p = SCORES_DIR / f"{safe_id}{ext}"
        if p.exists():
            p.unlink()
    return {"status": "deleted"}
