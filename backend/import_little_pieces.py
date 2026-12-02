from __future__ import annotations

import concurrent.futures
import json
from pathlib import Path
from typing import Any

from import_full_textbooks import OUT_DIR, http_get, midi_bytes_to_grand_staff_xml, save_and_record

MUTOPIA_FTP = "https://www.mutopiaproject.org/ftp/"

SCHUMANN_OP68 = (
    ("book-10", "舒曼《青少年鋼琴小曲集 Op.68》（20 首）", "Lv.2–3 鋼琴小曲集"),
    [
        ("schumann-op68-01", "SchumannR/O68/schumann-op68-01-melodie/schumann-op68-01-melodie.mid", "Op.68 No.1 旋律（Melodie）", "優美歌唱性右手旋律與平穩左手", 84),
        ("schumann-op68-02", "SchumannR/O68/schumann-op68-02-marche-militaire/schumann-op68-02-marche-militaire.mid", "Op.68 No.2 士兵進行曲（Soldatenmarsch）", "精神抖擻的附點進行曲經典", 104),
        ("schumann-op68-03", "SchumannR/O68/schumann-op68-03-chanson-fredonnee/schumann-op68-03-chanson-fredonnee.mid", "Op.68 No.3 哼唱曲（Trällerliedchen）", "輕柔連奏與溫和伴奏平衡", 84),
        ("schumann-op68-04", "SchumannR/O68/schumann-op68-04-choral/schumann-op68-04-choral.mid", "Op.68 No.4 聖詠曲（Ein Choral）", "四聲部和聲齊整觸鍵練習", 68),
        ("schumann-op68-05", "SchumannR/O68/schumann-op68-05-petite-piece/schumann-op68-05-petite-piece.mid", "Op.68 No.5 小曲（Stückchen）", "纖細流暢的連奏小品", 88),
        ("schumann-op68-06", "SchumannR/O68/schumann-op68-06-pauvre-orpheline/schumann-op68-06-pauvre-orpheline.mid", "Op.68 No.6 可憐的孤兒（Armes Waisenkind）", "A 小調哀婉表情與強弱控制", 74),
        ("schumann-op68-07", "SchumannR/O68/schumann-op68-07-chanson-du-chasseur/schumann-op68-07-chanson-du-chasseur.mid", "Op.68 No.7 獵人之歌（Jägerliedchen）", "6/8 拍狩獵號角節奏", 100),
        ("schumann-op68-08", "SchumannR/O68/schumann-op68-08-cavalier-sauvage/schumann-op68-08-cavalier-sauvage.mid", "Op.68 No.8 勇敢的騎士（Wilder Reiter）", "著名 6/8 拍急馳斷奏名曲", 108),
        ("schumann-op68-09", "SchumannR/O68/schumann-op68-09-chanson-populaire/schumann-op68-09-chanson-populaire.mid", "Op.68 No.9 民歌（Volksliedchen）", "小調悲歌與大調歡快對比", 84),
        ("schumann-op68-10", "SchumannR/O68/schumann-op68-10-gai-laboureur/schumann-op68-10-gai-laboureur.mid", "Op.68 No.10 快樂的農夫（Fröhlicher Landmann）", "左手主旋律經典必彈曲目", 96),
        ("schumann-op68-11", "SchumannR/O68/schumann-op68-11-sicilienne/schumann-op68-11-sicilienne.mid", "Op.68 No.11 西西里舞曲（Sizilianisch）", "6/8 拍輕巧搖曳舞曲", 92),
        ("schumann-op68-12", "SchumannR/O68/schumann-op68-12-Pere-Fouettard/schumann-op68-12-Pere-Fouettard.mid", "Op.68 No.12 聖誕老人（Knecht Ruprecht）", "快速三連音與戲劇張力", 104),
        ("schumann-op68-13", "SchumannR/O68/schumann-op68-13-Mai-cher-Mai/schumann-op68-13-Mai-cher-Mai.mid", "Op.68 No.13 五月，可愛的五月", "春日明朗的 E 大調抒情小品", 84),
        ("schumann-op68-14", "SchumannR/O68/schumann-op68-14-petite-etude/schumann-op68-14-petite-etude.mid", "Op.68 No.14 小練習曲（Kleine Studie）", "雙手如水般的分解和弦連奏", 92),
        ("schumann-op68-16", "SchumannR/O68/schumann-op68-16-premier-chagrin/schumann-op68-16-premier-chagrin.mid", "Op.68 No.16 最初的悲傷（Erster Verlust）", "極富詩意的小調對話樂句", 72),
        ("schumann-op68-18", "SchumannR/O68/schumann-op68-18-moissonneurs/schumann-op68-18-moissonneurs.mid", "Op.68 No.18 收割者之歌（Schnitterliedchen）", "輕快 6/8 拍田園歡樂曲", 96),
        ("schumann-op68-25", "SchumannR/O68/schumann-op68-25-theater/schumann-op68-25-theater.mid", "Op.68 No.25 戲院回憶（Nachklänge aus dem Theater）", "活潑戲劇性的進行曲小品", 96),
        ("schumann-op68-26", "SchumannR/O68/schumann-op68-26-sans-titre/schumann-op68-26-sans-titre.mid", "Op.68 No.26 無題小品（No.26）", "細膩內省的浪漫派和聲", 78),
        ("schumann-op68-32", "SchumannR/O68/schumann-op68-32-sheherazade/schumann-op68-32-sheherazade.mid", "Op.68 No.32 天方夜譚（Sheherazade）", "神秘溫柔的夜間敘事曲", 74),
        ("schumann-op68-36", "SchumannR/O68/schumann-op68-36-chant-de-marins-italiens/schumann-op68-36-chant-de-marins-italiens.mid", "Op.68 No.36 義大利水手之歌", "明亮熱情的 6/8 拍船歌", 96),
    ],
)

