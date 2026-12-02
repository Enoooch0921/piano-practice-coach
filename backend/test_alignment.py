import unittest

from alignment_service import align_and_evaluate, parse_musicxml_steps


def score(*measures: str) -> str:
    return "<score-partwise><part id='P1'>" + "".join(
        f"<measure number='{index}'>{content}</measure>"
        for index, content in enumerate(measures, 1)
    ) + "</part></score-partwise>"


def note(pitch: str, chord: bool = False) -> str:
    return f"<note>{'<chord/>' if chord else ''}<pitch><step>{pitch}</step><octave>4</octave></pitch><duration>1</duration></note>"


def ending(number: int, kind: str, location: str) -> str:
    return f"<barline location='{location}'><ending number='{number}' type='{kind}'/></barline>"


def performed(*events: tuple[int, float]) -> list[dict[str, float]]:
    return [{"midi": midi, "start": time, "end": time + 0.1} for midi, time in events]


class AlignmentTests(unittest.TestCase):
    def test_first_and_second_endings(self):
        first = ending(1, "start", "left") + note("D") + ending(1, "stop", "right")
        second = ending(2, "start", "left") + note("E") + ending(2, "stop", "right")
        xml = score(note("C"), first + "<barline><repeat direction='backward'/></barline>", second, note("F"))
        steps, stats = parse_musicxml_steps(xml)
        self.assertEqual([step.measure for step in steps], [1, 2, 1, 3, 4])
        self.assertEqual(stats["total_measures"], 4)
        report = align_and_evaluate(xml, performed((60, 0), (62, 0.6), (60, 1.2), (64, 1.8), (65, 2.4)))
        self.assertEqual(report["correct_notes"], 5)
        self.assertEqual(report["extra_notes"], 0)

    def test_partial_chord_has_per_note_results_and_no_rhythm_estimate(self):
        report = align_and_evaluate(score(note("C") + note("E", chord=True)), performed((60, 0)))
        self.assertEqual([(n["midi"], n["status"]) for n in report["step_results"][0]["notes"]],
                         [(60, "correct"), (64, "missed")])
        self.assertIsNone(report["rhythm_score"])
        self.assertIsNone(report["detected_bpm"])

    def test_extra_note_is_visible_in_hotspots(self):
        report = align_and_evaluate(score(note("C")), performed((60, 0), (67, 0)))
        self.assertEqual(report["extra_notes"], 1)
        self.assertEqual(report["hotspots"][0]["measure"], 1)


if __name__ == "__main__":
    unittest.main()
