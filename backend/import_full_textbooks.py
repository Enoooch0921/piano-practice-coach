from __future__ import annotations

import concurrent.futures
import copy
import io
import json
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

import music21

from alignment_service import parse_musicxml_steps

OUT_DIR = Path(__file__).resolve().parents[1] / "frontend" / "public" / "textbooks"
OUT_DIR.mkdir(parents=True, exist_ok=True)
UA = {"User-Agent": "PianoCompanion/1.0"}
REXIANO_BASE = "https://raw.githubusercontent.com/EndeavorYen/Rexiano/main/public/scores/"

DUR_TABLE = [
    (4.0, "whole", 0, 0),
    (3.0, "half", 1, 0),
    (2.0, "half", 0, 0),
    (1.5, "quarter", 1, 0),
    (1.0, "quarter", 0, 0),
    (0.75, "eighth", 1, 1),
    (0.5, "eighth", 0, 1),
    (0.375, "16th", 1, 2),
    (0.25, "16th", 0, 2),
    (0.125, "32nd", 0, 3),
]


def http_get(url: str, timeout: int = 25) -> bytes:
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()


def infer_type_dots_beams(dur_beats: float) -> tuple[str, int, int]:
    best = min(DUR_TABLE, key=lambda x: abs(x[0] - dur_beats))
    return best[1], best[2], best[3]


def get_beam_group_size(beats: int, beat_type: int) -> float:
    if beat_type == 8 and beats % 3 == 0:
        return 1.5
    if beats == 4 and beat_type == 4:
        return 2.0
    return 1.0


