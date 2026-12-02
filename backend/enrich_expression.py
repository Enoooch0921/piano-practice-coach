from __future__ import annotations

import json
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

OUT_DIR = Path(__file__).resolve().parents[1] / "frontend" / "public" / "textbooks"


def insert_direction(measure_el: ET.Element, direction_el: ET.Element, at_end: bool = False) -> None:
    """Insert a <direction> right after <attributes> (or at end of measure before <barline>)."""
    if at_end:
        barline = measure_el.find("barline")
        if barline is not None:
            idx = list(measure_el).index(barline)
            measure_el.insert(idx, direction_el)
        else:
            measure_el.append(direction_el)
        return

    children = list(measure_el)
    insert_idx = 0
    for i, ch in enumerate(children):
        if ch.tag in ("attributes", "print", "harmony"):
            insert_idx = i + 1
        else:
            break
    measure_el.insert(insert_idx, direction_el)


def make_dynamic_dir(dyn: str, staff: str = "1", words: str | None = None) -> ET.Element:
    d = ET.Element("direction", {"placement": "below"})
    dt = ET.SubElement(d, "direction-type")
    dy = ET.SubElement(dt, "dynamics")
    ET.SubElement(dy, dyn)
    if words:
        dt2 = ET.SubElement(d, "direction-type")
        w = ET.SubElement(dt2, "words", {"font-style": "italic"})
        w.text = words
    ET.SubElement(d, "staff").text = staff
    return d


def make_wedge_dir(wtype: str, staff: str = "1") -> ET.Element:
    d = ET.Element("direction", {"placement": "below"})
    dt = ET.SubElement(d, "direction-type")
    ET.SubElement(dt, "wedge", {"type": wtype})
    ET.SubElement(d, "staff").text = staff
    return d


def make_pedal_dir(ptype: str, staff: str = "2") -> ET.Element:
    d = ET.Element("direction", {"placement": "below"})
    dt = ET.SubElement(d, "direction-type")
    attrs = {"type": ptype, "line": "yes"}
    if ptype == "start":
        attrs["sign"] = "yes"
    ET.SubElement(dt, "pedal", attrs)
    ET.SubElement(d, "staff").text = staff
    return d


def add_notation_child(note_el: ET.Element, child_el: ET.Element) -> None:
    notations = note_el.find("notations")
    if notations is None:
        notations = ET.SubElement(note_el, "notations")
    notations.append(child_el)


def add_articulation(note_el: ET.Element, art_tag: str) -> None:
    notations = note_el.find("notations")
    if notations is None:
        notations = ET.SubElement(note_el, "notations")
    arts = notations.find("articulations")
    if arts is None:
        arts = ET.SubElement(notations, "articulations")
    if arts.find(art_tag) is None:
        ET.SubElement(arts, art_tag)