BACH_LITTLE_PRELUDES = (
    ("book-11", "巴哈《小前奏曲集》（Little Preludes · 8 首）", "Lv.2–3 巴洛克小曲集"),
    [
        ("bach-bwv924", "BachJS/BWV924/bwv924_prelude_c_major_mutopia/bwv924_prelude_c_major_mutopia.mid", "C 大調小前奏曲（BWV 924）", "雙手分解和弦入門名曲", 80),
        ("bach-bwv933", "BachJS/BWV933/bwv933/bwv933.mid", "六首小前奏曲 No.1 · C 大調（BWV 933）", "明朗對稱的巴洛克小品", 92),
        ("bach-bwv934", "BachJS/BWV934/bwv-934/bwv-934.mid", "六首小前奏曲 No.2 · C 小調（BWV 934）", "小步舞曲風格小調小曲", 88),
        ("bach-bwv935", "BachJS/BWV935/bwv-935/bwv-935.mid", "六首小前奏曲 No.3 · D 小調（BWV 935）", "三拍子雙手二聲部對話", 90),
        ("bach-bwv936", "BachJS/BWV936/bwv-936/bwv-936.mid", "六首小前奏曲 No.4 · D 大調（BWV 936）", "流暢歌唱性三聲部入門", 86),
        ("bach-bwv937", "BachJS/BWV937/bwv-937/bwv-937.mid", "六首小前奏曲 No.5 · E 大調（BWV 937）", "輕快活潑四升記號練習", 92),
        ("bach-bwv938", "BachJS/BWV938/bwv-938/bwv-938.mid", "六首小前奏曲 No.6 · E 小調（BWV 938）", "巴洛克對位小品壓軸曲", 90),
        ("bach-bwv999", "BachJS/BWV999/Bach_Prelude_BWV999/Bach_Prelude_BWV999.mid", "C 小調小前奏曲（BWV 999）", "深沉琶音與低音線條練習", 84),
    ],
)