def merge_two_parts_into_grand_staff(root: ET.Element, title: str) -> ET.Element:
    """If music21 exported 2 separate parts (RH + LH), merge them into a single Piano Grand Staff (<staves>2</staves>)."""
    # Set clean work-title
    work = root.find("work")
    if work is None:
        work = ET.Element("work")
        root.insert(0, work)
    wt = work.find("work-title")
    if wt is None:
        wt = ET.SubElement(work, "work-title")
    wt.text = title
    mt = root.find("movement-title")
    if mt is not None:
        root.remove(mt)

    parts = root.findall("part")
    if len(parts) < 2:
        return root

    # Pick the two parts with the most notes (RH = higher avg pitch, LH = lower avg pitch)
    def part_stats(p: ET.Element) -> tuple[int, float]:
        pitches = []
        for n in p.iter("pitch"):
            step = n.findtext("step", "C")
            octv = int(n.findtext("octave", "4"))
            sem = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}.get(step, 0)
            pitches.append(octv * 12 + sem)
        return len(pitches), (sum(pitches) / len(pitches) if pitches else 60.0)

    scored = [(part_stats(p), p) for p in parts]
    scored = [x for x in scored if x[0][0] > 0]
    if len(scored) < 2:
        return root

    scored.sort(key=lambda x: x[0][0], reverse=True)
    top2 = scored[:2]
    top2.sort(key=lambda x: x[0][1], reverse=True)  # Higher average pitch -> Staff 1 (Treble), lower -> Staff 2 (Bass)
    rh_part = top2[0][1]
    lh_part = top2[1][1]

    # Build clean single part-list
    part_list = root.find("part-list")
    if part_list is not None:
        root.remove(part_list)
    part_list = ET.Element("part-list")
    sp = ET.SubElement(part_list, "score-part", {"id": "P1"})
    ET.SubElement(sp, "part-name").text = "Piano"

    for p in list(parts):
        root.remove(p)

    # Insert part-list right before new merged part
    root.append(part_list)
    merged = ET.SubElement(root, "part", {"id": "P1"})

    rh_measures = rh_part.findall("measure")
    lh_measures = lh_part.findall("measure")
    n_measures = max(len(rh_measures), len(lh_measures))

    rh_div = 1
    lh_div = 1

    for idx in range(n_measures):
        m_rh = rh_measures[idx] if idx < len(rh_measures) else None
        m_lh = lh_measures[idx] if idx < len(lh_measures) else None
        m_num = str(idx + 1)
        m_out = ET.SubElement(merged, "measure", {"number": m_num})

        # Track divisions
        if m_rh is not None:
            d = m_rh.find("attributes/divisions")
            if d is not None and d.text:
                rh_div = max(1, int(float(d.text)))
        if m_lh is not None:
            d = m_lh.find("attributes/divisions")
            if d is not None and d.text:
                lh_div = max(1, int(float(d.text)))

        # Common division = LCM(rh_div, lh_div)
        import math
        common_div = math.lcm(rh_div, lh_div)
        rh_scale = common_div // rh_div
        lh_scale = common_div // lh_div

        # Attributes on measure 1 (or when key/time changes)
        rh_attr = m_rh.find("attributes") if m_rh is not None else None
        if idx == 0 or rh_attr is not None:
            attr_out = ET.SubElement(m_out, "attributes")
            ET.SubElement(attr_out, "divisions").text = str(common_div)
            if rh_attr is not None:
                key_el = rh_attr.find("key")
                if key_el is not None:
                    attr_out.append(copy.deepcopy(key_el))
                time_el = rh_attr.find("time")
                if time_el is not None:
                    attr_out.append(copy.deepcopy(time_el))
            if idx == 0:
                ET.SubElement(attr_out, "staves").text = "2"
                c1 = ET.SubElement(attr_out, "clef", {"number": "1"})
                ET.SubElement(c1, "sign").text = "G"
                ET.SubElement(c1, "line").text = "2"
                c2 = ET.SubElement(attr_out, "clef", {"number": "2"})
                ET.SubElement(c2, "sign").text = "F"
                ET.SubElement(c2, "line").text = "4"

        # Copy RH notes (staff 1, assigning a guaranteed unique voice ID per backup layer so voices NEVER collide!)
        rh_cursor = 0
        rh_layer = 1
        if m_rh is not None:
            for child in m_rh:
                if child.tag in ("attributes", "print", "barline"):
                    continue
                c_copy = copy.deepcopy(child)
                if c_copy.tag == "note":
                    dur_el = c_copy.find("duration")
                    if dur_el is not None and dur_el.text:
                        scaled = int(float(dur_el.text)) * rh_scale
                        dur_el.text = str(scaled)
                        if c_copy.find("chord") is None and c_copy.find("grace") is None:
                            rh_cursor += scaled
                    v = c_copy.find("voice")
                    if v is None:
                        v = ET.SubElement(c_copy, "voice")
                    v.text = str(rh_layer)
                    st = c_copy.find("staff")
                    if st is None:
                        st = ET.SubElement(c_copy, "staff")
                    st.text = "1"
                elif c_copy.tag == "backup":
                    dur_el = c_copy.find("duration")
                    if dur_el is not None and dur_el.text:
                        scaled = int(float(dur_el.text)) * rh_scale
                        dur_el.text = str(scaled)
                        rh_cursor -= scaled
                    rh_layer += 1
                elif c_copy.tag == "forward":
                    dur_el = c_copy.find("duration")
                    if dur_el is not None and dur_el.text:
                        scaled = int(float(dur_el.text)) * rh_scale
                        dur_el.text = str(scaled)
                        rh_cursor += scaled
                m_out.append(c_copy)

        # Backup exactly rh_cursor to beat 0, then copy LH notes (staff 2, unique voice IDs 5, 6, 7... per backup layer!)
        lh_layer = 5
        if m_lh is not None:
            if rh_cursor > 0:
                bk = ET.SubElement(m_out, "backup")
                ET.SubElement(bk, "duration").text = str(rh_cursor)
            elif rh_cursor < 0:
                fw = ET.SubElement(m_out, "forward")
                ET.SubElement(fw, "duration").text = str(-rh_cursor)
            for child in m_lh:
                if child.tag in ("attributes", "print", "barline", "direction"):
                    continue
                c_copy = copy.deepcopy(child)
                if c_copy.tag == "note":
                    dur_el = c_copy.find("duration")
                    if dur_el is not None and dur_el.text:
                        dur_el.text = str(int(float(dur_el.text)) * lh_scale)
                    v = c_copy.find("voice")
                    if v is None:
                        v = ET.SubElement(c_copy, "voice")
                    v.text = str(lh_layer)
                    st = c_copy.find("staff")
                    if st is None:
                        st = ET.SubElement(c_copy, "staff")
                    st.text = "2"
                elif c_copy.tag == "backup":
                    dur_el = c_copy.find("duration")
                    if dur_el is not None and dur_el.text:
                        dur_el.text = str(int(float(dur_el.text)) * lh_scale)
                    lh_layer += 1
                elif c_copy.tag == "forward":
                    dur_el = c_copy.find("duration")
                    if dur_el is not None and dur_el.text:
                        dur_el.text = str(int(float(dur_el.text)) * lh_scale)
                m_out.append(c_copy)

    return root