def classify_piece(item: dict[str, Any]) -> dict[str, Any]:
    """Determine musically appropriate expression style for each book / piece."""
    sid = item["id"]
    bid = item["bookId"]
    title = item["title"]

    is_pedaled = (
        bid in ("book-7", "book-10", "book-12")  # Burgmüller, Schumann Op.68, Schumann Op.15 + Satie
        or sid in (
            "improv-pop-01", "improv-pop-02", "improv-pop-03", "improv-pop-04",
            "improv-pop-05", "improv-pop-06", "improv-pop-07", "improv-pop-08",
            "improv-pop-10", "improv-pop-11", "improv-pop-12",
            "improv-jazz-01", "improv-jazz-02", "improv-jazz-03", "improv-jazz-04", "improv-jazz-06",
            "prelude-in-c", "canon-in-d", "brahms-lullaby", "silent-night",
            "amazing-grace", "long-long-ago", "lavender-blue", "scarborough-fair",
            "chopin-nocturne-op9-2", "tchaikovsky-morning-prayer", "tchaikovsky-old-french-song",
        )
    )
    # Exclude crisp staccato/march pieces from heavy sustain pedal
    is_staccato_march = any(
        k in sid
        for k in (
            "marche", "cavalier", "soldiers", "wooden", "musette", "hunt",
            "arabesque", "chatterbox", "little-party", "chopsticks", "yankee",
            "improv-pop-09", "improv-jazz-05", "improv-jazz-07", "improv-jazz-08",
        )
    )
    if is_staccato_march:
        is_pedaled = False

    # Base opening dynamic & expression word
    if "lullaby" in sid or "silent-night" in sid or "satie" in sid or "op15-07" in sid or "chagrin" in sid or "morning-prayer" in sid or "nocturne" in sid:
        init_dyn, expr_word = "p", "espressivo"
    elif "marche" in sid or "cavalier" in sid or "hunt" in sid or "soldiers" in sid or "progress" in sid:
        init_dyn, expr_word = "f", "energico"
    elif bid == "book-13":
        init_dyn, expr_word = "mp", "Pop Style"
    elif bid == "book-14":
        init_dyn, expr_word = "mp", "Jazz Feel"
    elif bid in ("book-3", "book-6"):
        init_dyn, expr_word = "mf", None
    elif bid in ("book-5", "book-8", "book-11"):
        init_dyn, expr_word = "mf", "cantabile"
    else:
        init_dyn, expr_word = "mf", "dolce" if is_pedaled else None

    # Phrase slurs work cleanly on single-voice lyrical/pedagogical pieces (skip Hanon 16ths & complex 3-voice pieces)
    add_slurs = bid not in ("book-3",) and not is_staccato_march

    return {
        "pedal": is_pedaled and item["hasTwoHands"],
        "staccato": is_staccato_march,
        "init_dyn": init_dyn,
        "expr_word": expr_word,
        "add_slurs": add_slurs,
        "fermata_end": is_pedaled or "lullaby" in sid or "op15-07" in sid or "amazing-grace" in sid or "improv-pop-12" in sid,
    }


