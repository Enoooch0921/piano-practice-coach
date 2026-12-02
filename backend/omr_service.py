from __future__ import annotations

import asyncio
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps

from alignment_service import parse_musicxml_steps


def find_homr_binary() -> str | None:
    """Locate the homr CLI inside the active virtualenv or PATH."""
    venv_bin = Path(sys.executable).parent / "homr"
    if venv_bin.exists():
        return str(venv_bin)
    return shutil.which("homr")


def _prepare_image_from_upload(raw_bytes: bytes, filename: str, dest_dir: Path, page: int = 1) -> Path:
    """Convert PDF page or normalize smartphone photo (EXIF orientation + clean PNG) for OMR."""
    suffix = Path(filename or "sheet.png").suffix.lower()

    if suffix == ".pdf":
        import pypdfium2 as pdfium

        pdf_path = dest_dir / "input.pdf"
        pdf_path.write_bytes(raw_bytes)
        pdf = pdfium.PdfDocument(str(pdf_path))
        page_count = len(pdf)
        if page_count == 0:
            raise ValueError("PDF 檔案內沒有任何頁面。")
        page_index = max(0, min(page - 1, page_count - 1))
        bitmap = pdf[page_index].render(scale=3.0)  # ~216 DPI crisp staff lines
        pil_img = bitmap.to_pil()
        out_path = dest_dir / f"page_{page_index + 1}.png"
        pil_img.save(out_path, format="PNG")
        return out_path

    # Regular image (JPG / PNG / WEBP / HEIC-converted)
    in_path = dest_dir / f"raw{suffix or '.png'}"
    in_path.write_bytes(raw_bytes)
    with Image.open(in_path) as img:
        img = ImageOps.exif_transpose(img)
        if img.mode not in ("RGB", "L"):
            img = img.convert("RGB")
        # Cap extremely huge phone images (>3200px) so OMR doesn't OOM or stall
        max_dim = max(img.size)
        if max_dim > 3200:
            scale = 3200 / max_dim
            img = img.resize((int(img.width * scale), int(img.height * scale)), Image.Resampling.LANCZOS)
        out_path = dest_dir / "normalized_sheet.png"
        img.save(out_path, format="PNG")
    return out_path


async def recognize_sheet_music(
    raw_bytes: bytes,
    filename: str,
    page: int = 1,
) -> dict[str, Any]:
    """Run homr OMR on an uploaded photo/PDF and return standard MusicXML + score stats."""
    start_ts = time.perf_counter()
    suffix = Path(filename or "").suffix.lower()

    # Direct MusicXML / compressed .mxl passthrough
    if suffix in (".musicxml", ".xml", ".mxl"):
        if suffix == ".mxl":
            import io, zipfile
            with zipfile.ZipFile(io.BytesIO(raw_bytes)) as zf:
                xml_names = [n for n in zf.namelist() if n.endswith((".xml", ".musicxml")) and "META-INF" not in n]
                if not xml_names:
                    raise ValueError("MXL 壓縮檔內找不到有效的 MusicXML 檔案。")
                xml_text = zf.read(xml_names[0]).decode("utf-8", errors="replace")
        else:
            xml_text = raw_bytes.decode("utf-8", errors="replace")
        _, stats = parse_musicxml_steps(xml_text)
        return {
            "musicxml": xml_text,
            "stats": stats,
            "engine": "direct-musicxml",
            "processing_ms": int((time.perf_counter() - start_ts) * 1000),
            "warnings": [],
        }

    homr_bin = find_homr_binary()
    if not homr_bin:
        raise RuntimeError("後端尚未安裝 homr OMR 引擎，請先在 backend/.venv 安裝 homr。")

    with tempfile.TemporaryDirectory(prefix="piano_omr_") as tmp:
        tmp_dir = Path(tmp)
        image_path = await asyncio.to_thread(_prepare_image_from_upload, raw_bytes, filename, tmp_dir, page)

        env = os.environ.copy()
        env["PYTHONUNBUFFERED"] = "1"

        proc = await asyncio.create_subprocess_exec(
            homr_bin,
            str(image_path),
            cwd=str(tmp_dir),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            env=env,
        )
        try:
            stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=240)
        except asyncio.TimeoutError:
            proc.kill()
            raise RuntimeError("樂譜辨識逾時（超過 4 分鐘），建議裁切單頁清晰照片後再試一次。")

        stdout = stdout_b.decode("utf-8", errors="replace")
        stderr = stderr_b.decode("utf-8", errors="replace")

        xml_candidates = list(tmp_dir.glob("*.musicxml")) + list(tmp_dir.glob("*.xml"))
        if proc.returncode != 0 or not xml_candidates:
            err_tail = (stderr or stdout)[-600:].strip()
            raise RuntimeError(
                f"OMR 樂譜辨識失敗（請確認照片光線充足、五線譜水平清晰）。系統訊息：{err_tail}"
            )

        xml_path = xml_candidates[0]
        xml_text = xml_path.read_text(encoding="utf-8", errors="replace")
        _, stats = parse_musicxml_steps(xml_text)

        warnings: list[str] = []
        if stats["total_notes"] == 0:
            warnings.append("未能辨識出有效音符，請確認五線譜是否清晰完整。")
        elif stats["total_notes"] < 4:
            warnings.append("辨識到的音符較少，建議正對樂譜重拍並避免陰影遮擋。")

        return {
            "musicxml": xml_text,
            "stats": stats,
            "engine": "homr",
            "processing_ms": int((time.perf_counter() - start_ts) * 1000),
            "warnings": warnings,
        }