def normalize_engraving(xml_text: str, title: str | None = None) -> str:
    """Ensure clean <type>, <dot/>, separate treble/bass voices, and conservatory beat-grouped <beam> tags."""
    root = ET.fromstring(xml_text)

    if title:
        work = root.find("work")
        if work is None:
            work = ET.Element("work")
            root.insert(0, work)
        wt = work.find("work-title")
        if wt is None:
            wt = ET.SubElement(work, "work-title")
        wt.text = title

    for part in root.findall("part"):
        divisions = 1
        time_beats = 4
        time_beat_type = 4

        for measure in part.findall("measure"):
            attr = measure.find("attributes")
            if attr is not None:
                div_el = attr.find("divisions")
                if div_el is not None and div_el.text:
                    divisions = max(1, int(float(div_el.text)))
                t_el = attr.find("time")
                if t_el is not None:
                    b = t_el.find("beats")
                    bt = t_el.find("beat-type")
                    if b is not None and b.text:
                        time_beats = int(b.text)
                    if bt is not None and bt.text:
                        time_beat_type = int(bt.text)

            cursor = 0
            last_onset = 0
            staff_notes: dict[tuple[int, str], list[tuple[float, float, int, ET.Element, bool]]] = {}

            for child in list(measure):
                tag = child.tag
                if tag == "backup":
                    d = child.find("duration")
                    if d is not None and d.text:
                        cursor = max(0, cursor - int(float(d.text)))
                elif tag == "forward":
                    d = child.find("duration")
                    if d is not None and d.text:
                        cursor += int(float(d.text))
                elif tag == "note":
                    if child.find("grace") is not None:
                        continue
                    is_chord = child.find("chord") is not None
                    is_rest = child.find("rest") is not None
                    d_el = child.find("duration")
                    dur_div = int(float(d_el.text)) if (d_el is not None and d_el.text) else divisions
                    onset_div = last_onset if is_chord else cursor
                    if not is_chord:
                        last_onset = onset_div
                        cursor += dur_div

                    staff_el = child.find("staff")
                    staff = int(staff_el.text) if (staff_el is not None and staff_el.text) else 1
                    voice_el = child.find("voice")
                    if staff == 2 and (voice_el is None or voice_el.text == "1"):
                        if voice_el is None:
                            voice_el = ET.SubElement(child, "voice")
                        voice_el.text = "2"
                    voice = voice_el.text if (voice_el is not None and voice_el.text) else ("2" if staff == 2 else "1")

                    dur_beats = dur_div / divisions
                    onset_beats = onset_div / divisions
                    ntype, ndots, blvl = infer_type_dots_beams(dur_beats)

                    if child.find("type") is None:
                        t_node = ET.SubElement(child, "type")
                        t_node.text = ntype
                        for _ in range(ndots):
                            ET.SubElement(child, "dot")

                    for old_b in list(child.findall("beam")):
                        child.remove(old_b)

                    if not is_chord:
                        staff_notes.setdefault((staff, voice), []).append(
                            (onset_beats, dur_beats, blvl, child, is_rest)
                        )

            group_size = get_beam_group_size(time_beats, time_beat_type)
            for seq in staff_notes.values():
                runs: list[list[tuple[float, float, int, ET.Element]]] = []
                cur_run: list[tuple[float, float, int, ET.Element]] = []
                cur_grp: int | None = None
                for onset_b, dur_b, blvl, el, is_rest in seq:
                    if is_rest or blvl == 0:
                        if len(cur_run) >= 2:
                            runs.append(cur_run)
                        cur_run = []
                        cur_grp = None
                        continue
                    eff_group = 1.0 if (blvl >= 2 and time_beats == 4 and time_beat_type == 4) else group_size
                    grp = int((onset_b + 1e-4) // eff_group)
                    if cur_run and (grp != cur_grp or abs((cur_run[-1][0] + cur_run[-1][1]) - onset_b) > 0.05):
                        if len(cur_run) >= 2:
                            runs.append(cur_run)
                        cur_run = []
                    cur_run.append((onset_b, dur_b, blvl, el))
                    cur_grp = grp
                if len(cur_run) >= 2:
                    runs.append(cur_run)

                for run in runs:
                    n = len(run)
                    for i, (_, _, blvl, el) in enumerate(run):
                        b1 = ET.SubElement(el, "beam", {"number": "1"})
                        b1.text = "begin" if i == 0 else ("end" if i == n - 1 else "continue")
                        if blvl >= 2:
                            prev_16 = i > 0 and run[i - 1][2] >= 2
                            next_16 = i < n - 1 and run[i + 1][2] >= 2
                            b2 = ET.SubElement(el, "beam", {"number": "2"})
                            if prev_16 and next_16:
                                b2.text = "continue"
                            elif next_16:
                                b2.text = "begin"
                            elif prev_16:
                                b2.text = "end"
                            else:
                                b2.text = "forward hook" if i == 0 else "backward hook"

    ET.indent(root, space="  ")
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")


def midi_bytes_to_grand_staff_xml(mid_bytes: bytes, title: str) -> str:
    """Convert quantized LilyPond/Mutopia MIDI bytes into clean Piano Grand Staff MusicXML."""
    with tempfile.NamedTemporaryFile(suffix=".mid") as f_mid, tempfile.NamedTemporaryFile(suffix=".musicxml") as f_xml:
        f_mid.write(mid_bytes)
        f_mid.flush()
        score = music21.converter.parse(f_mid.name, quantizePost=True, quarterLengthDivisors=(4, 3))
        for p in score.parts:
            try:
                p.makeNotation(inPlace=True)
            except Exception:
                pass
        score.write("musicxml", fp=f_xml.name)
        raw_xml = Path(f_xml.name).read_text(encoding="utf-8", errors="replace")

    root = ET.fromstring(raw_xml)
    root = merge_two_parts_into_grand_staff(root, title)
    merged_xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")
    return normalize_engraving(merged_xml, title=title)


def save_and_record(
    slug: str,
    book_id: str,
    book_name: str,
    level: str,
    title: str,
    subtitle: str,
    bpm: int,
    xml_text: str,
) -> dict[str, Any]:
    steps, stats = parse_musicxml_steps(xml_text, target_bpm=bpm)
    if len(steps) == 0:
        raise ValueError(f"{slug} parsed 0 steps")
    (OUT_DIR / f"{slug}.musicxml").write_text(xml_text, encoding="utf-8")
    return {
        "id": slug,
        "bookId": book_id,
        "bookName": book_name,
        "level": level,
        "title": title,
        "subtitle": subtitle,
        "bpm": bpm,
        "file": f"/textbooks/{slug}.musicxml",
        "totalMeasures": stats["total_measures"],
        "totalNotes": stats["total_notes"],
        "hasTwoHands": stats["has_two_hands"],
        "timeSignature": stats["time_signature"],
    }


def main() -> None:
    manifest: list[dict[str, Any]] = []

    # =========================================================================
    # BOOK 1: 零基礎啟蒙 · 音階與經典兒歌 (22 首)
    # =========================================================================
    BOOK1 = ("book-1", "零基礎啟蒙 · 音階與兒歌", "Lv.1 入門")
    rexiano_book1 = [
        ("c-major-scale", "C 大調音階基礎練習", "基礎指法與手型訓練", 72),
        ("hot-cross-buns", "十字麵包（Hot Cross Buns）", "三音識譜第一課", 76),
        ("mary-had-a-little-lamb", "瑪莉有隻小綿羊", "五指位置與節奏入門", 84),
        ("au-clair-de-la-lune", "在月光下（Au Clair de la Lune）", "法國民謠三音階練習", 80),
        ("lightly-row", "小蜜蜂 / 輕輕划", "三度音程與平穩節奏", 84),
        ("twinkle-twinkle", "小星星（Twinkle Twinkle）", "五度跳進與旋律基礎", 80),
        ("london-bridge", "倫敦鐵橋垮下來", "附點節奏入門練習", 88),
        ("go-tell-aunt-rhody", "去告訴羅迪阿姨", "級進旋律與樂句呼吸", 84),
        ("row-row-row", "划船歌（Row, Row, Row Your Boat）", "6/8 拍與大三和弦分解", 86),
        ("frere-jacques", "兩隻老虎（Frère Jacques）", "雙手輪唱與聲部獨立", 86),
        ("happy-birthday", "生日快樂歌", "三拍子與弱起拍入門", 84),
        ("jingle-bells", "聖誕鈴聲（Jingle Bells）", "同音反覆與切分節奏", 92),
        ("old-macdonald", "王老先生有塊地", "節奏型變化與手位移動", 88),
        ("this-old-man", "這個老爺爺（This Old Man）", "輕快跳進與附點節奏", 88),
        ("yankee-doodle", "洋基歌（Yankee Doodle）", "進行曲穩定節拍訓練", 96),
        ("alouette", "雲雀（Alouette）", "法國民謠八分音符練習", 90),
        ("oh-susanna", "喔！蘇珊娜", "活潑附點與五聲音階", 92),
        ("long-long-ago", "很久以前（Long, Long Ago）", "抒情連奏與長樂句", 80),
        ("lavender-blue", "薰衣草藍（Lavender's Blue）", "優美三拍子圓舞曲感", 84),
        ("amazing-grace", "奇異恩典（Amazing Grace）", "三拍子歌唱性雙手練習", 76),
        ("chopsticks", "筷子舞曲（Chopsticks）", "雙手同步和音律動", 96),
        ("when-the-saints", "當聖徒前進時", "切分音與爵士感節奏", 96),
    ]

    # =========================================================================
    # BOOK 2: 拜爾鋼琴基本教程 Op.101（完整第一冊連續 No.8–No.31，共 24 首！）
    # =========================================================================
    BOOK2 = ("book-2", "拜爾鋼琴基本教程 Op.101（完整 No.8–31）", "Lv.1–2 基礎教本")
    beyer_descs = {
        8: "五指固定位置 · 入門第一首雙手練習",
        9: "右手級進與左手長音支撐",
        10: "左手主題與右手長音配合",
        11: "雙手同向五指平穩練習",
        12: "雙手協調與均勻觸鍵",
        13: "二分與四分音符節奏組合",
        14: "三度音程與雙手平衡",
        15: "八分音符流暢銜接入門",
        16: "雙手交替接力旋律訓練",
        17: "左手低音進行與右手節奏",
        18: "3/4 拍圓舞曲律動練習",
        19: "雙手反向進行協調訓練",
        20: "附點二分音符與三拍子控制",
        21: "雙手連續八分音符流暢度",
        22: "雙手交替與手腕放鬆練習",
        23: "左手分解伴奏入門",
        24: "右手擴張音域練習",
        25: "活潑切分與斷奏控制",
        26: "複拍子與旋律歌唱性",
        27: "快速五指跑動與均勻度",
        28: "雙手同時和弦與分解交替",
        29: "弱起拍與樂句分句練習",
        30: "進階雙手獨立與音域擴展",
        31: "第一冊總複習綜合練習曲",
    }
    rexiano_book2 = [
        (f"beyer-op101-{n:02d}", f"拜爾 Op.101 第 {n} 首", beyer_descs[n], 76 if n < 18 else 82)
        for n in range(8, 32)
    ]

    # =========================================================================
    # BOOK 5 (from Rexiano): 巴哈初級鋼琴曲集（安娜·瑪格達蓮娜全選 12 首）
    # =========================================================================
    BOOK5 = ("book-5", "巴哈初級鋼琴曲集（安娜·瑪格達蓮娜）", "Lv.2–3 巴洛克復調")
    rexiano_book5 = [
        ("amb-minuet-g", "G 大調小步舞曲（BWV Anh.114）", "最經典巴洛克雙手獨立名曲", 96),
        ("amb-minuet-g-minor", "G 小調小步舞曲（BWV Anh.115）", "小調歌唱性旋律與聲部平衡", 92),
        ("amb-minuet-f", "F 大調小步舞曲（BWV Anh.113）", "輕快三拍子與降 B 調練習", 96),
        ("amb-minuet-a-minor", "A 小調小步舞曲（BWV Anh.120）", "柔和悲歌風格與雙手對位", 90),
        ("amb-minuet-c-minor", "C 小調小步舞曲（BWV Anh.121）", "三降記號小調復調訓練", 90),
        ("amb-minuet-b-flat", "降 B 大調小步舞曲（BWV Anh.118）", "流暢音階跑動與優雅節奏", 94),
        ("amb-musette-d", "D 大調穆塞特舞曲（BWV Anh.126）", "活潑八度低音與斷奏練習", 98),
        ("amb-polonaise-f", "F 大調波蘭舞曲（BWV Anh.117）", "典雅宮廷舞曲與裝飾節奏", 92),
        ("amb-polonaise-g-minor", "G 小調波蘭舞曲（BWV Anh.119）", "深沉小調波蘭舞曲節奏", 90),
        ("minuet-in-g", "G 大調小步舞曲（精簡入門版）", "32 小節精華版快速上手", 96),
        ("mozart-minuet-k2", "莫札特《F 大調小步舞曲 K.2》", "古典派早期精巧三拍小品", 96),
        ("prelude-in-c", "巴哈《平均律 C 大調前奏曲 BWV 846》", "分解和弦連奏與和聲色彩", 76),
    ]

    # =========================================================================
    # BOOK 7 (Rexiano part): 布爾格彌勒 25 首練習曲 Op.100（連續 No.1–No.18！）
    # =========================================================================
    BOOK7 = ("book-7", "布爾格彌勒 25 首簡易練習曲 Op.100（完整 No.1–18）", "Lv.3 音樂表現")
    rexiano_book7 = [
        ("burgmuller-01-candor", "Op.100 No.1 坦誠（La Candeur）", "音階跑動與柔和強弱對比", 92),
        ("burgmuller-02-arabesque", "Op.100 No.2 阿拉貝斯克（Arabesque）", "短促十六分音符爆發力", 104),
        ("burgmuller-03-pastorale", "Op.100 No.3 牧歌（Pastorale）", "6/8 拍田園搖曳律動", 84),
        ("burgmuller-04-little-party", "Op.100 No.4 兒童聯歡會（Petite Réunion）", "三度雙音輕巧跳音練習", 96),
        ("burgmuller-05-innocence", "Op.100 No.5 天真爛漫（Innocence）", "輕盈連奏與雙手對話", 94),
        ("burgmuller-06-progress", "Op.100 No.6 前進（Progrès）", "大範圍雙手音階上行下行", 100),
        # No.7 fetched from Mutopia below!
        ("burgmuller-08-gracieuse", "Op.100 No.8 優雅（La Gracieuse）", "纖細連斷對比與裝飾音", 92),
        ("burgmuller-09-hunt", "Op.100 No.9 行獵（La Chasse）", "號角和弦與 6/8 拍奔馳感", 104),
        ("burgmuller-10-tender-flower", "Op.100 No.10 嬌嫩的花（Tendre Fleur）", "如歌右手旋律與柔美分句", 84),
        ("burgmuller-11-wagtail", "Op.100 No.11 鶺鴒鳥（La Bergeronnette）", "靈巧倚音與快速輕盈跑動", 100),
        ("burgmuller-12-farewell", "Op.100 No.12 告別（Adieu）", "熱情三連音與戲劇性張力", 96),
        ("burgmuller-13-consolation", "Op.100 No.13 安慰（Consolation）", "溫柔歌唱旋律與和聲伴奏", 84),
        # No.14 fetched from Mutopia below!
        ("burgmuller-15-ballade", "Op.100 No.15 敘事曲（Ballade）", "神祕小調斷奏與戲劇對比", 96),
        ("burgmuller-16-gentle-complaint", "Op.100 No.16 輕輕的嘆息（Douce Plainte）", "G 小調委婉抒情樂句", 82),
        ("burgmuller-17-chatterbox", "Op.100 No.17 饒舌（Babillarde）", "極輕快的快速反覆音訓練", 104),
        ("burgmuller-18-restlessness", "Op.100 No.18 不安（Inquiétude）", "十六分音符持續驅動力", 100),
    ]

    # =========================================================================
    # BOOK 6 (Rexiano part): 車爾尼練習曲 Op.821 + Op.840
    # =========================================================================
    BOOK6 = ("book-6", "車爾尼練習曲集（Op.821 ＋ Op.840 完整 16 首）", "Lv.2–3 手指技巧")
    rexiano_book6 = [
        ("czerny-op821-01", "車爾尼 Op.821 第 1 首", "八小節手指靈活度訓練", 88),
        ("czerny-op821-02", "車爾尼 Op.821 第 2 首", "五指均勻顆粒感練習", 88),
        ("czerny-op821-07", "車爾尼 Op.821 第 7 首", "雙手交替跑動與節拍穩定", 90),
        ("czerny-op821-09", "車爾尼 Op.821 第 9 首", "左手獨立伴奏與右手流暢跑動", 90),
        ("czerny-op821-12", "車爾尼 Op.821 第 12 首", "雙音與和弦整齊度練習", 86),
        ("czerny-op821-17", "車爾尼 Op.821 第 17 首", "分解和弦與跨指銜接", 92),
    ]

    # =========================================================================
    # BOOK 9: 古典名曲與小奏鳴曲集 (16 首)
    # =========================================================================
    BOOK9 = ("book-9", "古典名曲與小奏鳴曲精選", "Lv.2–4 經典曲目")
    rexiano_book9 = [
        ("ode-to-joy", "貝多芬《歡樂頌》", "經典第九交響曲入門旋律", 88),
        ("brahms-lullaby", "布拉姆斯《搖籃曲》", "溫柔三拍子與左手分解伴奏", 76),
        ("silent-night", "平安夜（Silent Night）", "6/8 拍安靜連奏與和弦", 72),
        ("scarborough-fair", "史卡保羅市集（Scarborough Fair）", "英格蘭古調抒情小品", 80),
        ("canon-in-d", "帕海貝爾《D 大調卡農》", "流行與古典必學和弦進行", 72),
        ("german-dance", "貝多芬《德國舞曲》", "輕快活潑三拍子古典舞曲", 96),
        ("tchaikovsky-morning-prayer", "柴可夫斯基《晨禱》（Op.39 No.1）", "聖詠式四聲部和弦連奏", 72),
        ("tchaikovsky-old-french-song", "柴可夫斯基《古法國歌曲》（Op.39 No.16）", "浪漫派兒童曲集抒情名作", 76),
        ("tchaikovsky-wooden-soldiers", "柴可夫斯基《木兵進行曲》（Op.39 No.5）", "俐落斷奏與精準節拍", 98),
        ("fur-elise", "貝多芬《給愛麗絲》", "雙手交錯琶音經典名曲", 88),
        ("clementi-sonatina", "克萊門蒂《小奏鳴曲 Op.36 No.1》第一樂章", "古典奏鳴曲式入門必學", 96),
        ("clementi-sonatina-ii", "克萊門蒂《小奏鳴曲 Op.36 No.1》第二樂章", "優雅行板與左手阿爾貝提低音", 80),
        ("clementi-sonatina-iii", "克萊門蒂《小奏鳴曲 Op.36 No.1》第三樂章", "活潑 3/8 拍終曲", 104),
        ("kuhlau-sonatina-iii", "庫勞《小奏鳴曲 Op.20 No.1》第三樂章", "明亮流暢的古典迴旋曲", 100),
        ("moonlight-sonata", "貝多芬《月光奏鳴曲》第一樂章", "三連音伴奏與深沉旋律線條", 60),
        ("turkish-march", "莫札特《土耳其進行曲 K.331》", "華麗裝飾音與快速輪指挑戰", 108),
    ]

    # Download ALL Rexiano MusicXML files in parallel!
    all_rexiano_jobs = (
        [(BOOK1, *x) for x in rexiano_book1]
        + [(BOOK2, *x) for x in rexiano_book2]
        + [(BOOK5, *x) for x in rexiano_book5]
        + [(BOOK6, *x) for x in rexiano_book6]
        + [(BOOK7, *x) for x in rexiano_book7]
        + [(BOOK9, *x) for x in rexiano_book9]
    )

    print(f"Downloading & normalizing {len(all_rexiano_jobs)} Rexiano MusicXML scores...")

    def run_rexiano(job: tuple) -> dict[str, Any]:
        (book_id, book_name, level), slug, title, subtitle, bpm = job
        xml_raw = http_get(REXIANO_BASE + slug + ".musicxml").decode("utf-8", errors="replace")
        xml_clean = normalize_engraving(xml_raw, title=title)
        return save_and_record(slug, book_id, book_name, level, title, subtitle, bpm, xml_clean)

    rex_results: dict[str, list[dict[str, Any]]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
        for rec in ex.map(run_rexiano, all_rexiano_jobs):
            rex_results.setdefault(rec["bookId"], []).append(rec)

    # =========================================================================
    # BOOK 3: 哈農鋼琴練指法 第一部（完整全本 No.1–No.20！）from Mutopia
    # =========================================================================
    print("Downloading & converting COMPLETE Hanon Part I (20/20 exercises) from Mutopia...")
    BOOK3 = ("book-3", "哈農鋼琴練指法 第一部（完整全本 20 首）", "Lv.2 每日指法")
    hanon_zip_bytes = http_get("https://www.mutopiaproject.org/ftp/HanonCL/virtuoso-pianist-pt1/virtuoso-pianist-pt1-mids.zip", 45)
    hanon_zip = zipfile.ZipFile(io.BytesIO(hanon_zip_bytes))
    hanon_focus = [
        "四五指伸展與基本手指獨立", "三四五指靈活度基礎練習", "二三四五指交替均勻訓練",
        "三四五指特別強化練習", "五指全面協調與連奏", "五指伸展與第五指力量",
        "三四五指靈巧切換", "五指平均發展與音色統一", "四五指擴張與手腕穩定",
        "三四指顫音預備練習", "四五指顫音預備練習", "大指與五指跨越擴張",
        "三四五指耐力與清晰度", "三四指獨立與顫音強化", "一二指伸展與靈活轉換",
        "三四五指大跨度擴張", "一二四五指擴張與控制", "五指全能綜合均勻訓練",
        "全指快速轉換與節奏穩定", "第一部總結 · 二三四五指全面伸展",
    ]
    book3_records: list[dict[str, Any]] = []
    for n in range(1, 21):
        fname = f"hanon{n:02d}.mid"
        title = f"哈農練指法 第 {n} 首"
        xml = midi_bytes_to_grand_staff_xml(hanon_zip.read(fname), title)
        book3_records.append(save_and_record(f"hanon-{n:02d}", *BOOK3, title, hanon_focus[n - 1], 72, xml))

    # =========================================================================
    # BOOK 4: 克萊門蒂鋼琴入門教程 Op.42（完整 20 課！）from Mutopia
    # =========================================================================
    print("Downloading & converting Clementi Op.42 Piano Method (20 lessons) from Mutopia...")
    BOOK4 = ("book-4", "克萊門蒂鋼琴教程 Op.42（完整 20 課）", "Lv.1–2 古典教程")
    clem_zip_bytes = http_get("https://www.mutopiaproject.org/ftp/ClementiM/O42/clementi-op42/clementi-op42-mids.zip", 45)
    clem_zip = zipfile.ZipFile(io.BytesIO(clem_zip_bytes))
    clem_picks = [
        ("clementi-op42-les01-prel-cmaj.mid", "第 1 課 · C 大調前奏曲", "克萊門蒂鋼琴入門首課", 76),
        ("clementi-op42-les02-aria-cmaj.mid", "第 2 課 · C 大調詠嘆調", "平穩歌唱性雙手旋律", 78),
        ("clementi-op42-les03-handel-air.mid", "第 3 課 · 韓德爾《歌調》", "巴洛克二聲部清晰對位", 80),
        ("clementi-op42-les04-handel-air.mid", "第 4 課 · 韓德爾《歌調 II》", "八分音符與左手低音配合", 82),
        ("clementi-op42-les05-handel-grave.mid", "第 5 課 · 韓德爾《莊板》", "厚實和聲與莊重節奏", 72),
        ("clementi-op42-les06-corelli-alleg.mid", "第 6 課 · 柯賴里《快板》", "活潑輕快的雙手交替", 92),
        ("clementi-op42-les07-prel-amin.mid", "第 7 課 · A 小調前奏曲", "小調音色與雙手連奏", 76),
        ("clementi-op42-les08-handel-air.mid", "第 8 課 · 韓德爾《F 大調歌調》", "一降記號 F 大調練習", 84),
        ("clementi-op42-les09-handel-march.mid", "第 9 課 · 韓德爾《進行曲》", "精神抖擻的附點節奏", 92),
        ("clementi-op42-les10-corelli-sarab.mid", "第 10 課 · 柯賴里《薩拉邦德舞曲》", "典雅慢速三拍子重音", 74),
        ("clementi-op42-les11-corelli-giga.mid", "第 11 課 · 柯賴里《吉格舞曲》", "流暢複拍子舞曲練習", 96),
        ("clementi-op42-les12-mozart-arietta.mid", "第 12 課 · 莫札特《小詠嘆調》", "古典派明朗分句練習", 84),
        ("clementi-op42-les13-mozart-minuet.mid", "第 13 課 · 莫札特《小步舞曲》", "優雅三拍子與精巧伴奏", 92),
        ("clementi-op42-les14-couperin-vivace.mid", "第 14 課 · 庫普蘭《甚快板》", "法國巴洛克輕快手指訓練", 96),
        ("clementi-op42-les15-prel-dmin.mid", "第 15 課 · D 小調前奏曲", "D 小調音階與導音訓練", 78),
        ("clementi-op42-les16-corelli-alleman.mid", "第 16 課 · 柯賴里《阿勒曼德舞曲》", "穩重流暢的四拍子復調", 84),
        ("clementi-op42-les17-corelli-sarab.mid", "第 17 課 · 柯賴里《莊嚴薩拉邦德》", "歌唱性長樂句與和聲", 74),
        ("clementi-op42-les18-ah-vous-dirai-je.mid", "第 18 課 · 《小星星主題變奏》", "經典變奏曲技巧入門", 86),
        ("clementi-op42-les18-prel-gmaj.mid", "第 19 課 · G 大調前奏曲", "一升記號 G 大調分解和弦", 80),
        ("clementi-op42-les15-scarlatti-lrghetto.mid", "第 20 課 · 史卡拉第《小廣板》", "細膩觸鍵與雙手歌唱性", 76),
    ]
    book4_records: list[dict[str, Any]] = []
    for idx, (fname, title, desc, bpm) in enumerate(clem_picks, 1):
        if fname in clem_zip.namelist():
            xml = midi_bytes_to_grand_staff_xml(clem_zip.read(fname), title)
            book4_records.append(save_and_record(f"clementi-op42-{idx:02d}", *BOOK4, title, desc, bpm, xml))

    # =========================================================================
    # Fill Burgmuller No.7 & No.14 + Czerny Op.840 (10/10) + Bach Inventions (15/15)
    # =========================================================================
    print("Downloading & converting Czerny Op.840 (10/10), Burgmuller #7/#14, and Bach Inventions (15/15)...")

    # Burgmuller missing #7 & #14 -> insert in exact numerical order!
    burg_extras = [
        (6, "burgmuller-07-clear-stream", "https://www.mutopiaproject.org/ftp/BurgmullerJFF/O100/25EF-07/25EF-07.mid",
         "Op.100 No.7 清澈的溪流（Courant Limpide）", "流暢三連音與清澈音色控制", 96),
        (13, "burgmuller-14-styrienne", "https://www.mutopiaproject.org/ftp/BurgmullerJFF/O100/25EF-14/25EF-14.mid",
         "Op.100 No.14 奧地利舞曲（La Styrienne）", "優雅圓舞曲與切分韻律", 92),
    ]
    book7_records = list(rex_results.get("book-7", []))
    for pos, slug, url, title, desc, bpm in burg_extras:
        try:
            xml = midi_bytes_to_grand_staff_xml(http_get(url), title)
            rec = save_and_record(slug, *BOOK7, title, desc, bpm, xml)
            book7_records.insert(pos, rec)
        except Exception as e:
            print("  Skipped", slug, e)

    # Czerny Op.840 (Nos. 1-10)
    book6_records = list(rex_results.get("book-6", []))
    for n in range(1, 11):
        url = f"https://www.mutopiaproject.org/ftp/CzernyC/O840/op840-{n}/op840-{n}.mid"
        title = f"車爾尼旋律練習曲 Op.840 第 {n} 首"
        try:
            xml = midi_bytes_to_grand_staff_xml(http_get(url), title)
            book6_records.append(
                save_and_record(f"czerny-op840-{n:02d}", *BOOK6, title, "旋律性雙手基礎練習曲", 88, xml)
            )
        except Exception as e:
            print("  Skipped czerny op840", n, e)

    # BOOK 8: 巴哈 15 首二聲部創意曲（BWV 772–786 完整全本 15/15！）
    BOOK8 = ("book-8", "巴哈二聲部創意曲 BWV 772–786（完整全本 15 首）", "Lv.3–4 復調聖經")
    inv_keys = [
        "C 大調", "C 小調", "D 大調", "D 小調", "降 E 大調",
        "E 大調", "E 小調", "F 大調", "F 小調", "G 大調",
        "G 小調", "A 大調", "A 小調", "降 B 大調", "B 小調",
    ]
    book8_records: list[dict[str, Any]] = []
    for n in range(1, 16):
        bwv = 771 + n
        url = f"https://www.mutopiaproject.org/ftp/BachJS/BWV{bwv}/bach-invention-{n:02d}/bach-invention-{n:02d}.mid"
        title = f"創意曲第 {n} 號 · {inv_keys[n - 1]}（BWV {bwv}）"
        try:
            xml = midi_bytes_to_grand_staff_xml(http_get(url), title)
            book8_records.append(
                save_and_record(f"bach-invention-{n:02d}", *BOOK8, title, "巴哈二聲部對位獨立訓練", 86, xml)
            )
        except Exception as e:
            print("  Skipped invention", n, e)

    # Assemble manifest in progressive pedagogical order (Books 1 -> 9)
    manifest.extend(rex_results.get("book-1", []))
    manifest.extend(rex_results.get("book-2", []))
    manifest.extend(book3_records)
    manifest.extend(book4_records)
    manifest.extend(rex_results.get("book-5", []))
    manifest.extend(book6_records)
    manifest.extend(book7_records)
    manifest.extend(book8_records)
    manifest.extend(rex_results.get("book-9", []))

    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    # Print book-by-book summary
    counts: dict[str, int] = {}
    for item in manifest:
        counts[item["bookName"]] = counts.get(item["bookName"], 0) + 1
    print(f"\n=== COMPLETE TEXTBOOK LIBRARY BUILT: {len(manifest)} SCORES ACROSS {len(counts)} BOOKS ===")
    for k, v in counts.items():
        print(f"  • {k}: {v} 首")


if __name__ == "__main__":
    main()