def enrich_score(path: Path, item: dict[str, Any]) -> dict[str, int]:
    raw_txt = path.read_text(encoding="utf-8")
    root = ET.fromstring(raw_txt)
    part = root.find("part")
    if part is None:
        return {}
    measures = part.findall("measure")
    n_bars = len(measures)
    if n_bars == 0:
        return {}

    has_dyn = "<dynamics" in raw_txt
    has_wedge = "<wedge" in raw_txt
    has_slur = "<slur" in raw_txt
    has_pedal = "<pedal" in raw_txt
    has_fermata = "<fermata" in raw_txt

    style = classify_piece(item)
    added = {"dyn": 0, "wedge": 0, "slur": 0, "pedal": 0, "art": 0}

    # 1. Dynamics & Crescendo/Diminuendo Phrase Arches (only if score doesn't already have engraved dynamics)
    if not has_dyn:
        insert_direction(measures[0], make_dynamic_dir(style["init_dyn"], staff="1", words=style["expr_word"]))
        added["dyn"] += 1

        if n_bars >= 8:
            mid = n_bars // 2
            climax_dyn = "f" if style["init_dyn"] in ("mf", "f") else "mf"
            end_dyn = "p" if style["init_dyn"] == "p" else "mp"

            # Gentle crescendo leading into midpoint phrase peak
            if not has_wedge and mid >= 3:
                insert_direction(measures[mid - 2], make_wedge_dir("crescendo", staff="1"))
                insert_direction(measures[mid - 1], make_wedge_dir("stop", staff="1"), at_end=True)
                added["wedge"] += 1

            insert_direction(measures[mid], make_dynamic_dir(climax_dyn, staff="1"))
            added["dyn"] += 1

            # Gentle diminuendo into final cadence
            if not has_wedge and n_bars - mid >= 4:
                insert_direction(measures[n_bars - 2], make_wedge_dir("diminuendo", staff="1"))
                insert_direction(measures[n_bars - 1], make_wedge_dir("stop", staff="1"), at_end=True)
                added["wedge"] += 1

            if n_bars >= 12:
                insert_direction(measures[n_bars - 1], make_dynamic_dir(end_dyn, staff="1"))
                added["dyn"] += 1

    # 2. Sustain Pedal Markings (Ped. ─────┘) on lyrical / romantic / pop-ballad two-hand pieces!
    if style["pedal"] and not has_pedal and n_bars >= 2:
        for i, m in enumerate(measures):
            # Only place pedal on measures that have bass notes
            has_lh_notes = any(
                n.findtext("staff") == "2" and n.find("pitch") is not None
                for n in m.findall("note")
            )
            if not has_lh_notes:
                continue
            if i == 0:
                insert_direction(m, make_pedal_dir("start", staff="2"))
                added["pedal"] += 1
            elif i == n_bars - 1:
                insert_direction(m, make_pedal_dir("change", staff="2"))
                insert_direction(m, make_pedal_dir("stop", staff="2"), at_end=True)
                added["pedal"] += 1
            else:
                # Harmonic pedal change at the start of each bar (standard piano legato pedaling!)
                insert_direction(m, make_pedal_dir("change", staff="2"))
                added["pedal"] += 1

        # Guarantee pedal closes cleanly at the end if last bar had no LH notes
        if added["pedal"] > 0 and "<pedal" not in ET.tostring(measures[-1], encoding="unicode"):
            insert_direction(measures[-1], make_pedal_dir("stop", staff="2"), at_end=True)

    # 3. Phrase Slurs on Right-Hand Melody (every 2-bar phrase, only if no slurs exist & single RH voice)
    if style["add_slurs"] and not has_slur and n_bars >= 4:
        # Check RH voice count so we don't clutter 3-voice contrapuntal staves
        rh_voices = {
            n.findtext("voice", "1")
            for m in measures[:4]
            for n in m.findall("note")
            if n.findtext("staff", "1") == "1" and n.find("pitch") is not None
        }
        if len(rh_voices) <= 1:
            phrase_len = 2
            for p_start in range(0, n_bars, phrase_len):
                p_end = min(n_bars - 1, p_start + phrase_len - 1)
                start_notes = [
                    n for n in measures[p_start].findall("note")
                    if n.findtext("staff", "1") == "1" and n.find("pitch") is not None and n.find("chord") is None
                ]
                end_notes = [
                    n for n in measures[p_end].findall("note")
                    if n.findtext("staff", "1") == "1" and n.find("pitch") is not None and n.find("chord") is None
                ]
                if start_notes and end_notes and start_notes[0] is not end_notes[-1]:
                    add_notation_child(start_notes[0], ET.Element("slur", {"type": "start", "number": "1"}))
                    add_notation_child(end_notes[-1], ET.Element("slur", {"type": "stop", "number": "1"}))
                    added["slur"] += 1

    # 4. Crisp Staccato / Accent on Marches & Rhythmic Pop/Jazz Pieces
    if style["staccato"] and "<staccato" not in raw_txt:
        for m in measures:
            rh_notes = [
                n for n in m.findall("note")
                if n.findtext("staff", "1") == "1" and n.find("pitch") is not None and n.find("chord") is None
            ]
            if rh_notes:
                add_articulation(rh_notes[0], "accent")
                for n in rh_notes[1:]:
                    if n.findtext("type") in ("eighth", "quarter"):
                        add_articulation(n, "staccato")
                        added["art"] += 1

    # 5. Final Fermata on lyrical endings
    if style["fermata_end"] and not has_fermata:
        last_rh = [
            n for n in measures[-1].findall("note")
            if n.findtext("staff", "1") == "1" and n.find("pitch") is not None and n.find("chord") is None
        ]
        if last_rh:
            add_notation_child(last_rh[-1], ET.Element("fermata", {"type": "upright"}))

    if any(added.values()):
        ET.indent(root, space="  ")
        path.write_text('<?xml version="1.0" encoding="UTF-8"?>\n' + ET.tostring(root, encoding="unicode"), encoding="utf-8")
    return added


def main() -> None:
    manifest = json.loads((OUT_DIR / "manifest.json").read_text(encoding="utf-8"))
    totals = {"dyn": 0, "wedge": 0, "slur": 0, "pedal": 0, "art": 0}
    enriched_count = 0
    for item in manifest:
        p = OUT_DIR / f"{item['id']}.musicxml"
        res = enrich_score(p, item)
        if any(res.values()):
            enriched_count += 1
            for k, v in res.items():
                totals[k] += v

    print(f"Enriched {enriched_count}/{len(manifest)} scores with expression & pedal markings!")
    print(f"  + dynamics: {totals['dyn']}, hairpins: {totals['wedge']}, slurs: {totals['slur']}, pedal marks: {totals['pedal']}, articulations: {totals['art']}")


if __name__ == "__main__":
    main()