ROMANTIC_MINIATURES = (
    ("book-12", "舒曼《兒時情景 Op.15》＋ 薩提鋼琴小品集（13 首）", "Lv.3 浪漫與現代小曲集"),
    [
        ("schumann-op15-01", "SchumannR/O15/SchumannOp15No01/SchumannOp15No01.mid", "舒曼 Op.15 No.1 異國與異國人", "三連音伴奏與如歌主旋律", 76),
        ("schumann-op15-02", "SchumannR/O15/SchumannOp15No02/SchumannOp15No02.mid", "舒曼 Op.15 No.2 奇怪的故事", "活潑講故事般的跳音與節奏", 92),
        ("schumann-op15-03", "SchumannR/O15/SchumannOp15No03/SchumannOp15No03.mid", "舒曼 Op.15 No.3 捉迷藏", "輕巧十六分音符追逐樂句", 104),
        ("schumann-op15-04", "SchumannR/O15/SchumannOp15No04/SchumannOp15No04.mid", "舒曼 Op.15 No.4 懇求的孩子", "溫柔撒嬌的細膩語氣變化", 76),
        ("schumann-op15-05", "SchumannR/O15/SchumannOp15No05/SchumannOp15No05.mid", "舒曼 Op.15 No.5 心滿意足", "溫暖明亮的 D 大調小品", 84),
        ("schumann-op15-06", "SchumannR/O15/SchumannOp15No06/SchumannOp15No06.mid", "舒曼 Op.15 No.6 重大事件", "莊重有力的和弦齊奏", 88),
        ("schumann-op15-07", "SchumannR/O15/SchumannOp15No07/SchumannOp15No07.mid", "舒曼 Op.15 No.7 夢幻曲（Träumerei）", "鋼琴小品史上最著名的抒情名作", 62),
        ("satie-gymnopedie-1", "SatieE/gymnopedie_1/gymnopedie_1.mid", "薩提《吉諾佩第 第 1 號》（Gymnopédie No.1）", "極簡靜謐三拍子 · 成人自學最愛", 68),
        ("satie-gymnopedie-2", "SatieE/gymnopedie_2/gymnopedie_2.mid", "薩提《吉諾佩第 第 2 號》（Gymnopédie No.2）", "柔和漂浮的和聲色彩", 68),
        ("satie-gymnopedie-3", "SatieE/gymnopedie_3/gymnopedie_3.mid", "薩提《吉諾佩第 第 3 號》（Gymnopédie No.3）", "沉靜內斂的三部曲終章", 68),
        ("satie-gnossienne-1", "SatieE/Gnossienne/no_1/no_1.mid", "薩提《格諾辛 第 1 號》（Gnossienne No.1）", "神秘異國調式與自由詩意", 74),
        ("satie-gnossienne-2", "SatieE/Gnossienne/no_2/no_2.mid", "薩提《格諾辛 第 2 號》（Gnossienne No.2）", "輕盈夢幻的印象派鋼琴小品", 76),
        ("satie-gnossienne-3", "SatieE/Gnossienne/no_3/no_3.mid", "薩提《格諾辛 第 3 號》（Gnossienne No.3）", "優雅沉思的慢板小品", 72),
    ],
)


def main() -> None:
    manifest_path = OUT_DIR / "manifest.json"
    existing: list[dict[str, Any]] = json.loads(manifest_path.read_text(encoding="utf-8"))
    # Remove any prior book-10/11/12 entries so re-runs stay idempotent
    existing = [x for x in existing if x["bookId"] not in ("book-10", "book-11", "book-12")]

    all_books = [SCHUMANN_OP68, BACH_LITTLE_PRELUDES, ROMANTIC_MINIATURES]
    jobs = [(meta, *item) for meta, items in all_books for item in items]

    def process(job: tuple) -> dict[str, Any] | None:
        (book_id, book_name, level), slug, rel_path, title, subtitle, bpm = job
        try:
            mid_bytes = http_get(MUTOPIA_FTP + rel_path, timeout=30)
            xml = midi_bytes_to_grand_staff_xml(mid_bytes, title)
            return save_and_record(slug, book_id, book_name, level, title, subtitle, bpm, xml)
        except Exception as e:
            print(f"  [skip] {slug}: {e}")
            return None

    added: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        for rec in ex.map(process, jobs):
            if rec is not None:
                added.append(rec)

    combined = existing + added
    manifest_path.write_text(json.dumps(combined, ensure_ascii=False, indent=2), encoding="utf-8")

    counts: dict[str, int] = {}
    for rec in added:
        counts[rec["bookName"]] = counts.get(rec["bookName"], 0) + 1
    print(f"Added {len(added)} piano little pieces! Library total: {len(combined)} scores.")
    for k, v in counts.items():
        print(f"  + {k}: {v} 首")


if __name__ == "__main__":
    main()
