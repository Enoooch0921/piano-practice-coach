from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from import_full_textbooks import OUT_DIR, normalize_engraving, save_and_record

# MIDI -> (step, alter, octave) with flat preference for jazz/blues/F-major keys
SHARP_MAP = [("C", 0), ("C", 1), ("D", 0), ("D", 1), ("E", 0), ("F", 0), ("F", 1), ("G", 0), ("G", 1), ("A", 0), ("A", 1), ("B", 0)]
FLAT_MAP = [("C", 0), ("D", -1), ("D", 0), ("E", -1), ("E", 0), ("F", 0), ("G", -1), ("G", 0), ("A", -1), ("A", 0), ("B", -1), ("B", 0)]


def midi_to_pitch(midi: int, use_flats: bool = False) -> tuple[str, int, int]:
    octv = (midi // 12) - 1
    step, alter = (FLAT_MAP if use_flats else SHARP_MAP)[midi % 12]
    return step, alter, octv


def add_harmony(measure_el: ET.Element, symbol: str) -> None:
    """Attach standard MusicXML <harmony> chord symbol (rendered cleanly above the staff by OSMD)."""
    bass_str = None
    core = symbol
    if "/" in symbol:
        core, bass_str = symbol.split("/", 1)

    root_step = core[0].upper()
    rest = core[1:]
    root_alter = 0
    if rest.startswith("#"):
        root_alter = 1
        rest = rest[1:]
    elif rest.startswith("b"):
        root_alter = -1
        rest = rest[1:]

    kind_map = {
        "": ("major", ""),
        "m": ("minor", "m"),
        "7": ("dominant", "7"),
        "maj7": ("major-seventh", "maj7"),
        "m7": ("minor-seventh", "m7"),
        "m7b5": ("half-diminished", "m7b5"),
        "add9": ("major", "add9"),
        "sus4": ("suspended-fourth", "sus4"),
    }
    kind_val, kind_text = kind_map.get(rest, ("major", rest))

    h = ET.SubElement(measure_el, "harmony")
    r = ET.SubElement(h, "root")
    ET.SubElement(r, "root-step").text = root_step
    if root_alter != 0:
        ET.SubElement(r, "root-alter").text = str(root_alter)
    k = ET.SubElement(h, "kind", {"text": kind_text})
    k.text = kind_val

    if bass_str:
        b_step = bass_str[0].upper()
        b_alter = 1 if len(bass_str) > 1 and bass_str[1] == "#" else (-1 if len(bass_str) > 1 and bass_str[1] == "b" else 0)
        b = ET.SubElement(h, "bass")
        ET.SubElement(b, "bass-step").text = b_step
        if b_alter != 0:
            ET.SubElement(b, "bass-alter").text = str(b_alter)


def build_grand_staff_xml(
    title: str,
    measures_data: list[dict[str, Any]],
    *,
    beats: int = 4,
    beat_type: int = 4,
    fifths: int = 0,
    tempo: int = 80,
    use_flats: bool = False,
) -> str:
    """
    Build clean Grand Staff MusicXML from structured measure events.
    Each measure dict has:
      - harmonies: list of (onset_div, chord_symbol)  [divisions = 4 per quarter note, i.e. 16th resolution]
      - rh: list of (midis: list[int] | None, dur_div: int)  (None = rest)
      - lh: list of (midis: list[int] | None, dur_div: int)
    """
    divisions = 4  # 1 quarter note = 4 divisions, 1 eighth = 2, 1 sixteenth = 1
    measure_div = int(round(beats * (4.0 / beat_type) * divisions))

    root = ET.Element("score-partwise", {"version": "3.1"})
    work = ET.SubElement(root, "work")
    ET.SubElement(work, "work-title").text = title
    pl = ET.SubElement(root, "part-list")
    sp = ET.SubElement(pl, "score-part", {"id": "P1"})
    ET.SubElement(sp, "part-name").text = "Piano"
    part = ET.SubElement(root, "part", {"id": "P1"})

    def emit_voice(m_el: ET.Element, events: list[tuple[list[int] | None, int]], staff: int, voice: int, harmonies: dict[int, str] | None = None):
        pos = 0
        for midis, dur in events:
            if harmonies and pos in harmonies:
                add_harmony(m_el, harmonies[pos])
            if not midis:
                ne = ET.SubElement(m_el, "note")
                ET.SubElement(ne, "rest")
                ET.SubElement(ne, "duration").text = str(dur)
                ET.SubElement(ne, "voice").text = str(voice)
                ET.SubElement(ne, "staff").text = str(staff)
            else:
                for idx_n, midi in enumerate(midis):
                    ne = ET.SubElement(m_el, "note")
                    if idx_n > 0:
                        ET.SubElement(ne, "chord")
                    step, alter, octv = midi_to_pitch(midi, use_flats=use_flats)
                    pe = ET.SubElement(ne, "pitch")
                    ET.SubElement(pe, "step").text = step
                    if alter != 0:
                        ET.SubElement(pe, "alter").text = str(alter)
                    ET.SubElement(pe, "octave").text = str(octv)
                    ET.SubElement(ne, "duration").text = str(dur)
                    ET.SubElement(ne, "voice").text = str(voice)
                    ET.SubElement(ne, "staff").text = str(staff)
            pos += dur

    for m_idx, mdata in enumerate(measures_data):
        m_el = ET.SubElement(part, "measure", {"number": str(m_idx + 1)})
        if m_idx == 0:
            attr = ET.SubElement(m_el, "attributes")
            ET.SubElement(attr, "divisions").text = str(divisions)
            k = ET.SubElement(attr, "key")
            ET.SubElement(k, "fifths").text = str(fifths)
            tm = ET.SubElement(attr, "time")
            ET.SubElement(tm, "beats").text = str(beats)
            ET.SubElement(tm, "beat-type").text = str(beat_type)
            ET.SubElement(attr, "staves").text = "2"
            c1 = ET.SubElement(attr, "clef", {"number": "1"})
            ET.SubElement(c1, "sign").text = "G"
            ET.SubElement(c1, "line").text = "2"
            c2 = ET.SubElement(attr, "clef", {"number": "2"})
            ET.SubElement(c2, "sign").text = "F"
            ET.SubElement(c2, "line").text = "4"
            d = ET.SubElement(m_el, "direction")
            ET.SubElement(d, "sound", {"tempo": str(tempo)})

        harm_map = dict(mdata.get("harmonies", []))
        emit_voice(m_el, mdata["rh"], staff=1, voice=1, harmonies=harm_map)
        bk = ET.SubElement(m_el, "backup")
        ET.SubElement(bk, "duration").text = str(measure_div)
        emit_voice(m_el, mdata["lh"], staff=2, voice=2)

        if m_idx == len(measures_data) - 1:
            bl = ET.SubElement(m_el, "barline", {"location": "right"})
            ET.SubElement(bl, "bar-style").text = "light-heavy"

    raw = '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")
    return normalize_engraving(raw, title=title)


# Helper: common MIDI constants
C2, D2, E2, F2, G2, A2, B2 = 36, 38, 40, 41, 43, 45, 47
C3, Cs3, D3, Eb3, E3, F3, Fs3, G3, Ab3, A3, Bb3, B3 = 48, 49, 50, 51, 52, 53, 54, 55, 56, 57, 58, 59
C4, Cs4, D4, Eb4, E4, F4, Fs4, G4, Ab4, A4, Bb4, B4 = 60, 61, 62, 63, 64, 65, 66, 67, 68, 69, 70, 71
C5, D5, Eb5, E5, F5, Fs5, G5, A5, Bb5, B5 = 72, 74, 75, 76, 77, 78, 79, 81, 82, 83


def make_lessons() -> list[tuple[tuple[str, str, str], str, str, str, int, str]]:
    BOOK_POP = ("book-13", "流行鋼琴即興伴奏實戰教程（12 課全冊）", "Lv.1–3 流行即興")
    BOOK_JAZZ = ("book-14", "爵士與藍調即興伴奏入門（8 課全冊）", "Lv.3–4 爵士藍調")
    out: list[tuple[tuple[str, str, str], str, str, str, int, str]] = []

    # ------------------------------------------------------------------
    # POP 1: C大調七個順階三和弦
    # ------------------------------------------------------------------
    chords_1 = [
        ("C", [C4, E4, G4], C3),
        ("Dm", [D4, F4, A4], D3),
        ("Em", [E4, G4, B4], E3),
        ("F", [F4, A4, C5], F3),
        ("G", [G4, B4, D5], G3),
        ("Am", [A4, C5, E5], A3),
        ("F", [F4, A4, C5], F3),
        ("C", [C4, E4, G4], C3),
    ]
    m1 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(voicing, 8), (voicing, 8)],
            "lh": [([root], 8), ([root + 7], 8)],
        }
        for sym, voicing, root in chords_1
    ]
    out.append((BOOK_POP, "improv-pop-01", "第 1 課 · C 大調順階三和弦基礎", "建立一級到六級常用和弦手型與根五音低音", 72,
                build_grand_staff_xml("流行伴奏 第 1 課 · C 大調順階三和弦", m1, tempo=72)))

    # ------------------------------------------------------------------
    # POP 2: 黃金 1645 柱式伴奏 (C - Am - F - G x2)
    # ------------------------------------------------------------------
    prog_1645 = [
        ("C", [C4, E4, G4], C3),
        ("Am", [C4, E4, A4], A2),
        ("F", [C4, F4, A4], F2),
        ("G", [B3, D4, G4], G2),
    ] * 2
    m2 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 4), (v, 4), (v, 4), (v, 4)],
            "lh": [([r, r + 12], 8), ([r + 7], 4), ([r + 12], 4)],
        }
        for sym, v, r in prog_1645
    ]
    out.append((BOOK_POP, "improv-pop-02", "第 2 課 · 1645 柱式和弦伴奏入門", "自彈自唱最實用的四拍柱式推進（C-Am-F-G）", 76,
                build_grand_staff_xml("流行伴奏 第 2 課 · 1645 柱式伴奏", m2, tempo=76)))

    # ------------------------------------------------------------------
    # POP 3: 右手和弦轉位順暢連接（就近不跳手 Voice Leading）
    # ------------------------------------------------------------------
    vl_prog = [
        ("C", [C4, E4, G4], C3),
        ("G", [B3, D4, G4], G2),
        ("Am", [C4, E4, A4], A2),
        ("Em", [B3, E4, G4], E2),
        ("F", [C4, F4, A4], F2),
        ("C", [C4, E4, G4], C3),
        ("Dm", [D4, F4, A4], D3),
        ("G", [B3, D4, G4], G2),
    ]
    m3 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 8), ([v[0], v[2]], 4), ([v[1]], 4)],
            "lh": [([r], 4), ([r + 7], 4), ([r + 12], 8)],
        }
        for sym, v, r in vl_prog
    ]
    out.append((BOOK_POP, "improv-pop-03", "第 3 課 · 右手和弦轉位就近連接", "學會一轉/二轉和弦，換和弦手不亂跳、音色連貫", 74,
                build_grand_staff_xml("流行伴奏 第 3 課 · 和弦轉位順暢連接", m3, tempo=74)))

    # ------------------------------------------------------------------
    # POP 4: 左手「1-5-8」分解琶音萬能公式
    # ------------------------------------------------------------------
    arp_158 = [
        ("C", [E4, G4, C5], C3),
        ("G", [D4, G4, B4], G2),
        ("Am", [C4, E4, A4], A2),
        ("F", [C4, F4, A4], F2),
    ] * 2
    m4 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 8), ([v[2]], 4), ([v[1]], 4)],
            "lh": [([r], 2), ([r + 7], 2), ([r + 12], 2), ([r + 7], 2), ([r], 2), ([r + 7], 2), ([r + 12], 4)],
        }
        for sym, v, r in arp_158
    ]
    out.append((BOOK_POP, "improv-pop-04", "第 4 課 · 左手「1-5-8」分解琶音公式", "最經典的八分音符流動分解，百搭所有抒情歌", 78,
                build_grand_staff_xml("流行伴奏 第 4 課 · 左手 1-5-8 分解琶音", m4, tempo=78)))

    # ------------------------------------------------------------------
    # POP 5: 華語抒情必學「4536251」+ 左手 1-5-8-9-10 流動琶音
    # ------------------------------------------------------------------
    prog_4536251 = [
        ("F", [C4, F4, A4], [F2, C3, F3, G3, A3, F3, C3, F3]),
        ("G", [D4, G4, B4], [G2, D3, G3, A3, B3, G3, D3, G3]),
        ("Em", [B3, E4, G4], [E2, B2, E3, G3, B3, G3, E3, B2]),
        ("Am", [C4, E4, A4], [A2, E3, A3, B3, C4, A3, E3, A3]),
        ("Dm", [D4, F4, A4], [D2, A2, D3, E3, F3, D3, A2, D3]),
        ("G", [D4, G4, B4], [G2, D3, G3, A3, B3, G3, D3, G3]),
        ("C", [C4, E4, G4], [C2, G2, C3, D3, E3, C3, G2, C3]),
        ("C", [E4, G4, C5], [C2, G2, C3, E3, G3, E3, C3, G2]),
    ]
    m5 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 12), ([v[1]], 4)],
            "lh": [([n], 2) for n in bass_line],
        }
        for sym, v, bass_line in prog_4536251
    ]
    out.append((BOOK_POP, "improv-pop-05", "第 5 課 · 華語黃金「4536251」十度琶音", "70% 華語抒情歌核心進行 ＋ 經典 1-5-8-9-10 左手", 74,
                build_grand_staff_xml("流行伴奏 第 5 課 · 4536251 十度流動琶音", m5, tempo=74)))

    # ------------------------------------------------------------------
    # POP 6: 卡農 15634145 + 低音級進下行 Bassline (C-B-A-G-F-E-D-G)
    # ------------------------------------------------------------------
    canon_walk = [
        ("C", [E4, G4, C5], [C3, G3, C4, G3]),
        ("G/B", [D4, G4, B4], [B2, G3, B3, G3]),
        ("Am", [C4, E4, A4], [A2, E3, A3, E3]),
        ("Em/G", [B3, E4, G4], [G2, E3, G3, E3]),
        ("F", [A3, C4, F4], [F2, C3, F3, C3]),
        ("C/E", [G3, C4, E4], [E2, C3, E3, C3]),
        ("Dm7", [A3, C4, D4, F4], [D2, A2, D3, A2]),
        ("G", [B3, D4, G4], [G2, D3, G3, D3]),
    ]
    m6 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 8), ([v[-1]], 4), ([v[-2]], 4)],
            "lh": [([b[0]], 4), ([b[1]], 4), ([b[2]], 4), ([b[3]], 4)],
        }
        for sym, v, b in canon_walk
    ]
    out.append((BOOK_POP, "improv-pop-06", "第 6 課 · 卡農進行與「斜線和弦」低音下行", "學會 G/B、C/E 轉位低音，彈出順滑的 Bassline", 74,
                build_grand_staff_xml("流行伴奏 第 6 課 · 卡農斜線低音下行", m6, tempo=74)))

    # ------------------------------------------------------------------
    # POP 7: 6415 抒情副歌推進 (Am - F - C - G x2)
    # ------------------------------------------------------------------
    prog_6415 = [
        ("Am", [C4, E4, A4], A2),
        ("F", [C4, F4, A4], F2),
        ("C", [C4, E4, G4], C3),
        ("G", [B3, D4, G4], G2),
    ] * 2
    m7 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 4), ([v[0], v[2]], 2), ([v[1]], 2), (v, 4), ([v[2]], 4)],
            "lh": [([r], 2), ([r + 7], 2), ([r + 12], 4), ([r], 2), ([r + 7], 2), ([r + 12], 4)],
        }
        for sym, v, r in prog_6415
    ]
    out.append((BOOK_POP, "improv-pop-07", "第 7 課 · 6415 副歌張力伴奏織體", "流行副歌最常用 Am-F-C-G 進行與推動感節奏", 82,
                build_grand_staff_xml("流行伴奏 第 7 課 · 6415 副歌推進", m7, tempo=82)))

    # ------------------------------------------------------------------
    # POP 8: 3/4 拍華爾茲伴奏「蹦恰恰」
    # ------------------------------------------------------------------
    waltz_prog = [
        ("C", [E4, G4], [C3, [E3, G3], [E3, G3]], [G4, E4, C4]),
        ("Am", [E4, A4], [A2, [E3, A3], [E3, A3]], [A4, E4, C4]),
        ("F", [F4, A4], [F2, [C3, F3], [C3, F3]], [A4, F4, C4]),
        ("G", [D4, G4], [G2, [D3, G3], [D3, G3]], [B4, G4, D4]),
        ("Em", [E4, G4], [E2, [B2, E3], [B2, E3]], [G4, E4, B3]),
        ("Am", [E4, A4], [A2, [E3, A3], [E3, A3]], [A4, E4, C4]),
        ("Dm", [D4, F4], [D2, [A2, D3], [A2, D3]], [F4, D4, A3]),
        ("G", [D4, G4], [G2, [D3, G3], [D3, G3]], [G4, D4, B3]),
    ]
    m8 = [
        {
            "harmonies": [(0, sym)],
            "rh": [([mel[0]], 4), ([mel[1]], 4), ([mel[2]], 4)],
            "lh": [([lh[0]], 4), (lh[1], 4), (lh[2], 4)],
        }
        for sym, _, lh, mel in waltz_prog
    ]
    out.append((BOOK_POP, "improv-pop-08", "第 8 課 · 3/4 拍華爾茲「蹦恰恰」伴奏", "三拍子民謠與圓舞曲必學：根音＋和弦交替律動", 92,
                build_grand_staff_xml("流行伴奏 第 8 課 · 3/4 拍華爾茲伴奏", m8, beats=3, beat_type=4, tempo=92)))

    # ------------------------------------------------------------------
    # POP 9: 輕快流行「柱式切分律動」 (1, 2&, 4)
    # ------------------------------------------------------------------
    sync_prog = [
        ("C", [C4, E4, G4], C3),
        ("G", [B3, D4, G4], G2),
        ("Am", [C4, E4, A4], A2),
        ("F", [C4, F4, A4], F2),
    ] * 2
    m9 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 6), (v, 6), (v, 4)],  # dotted quarter (6) + dotted quarter (6) + quarter (4) = classic pop syncopation!
            "lh": [([r], 6), ([r + 7], 6), ([r + 12], 4)],
        }
        for sym, v, r in sync_prog
    ]
    out.append((BOOK_POP, "improv-pop-09", "第 9 課 · 流行柱式切分律動（3+3+2）", "現代流行歌最具節奏感的 3+3+2 切分重音訓練", 92,
                build_grand_staff_xml("流行伴奏 第 9 課 · 流行切分律動 3+3+2", m9, tempo=92)))

    # ------------------------------------------------------------------
    # POP 10: 6/8 拍慢搖滾抒情伴奏 (Slow Rock)
    # ------------------------------------------------------------------
    sr_prog = [
        ("C", [E4, G4, C5], [C3, G3, C4, E4, C4, G3]),
        ("Am", [C4, E4, A4], [A2, E3, A3, C4, A3, E3]),
        ("F", [C4, F4, A4], [F2, C3, F3, A3, F3, C3]),
        ("G", [B3, D4, G4], [G2, D3, G3, B3, G3, D3]),
    ] * 2
    m10 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 6), (v, 6)],
            "lh": [([n], 2) for n in arp],
        }
        for sym, v, arp in sr_prog
    ]
    out.append((BOOK_POP, "improv-pop-10", "第 10 課 · 6/8 拍慢搖滾情歌伴奏", "經典 6/8 搖曳六連音琶音，浪漫情歌必備織體", 76,
                build_grand_staff_xml("流行伴奏 第 10 課 · 6/8 拍慢搖滾情歌伴奏", m10, beats=6, beat_type=8, tempo=76)))

    # ------------------------------------------------------------------
    # POP 11: Cadd9 / Am7 / Fmaj7 現代流行高級和聲加音
    # ------------------------------------------------------------------
    color_prog = [
        ("Cadd9", [D4, E4, G4], C3),
        ("G", [D4, G4, B4], G2),
        ("Am7", [C4, E4, G4], A2),
        ("Fmaj7", [C4, E4, A4], F2),
        ("Dm7", [C4, F4, A4], D3),
        ("Em7", [D4, G4, B4], E3),
        ("Fmaj7", [E4, A4, C5], F2),
        ("G", [D4, G4, B4], G2),
    ]
    m11 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 8), ([v[2]], 2), ([v[1]], 2), ([v[0]], 4)],
            "lh": [([r], 2), ([r + 7], 2), ([r + 12], 4), ([r + 7], 4), ([r + 12], 4)],
        }
        for sym, v, r in color_prog
    ]
    out.append((BOOK_POP, "improv-pop-11", "第 11 課 · Cadd9 / Fmaj7 流行高級色彩音", "加入九音與大七音，讓普通伴奏瞬間升級錄音室質感", 76,
                build_grand_staff_xml("流行伴奏 第 11 課 · 流行高級色彩和弦", m11, tempo=76)))

    # ------------------------------------------------------------------
    # POP 12: 右手 C 五聲音階即興加花（4536251 實戰）
    # ------------------------------------------------------------------
    m12 = [
        {
            "harmonies": [(0, "Fmaj7")],
            "rh": [([A4], 4), ([G4], 2), ([E4], 2), ([G4], 4), ([A4], 4)],
            "lh": [([F2], 2), ([C3], 2), ([F3], 2), ([A3], 2), ([F3], 4), ([C3], 4)],
        },
        {
            "harmonies": [(0, "G")],
            "rh": [([B4], 4), ([A4], 2), ([G4], 2), ([D4], 8)],
            "lh": [([G2], 2), ([D3], 2), ([G3], 2), ([B3], 2), ([G3], 4), ([D3], 4)],
        },
        {
            "harmonies": [(0, "Em7")],
            "rh": [([G4], 4), ([E4], 2), ([D4], 2), ([E4], 4), ([G4], 4)],
            "lh": [([E2], 2), ([B2], 2), ([E3], 2), ([G3], 2), ([E3], 4), ([B2], 4)],
        },
        {
            "harmonies": [(0, "Am7")],
            "rh": [([C5], 4), ([A4], 2), ([G4], 2), ([E4], 8)],
            "lh": [([A2], 2), ([E3], 2), ([A3], 2), ([C4], 2), ([A3], 4), ([E3], 4)],
        },
        {
            "harmonies": [(0, "Dm7")],
            "rh": [([D4], 2), ([E4], 2), ([G4], 2), ([A4], 2), ([C5], 4), ([A4], 4)],
            "lh": [([D2], 2), ([A2], 2), ([D3], 2), ([F3], 2), ([D3], 4), ([A2], 4)],
        },
        {
            "harmonies": [(0, "G7")],
            "rh": [([G4], 4), ([A4], 2), ([G4], 2), ([E4], 4), ([D4], 4)],
            "lh": [([G2], 2), ([D3], 2), ([F3], 2), ([G3], 2), ([B3], 4), ([G3], 4)],
        },
        {
            "harmonies": [(0, "Cmaj7")],
            "rh": [([E4], 4), ([G4], 2), ([A4], 2), ([C5], 8)],
            "lh": [([C2], 2), ([G2], 2), ([C3], 2), ([E3], 2), ([G3], 4), ([E3], 4)],
        },
        {
            "harmonies": [(0, "Cadd9")],
            "rh": [([D5], 4), ([C5], 4), ([G4, C5, E5], 8)],
            "lh": [([C2], 2), ([G2], 2), ([C3], 2), ([D3], 2), ([C3, E3, G3], 8)],
        },
    ]
    out.append((BOOK_POP, "improv-pop-12", "第 12 課 · C 五聲音階右手即興加花實戰", "用 Do Re Mi Sol La 在 4536251 上即興彈出動聽過門", 76,
                build_grand_staff_xml("流行伴奏 第 12 課 · 五聲音階即興實戰", m12, tempo=76)))

    # ==================================================================
    # BOOK 14: 爵士與藍調即興伴奏入門（8 課全冊）
    # ==================================================================

    # JAZZ 1: 四種基礎爵士七和弦
    j1_chords = [
        ("Cmaj7", [E4, G4, B4], C3),
        ("C7", [E4, G4, Bb4], C3),
        ("Cm7", [Eb4, G4, Bb4], C3),
        ("Cm7b5", [Eb4, Fs4, Bb4], C3),
        ("Dm7", [F4, A4, C5], D3),
        ("G7", [F4, G4, B4], G2),
        ("Cmaj7", [E4, G4, B4], C3),
        ("Cmaj7", [E4, G4, B4, D5], C3),
    ]
    mj1 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 8), (v, 8)],
            "lh": [([r], 8), ([r + 7], 8)],
        }
        for sym, v, r in j1_chords
    ]
    out.append((BOOK_JAZZ, "improv-jazz-01", "第 1 課 · 爵士四大七和弦手型", "一次掌握 Maj7、7、m7、m7b5 爵士核心和聲色彩", 72,
                build_grand_staff_xml("爵士伴奏 第 1 課 · 爵士四大七和弦", mj1, tempo=72, use_flats=True)))

    # JAZZ 2: C大調 II-V-I 靈魂進行（三七音順滑導音連接）
    j2_prog = [
        ("Dm7", [F4, A4, C5], [D3, A3]),
        ("G7", [F4, G4, B4], [G2, D3]),
        ("Cmaj7", [E4, G4, B4], [C3, G3]),
        ("Cmaj7", [E4, A4, B4], [C3, G3]),
    ] * 2
    mj2 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 6), (v, 10)],
            "lh": [([b[0]], 8), ([b[1]], 8)],
        }
        for sym, v, b in j2_prog
    ]
    out.append((BOOK_JAZZ, "improv-jazz-02", "第 2 課 · 爵士靈魂「II-V-I」導音連接", "Dm7 → G7 → Cmaj7，體會三七音半音解決的爵士味", 84,
                build_grand_staff_xml("爵士伴奏 第 2 課 · C 大調 II-V-I 導音連接", mj2, tempo=84)))

    # JAZZ 3: II-V-I 轉調實戰（F 大調 & G 大調）
    j3_prog = [
        ("Gm7", [F4, Bb4, D5], G2),
        ("C7", [E4, Bb4, C5], C3),
        ("Fmaj7", [E4, A4, C5], F2),
        ("Fmaj7", [E4, G4, A4, C5], F2),
        ("Am7", [G4, C5, E5], A2),
        ("D7", [Fs4, C5, D5], D3),
        ("Gmaj7", [Fs4, B4, D5], G2),
        ("Gmaj7", [Fs4, A4, B4, D5], G2),
    ]
    mj3 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 8), (v, 4), (None, 4)],
            "lh": [([r], 8), ([r + 7], 8)],
        }
        for sym, v, r in j3_prog
    ]
    out.append((BOOK_JAZZ, "improv-jazz-03", "第 3 課 · II-V-I 移調實戰（F 大調 & G 大調）", "在最常用爵士調性中練習無痛轉調與聲部連接", 82,
                build_grand_staff_xml("爵士伴奏 第 3 課 · F 與 G 大調 II-V-I", mj3, tempo=82)))

    # JAZZ 4: 爵士 1-6-2-5 Turnaround 循環進行
    j4_prog = [
        ("Cmaj7", [E4, G4, B4], C3),
        ("A7", [E4, G4, Cs4], A2),
        ("Dm7", [F4, A4, C5], D3),
        ("G7", [F4, G4, B4], G2),
    ] * 2
    mj4 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 6), (v, 6), (None, 4)],
            "lh": [([r], 4), ([r + 7], 4), ([r + 4], 4), ([r + 7], 4)],
        }
        for sym, v, r in j4_prog
    ]
    out.append((BOOK_JAZZ, "improv-jazz-04", "第 4 課 · 爵士 1-6-2-5 循環（Turnaround）", "Cmaj7-A7-Dm7-G7 經典爵士標準曲循環伴奏", 88,
                build_grand_staff_xml("爵士伴奏 第 4 課 · 1-6-2-5 Turnaround", mj4, tempo=88)))

    # JAZZ 5: 左手 Walking Bass 行走低音入門
    mj5 = [
        {"harmonies": [(0, "Cmaj7")], "rh": [([E4, G4, B4], 6), ([E4, G4, B4], 10)], "lh": [([C3], 4), ([D3], 4), ([E3], 4), ([G3], 4)]},
        {"harmonies": [(0, "Am7")], "rh": [([E4, G4, C5], 6), ([E4, G4, C5], 10)], "lh": [([A3], 4), ([G3], 4), ([E3], 4), ([Eb3], 4)]},
        {"harmonies": [(0, "Dm7")], "rh": [([F4, A4, C5], 6), ([F4, A4, C5], 10)], "lh": [([D3], 4), ([E3], 4), ([F3], 4), ([Fs3], 4)]},
        {"harmonies": [(0, "G7")], "rh": [([F4, A4, B4], 6), ([F4, G4, B4], 10)], "lh": [([G3], 4), ([F3], 4), ([D3], 4), ([B2], 4)]},
        {"harmonies": [(0, "Cmaj7")], "rh": [([E4, G4, B4], 8), (None, 8)], "lh": [([C3], 4), ([E3], 4), ([G3], 4), ([A3], 4)]},
        {"harmonies": [(0, "Am7")], "rh": [([E4, G4, C5], 6), ([E4, G4, C5], 10)], "lh": [([A2], 4), ([B2], 4), ([C3], 4), ([Cs3], 4)]},
        {"harmonies": [(0, "Dm7")], "rh": [([F4, A4, C5], 8), ([F4, G4, B4], 8)], "lh": [([D3], 4), ([F3], 4), ([G3], 4), ([B2], 4)]},
        {"harmonies": [(0, "Cmaj7")], "rh": [([E4, G4, B4, D5], 16)], "lh": [([C3], 8), ([G2], 4), ([C3], 4)]},
    ]
    out.append((BOOK_JAZZ, "improv-jazz-05", "第 5 課 · 左手 Walking Bass 行走低音", "左手四分音符級進＋半音經過音，搭配右手切分和弦", 96,
                build_grand_staff_xml("爵士伴奏 第 5 課 · Walking Bass 行走低音", mj5, tempo=96, use_flats=True)))

    # JAZZ 6: Bossa Nova 巴薩諾瓦拉丁伴奏
    bossa_prog = [
        ("Cmaj7", [E4, G4, B4], C3, G2),
        ("Cmaj7", [D4, G4, B4], C3, G2),
        ("Dm7", [F4, A4, C5], D3, A2),
        ("G7", [F4, A4, B4], G2, D3),
    ] * 2
    mj6 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 6), (v, 4), (v, 6)],
            "lh": [([r1], 6), ([r2], 2), ([r2], 6), ([r1], 2)],
        }
        for sym, v, r1, r2 in bossa_prog
    ]
    out.append((BOOK_JAZZ, "improv-jazz-06", "第 6 課 · Bossa Nova 巴薩諾瓦咖啡廳伴奏", "慵懶優雅的拉丁切分律動，適合咖啡廳氛圍即興", 92,
                build_grand_staff_xml("爵士伴奏 第 6 課 · Bossa Nova 拉丁伴奏", mj6, tempo=92)))

    # JAZZ 7: 12 小節藍調左手伴奏骨架 (C Blues)
    blues_12 = [
        ("C7", [E4, G4, Bb4], [C3, G3, C3, A3, C3, G3, C3, A3]),
        ("C7", [E4, G4, Bb4], [C3, G3, C3, A3, C3, G3, C3, A3]),
        ("C7", [E4, G4, Bb4], [C3, G3, C3, A3, C3, G3, C3, A3]),
        ("C7", [E4, G4, Bb4], [C3, G3, C3, A3, C3, G3, C3, Bb3]),
        ("F7", [Eb4, G4, A4], [F2, C3, F2, D3, F2, C3, F2, D3]),
        ("F7", [Eb4, G4, A4], [F2, C3, F2, D3, F2, C3, F2, D3]),
        ("C7", [E4, G4, Bb4], [C3, G3, C3, A3, C3, G3, C3, A3]),
        ("C7", [E4, G4, Bb4], [C3, G3, C3, A3, C3, G3, C3, A3]),
        ("G7", [F4, A4, B4], [G2, D3, G2, E3, G2, D3, G2, E3]),
        ("F7", [Eb4, G4, A4], [F2, C3, F2, D3, F2, C3, F2, D3]),
        ("C7", [E4, G4, Bb4], [C3, G3, C3, A3, C3, G3, C3, A3]),
        ("G7", [F4, G4, B4], [G2, D3, G2, E3, G2, D3, G2, B2]),
    ]
    mj7 = [
        {
            "harmonies": [(0, sym)],
            "rh": [(v, 4), (None, 4), (v, 4), (None, 4)],
            "lh": [([b[0], b[1]], 4), ([b[2], b[3]], 4), ([b[4], b[5]], 4), ([b[6], b[7]], 4)],
        }
        for sym, v, b in blues_12
    ]
    out.append((BOOK_JAZZ, "improv-jazz-07", "第 7 課 · 12 小節藍調伴奏（12-Bar Blues）", "經典 C 調藍調進行 ＋ 左手根五六音搖擺律動", 96,
                build_grand_staff_xml("爵士伴奏 第 7 課 · 12 小節藍調伴奏", mj7, tempo=96, use_flats=True)))

    # JAZZ 8: C 藍調音階即興獨奏入門 (C - Eb - F - F# - G - Bb)
    mj8 = [
        {"harmonies": [(0, "C7")], "rh": [([C4], 2), ([Eb4], 2), ([F4], 2), ([Fs4], 2), ([G4], 4), ([Eb4], 4)], "lh": [([C3, G3], 8), ([C3, A3], 8)]},
        {"harmonies": [(0, "C7")], "rh": [([G4], 2), ([Fs4], 2), ([F4], 2), ([Eb4], 2), ([C4], 8)], "lh": [([C3, G3], 8), ([C3, A3], 8)]},
        {"harmonies": [(0, "F7")], "rh": [([F4], 2), ([Fs4], 2), ([G4], 2), ([Bb4], 2), ([C5], 4), ([Bb4], 4)], "lh": [([F2, C3], 8), ([F2, D3], 8)]},
        {"harmonies": [(0, "F7")], "rh": [([G4], 2), ([Fs4], 2), ([F4], 2), ([Eb4], 2), ([F4], 8)], "lh": [([F2, C3], 8), ([F2, D3], 8)]},
        {"harmonies": [(0, "C7")], "rh": [([C5], 4), ([Bb4], 2), ([G4], 2), ([Fs4], 2), ([F4], 2), ([Eb4], 4)], "lh": [([C3, G3], 8), ([C3, A3], 8)]},
        {"harmonies": [(0, "G7")], "rh": [([G4], 2), ([Bb4], 2), ([C5], 2), ([Bb4], 2), ([G4], 4), ([F4], 4)], "lh": [([G2, D3], 8), ([G2, E3], 8)]},
        {"harmonies": [(0, "F7")], "rh": [([Eb4], 2), ([F4], 2), ([Fs4], 2), ([G4], 2), ([Eb4], 4), ([C4], 4)], "lh": [([F2, C3], 8), ([F2, D3], 8)]},
        {"harmonies": [(0, "C7")], "rh": [([Eb4], 2), ([E4], 2), ([G4], 4), ([E4, G4, Bb4, C5], 8)], "lh": [([C3, G3], 8), ([C2, C3], 8)]},
    ]
    out.append((BOOK_JAZZ, "improv-jazz-08", "第 8 課 · C 藍調音階即興獨奏實戰", "用 C-Eb-F-F#-G-Bb 六音彈出純正藍調即興樂句", 92,
                build_grand_staff_xml("爵士伴奏 第 8 課 · 藍調音階即興獨奏", mj8, tempo=92, use_flats=True)))

    return out


def main() -> None:
    manifest_path = OUT_DIR / "manifest.json"
    existing: list[dict[str, Any]] = json.loads(manifest_path.read_text(encoding="utf-8"))
    existing = [x for x in existing if x["bookId"] not in ("book-13", "book-14")]

    added: list[dict[str, Any]] = []
    for (book_id, book_name, level), slug, title, subtitle, bpm, xml in make_lessons():
        rec = save_and_record(slug, book_id, book_name, level, title, subtitle, bpm, xml)
        added.append(rec)

    combined = existing + added
    manifest_path.write_text(json.dumps(combined, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Successfully built & imported {len(added)} Pop & Jazz Improv lessons! Library total: {len(combined)} scores across 14 books.")
    for r in added[:5]:
        print(" ", r["id"], "->", r["title"], f"({r['totalMeasures']} bars, {r['totalNotes']} notes)")


if __name__ == "__main__":
    main()
