from __future__ import annotations

import concurrent.futures
import io
import json
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from typing import Any

from alignment_service import parse_musicxml_steps
from import_full_textbooks import OUT_DIR, http_get, midi_bytes_to_grand_staff_xml, normalize_engraving, save_and_record
from import_little_pieces import BACH_LITTLE_PRELUDES, MUTOPIA_FTP, ROMANTIC_MINIATURES, SCHUMANN_OP68

MUSETRAINER_BASE = "https://raw.githubusercontent.com/musetrainer/library/master/scores/"


def extract_mxl_xml(mxl_bytes: bytes) -> str:
    with zipfile.ZipFile(io.BytesIO(mxl_bytes)) as zf:
        xml_names = [n for n in zf.namelist() if n.endswith((".xml", ".musicxml")) and "META-INF" not in n]
        if not xml_names:
            raise ValueError("No MusicXML found inside .mxl")
        return zf.read(xml_names[0]).decode("utf-8", errors="replace")


def set_xml_title(xml_text: str, title: str) -> str:
    root = ET.fromstring(xml_text)
    work = root.find("work")
    if work is None:
        work = ET.Element("work")
        root.insert(0, work)
    wt = work.find("work-title")
    if wt is None:
        wt = ET.SubElement(work, "work-title")
    wt.text = title
    # Only add beaming if the professionally engraved MXL lacks <beam> tags
    if "<beam" not in xml_text:
        return normalize_engraving('<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode"), title=title)
    return '<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode")


def main() -> None:
    manifest_path = OUT_DIR / "manifest.json"
    manifest: list[dict[str, Any]] = json.loads(manifest_path.read_text(encoding="utf-8"))
    by_id = {m["id"]: m for m in manifest}

    # =========================================================================
    # PART 1: Re-convert ALL Mutopia MIDI scores with fixed multi-voice grand staff merger!
    # =========================================================================
    print("1/2 Re-converting Mutopia multi-voice scores with fixed RH/LH voice preservation...")

    # Clementi Op.42 zip
    clem_zip = zipfile.ZipFile(io.BytesIO(http_get(
        "https://www.mutopiaproject.org/ftp/ClementiM/O42/clementi-op42/clementi-op42-mids.zip", 45
    )))
    clem_files = [
        "clementi-op42-les01-prel-cmaj.mid", "clementi-op42-les02-aria-cmaj.mid", "clementi-op42-les03-handel-air.mid",
        "clementi-op42-les04-handel-air.mid", "clementi-op42-les05-handel-grave.mid", "clementi-op42-les06-corelli-alleg.mid",
        "clementi-op42-les07-prel-amin.mid", "clementi-op42-les08-handel-air.mid", "clementi-op42-les09-handel-march.mid",
        "clementi-op42-les10-corelli-sarab.mid", "clementi-op42-les11-corelli-giga.mid", "clementi-op42-les12-mozart-arietta.mid",
        "clementi-op42-les13-mozart-minuet.mid", "clementi-op42-les14-couperin-vivace.mid", "clementi-op42-les15-prel-dmin.mid",
        "clementi-op42-les16-corelli-alleman.mid", "clementi-op42-les17-corelli-sarab.mid", "clementi-op42-les18-ah-vous-dirai-je.mid",
        "clementi-op42-les18-prel-gmaj.mid", "clementi-op42-les15-scarlatti-lrghetto.mid",
    ]
    for idx, fname in enumerate(clem_files, 1):
        slug = f"clementi-op42-{idx:02d}"
        if slug in by_id and fname in clem_zip.namelist():
            old = by_id[slug]
            xml = midi_bytes_to_grand_staff_xml(clem_zip.read(fname), old["title"])
            old.update(save_and_record(slug, old["bookId"], old["bookName"], old["level"], old["title"], old["subtitle"], old["bpm"], xml))

    # Collect all individual Mutopia MIDI URLs to re-convert cleanly in parallel
    mutopia_jobs: list[tuple[str, str]] = [
        ("burgmuller-07-clear-stream", MUTOPIA_FTP + "BurgmullerJFF/O100/25EF-07/25EF-07.mid"),
        ("burgmuller-14-styrienne", MUTOPIA_FTP + "BurgmullerJFF/O100/25EF-14/25EF-14.mid"),
    ]
    for n in range(1, 11):
        mutopia_jobs.append((f"czerny-op840-{n:02d}", MUTOPIA_FTP + f"CzernyC/O840/op840-{n}/op840-{n}.mid"))
    for _, items in (SCHUMANN_OP68, BACH_LITTLE_PRELUDES, ROMANTIC_MINIATURES):
        for slug, rel_path, *_ in items:
            mutopia_jobs.append((slug, MUTOPIA_FTP + rel_path))

    def reconvert_one(job: tuple[str, str]) -> str:
        slug, url = job
        if slug not in by_id:
            return f"skip:{slug}"
        old = by_id[slug]
        xml = midi_bytes_to_grand_staff_xml(http_get(url, 30), old["title"])
        old.update(save_and_record(slug, old["bookId"], old["bookName"], old["level"], old["title"], old["subtitle"], old["bpm"], xml))
        return slug

    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        list(ex.map(reconvert_one, mutopia_jobs))

    # =========================================================================
    # PART 2: Replace truncated classical excerpts with FULL professionally engraved .mxl editions!
    # =========================================================================
    print("2/2 Upgrading abbreviated famous pieces to COMPLETE full-length engraved MusicXML scores...")
    FULL_UPGRADES = [
        # (existing_slug_or_new, mxl_filename, title, subtitle, bpm, book_id_if_new)
        ("ode-to-joy", "Ode_to_Joy_Easy_variation.mxl", "貝多芬《歡樂頌》（完整雙手版）", "完整雙手變奏編排，含標準連音與表情", 88, None),
        ("happy-birthday", "Happy_Birthday_To_You_Piano.mxl", "生日快樂歌（完整雙手伴奏版）", "完整三拍子雙手鋼琴編曲", 84, None),
        ("minuet-in-g", "Bach_Minuet_in_G_Major_BWV_Anh._114.mxl", "G 大調小步舞曲（BWV Anh.114 完整原版）", "完整 32 小節巴洛克經典原譜", 96, None),
        ("prelude-in-c", "Prelude_I_in_C_major_BWV_846_-_Well_Tempered_Clavier_First_Book.mxl", "巴哈《平均律 C 大調前奏曲 BWV 846》（完整 35 小節）", "完整全曲分解和弦連奏名作", 76, None),
        ("canon-in-d", "Canon_in_D_easy.mxl", "帕海貝爾《D 大調卡農》（完整雙手版）", "完整多段變奏流行與古典必學曲", 72, None),
        ("fur-elise", "Fur_Elise.mxl", "貝多芬《給愛麗絲》（完整全曲原版）", "完整 A-B-A-C-A 全曲原譜", 88, None),
        ("moonlight-sonata", "Sonate_No._14_Moonlight_1st_Movement.mxl", "貝多芬《月光奏鳴曲》第一樂章（完整 69 小節）", "完整全樂章三連音與深沉旋律", 58, None),
        ("turkish-march", "WA_Mozart_Marche_Turque_Turkish_March_fingered.mxl", "莫札特《土耳其進行曲 K.331》（完整含指法版）", "完整全曲含演奏指法標記", 108, None),
        ("satie-gymnopedie-1", "Erik_Satie_-_Gymnopedie_No.1.mxl", "薩提《吉諾佩第 第 1 號》（完整原版）", "完整 78 小節靜謐三拍子原譜", 68, None),
        # Also add 3 beloved complete classics into Book 9!
        ("greensleeves-full", "Greensleeves_for_Piano_easy_and_beautiful.mxl", "《綠袖子》鋼琴完整抒情版", "英格蘭經典古調完整雙手編曲", 80, "book-9"),
        ("mozart-k545-full", "Mozart_-_Piano_Sonata_No._16_-_Allegro.mxl", "莫札特《C 大調鋼琴奏鳴曲 K.545》第一樂章（完整版）", "最著名的古典鋼琴奏鳴曲完整樂章", 112, "book-9"),
        ("chopin-nocturne-op9-2", "Nocturne_in_E-flat_Major_Op._9_No._2_Easy.mxl", "蕭邦《降 E 大調夜曲 Op.9 No.2》（完整精編版）", "浪漫派夜曲代表作完整版", 66, "book-9"),
    ]

    for slug, mxl_name, title, subtitle, bpm, new_book_id in FULL_UPGRADES:
        try:
            mxl_bytes = http_get(MUSETRAINER_BASE + mxl_name, 30)
            xml_text = set_xml_title(extract_mxl_xml(mxl_bytes), title)
            if slug in by_id:
                old = by_id[slug]
                rec = save_and_record(slug, old["bookId"], old["bookName"], old["level"], title, subtitle, bpm, xml_text)
                old.update(rec)
                print(f"  [upgraded] {slug:24s} -> {rec['totalMeasures']} bars, {rec['totalNotes']} notes")
            elif new_book_id:
                rec = save_and_record(slug, "book-9", "古典名曲與小奏鳴曲精選", "Lv.2–4 經典曲目", title, subtitle, bpm, xml_text)
                # Insert into Book 9 section
                b9_idx = max(i for i, m in enumerate(manifest) if m["bookId"] == "book-9")
                manifest.insert(b9_idx + 1, rec)
                by_id[slug] = rec
                print(f"  [added]    {slug:24s} -> {rec['totalMeasures']} bars, {rec['totalNotes']} notes")
        except Exception as e:
            print(f"  [error] {slug}: {e}")

    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")

    # Verify post-repair desync count!
    desynced = []
    for item in manifest:
        root = ET.parse(OUT_DIR / f"{item['id']}.musicxml").getroot()
        bad_bars = 0
        for part in root.findall("part"):
            div = 1; beats = 4; btype = 4
            for m in part.findall("measure"):
                a = m.find("attributes")
                if a is not None:
                    d = a.findtext("divisions")
                    if d: div = max(1, int(float(d)))
                    t = a.find("time")
                    if t is not None:
                        if t.findtext("beats"): beats = int(t.findtext("beats"))
                        if t.findtext("beat-type"): btype = int(t.findtext("beat-type"))
                exp_div = int(round(beats * (4.0 / btype) * div))
                cur = 0; last_on = 0; staff_max = {}
                for ch in m:
                    if ch.tag == "backup": cur -= int(float(ch.findtext("duration", "0")))
                    elif ch.tag == "forward": cur += int(float(ch.findtext("duration", "0")))
                    elif ch.tag == "note":
                        if ch.find("grace") is not None: continue
                        is_c = ch.find("chord") is not None
                        dur = int(float(ch.findtext("duration", "0")))
                        on = last_on if is_c else cur
                        if not is_c:
                            last_on = on
                            cur += dur
                        st = ch.findtext("staff", "1")
                        staff_max[st] = max(staff_max.get(st, 0), on + dur)
                if cur < 0 or any(v > exp_div * 1.15 for v in staff_max.values()):
                    bad_bars += 1
        if bad_bars > 0:
            desynced.append((item["id"], bad_bars))

    print(f"\n=== REPAIR COMPLETE: {len(manifest)} scores, remaining desynced scores: {len(desynced)} ===")
    if desynced:
        print("  Remaining:", desynced[:15])


if __name__ == "__main__":
    main()
