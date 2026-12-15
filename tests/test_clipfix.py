"""Tests for making dashcam clips play in any browser."""

from __future__ import annotations

from pathlib import Path
import shutil
import struct
import subprocess

import pytest

from custom_components.fleeta import clipfix

FFMPEG = shutil.which("ffmpeg")
needs_ffmpeg = pytest.mark.skipif(FFMPEG is None, reason="ffmpeg is not installed")


def _dashcam_like(path: Path) -> None:
    """A short clip like BlackVue's: H.264 picture at 10 fps and 11 kHz MP3 sound in an MP4."""
    subprocess.run(
        [FFMPEG, "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x240:rate=10:duration=4",
         "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=11025:duration=4",
         "-c:v", "libx264", "-g", "10", "-pix_fmt", "yuv420p", "-c:a", "libmp3lame", "-ar", "11025", "-ac", "1",
         "-strict", "-1", "-shortest", str(path)],
        check=True,
    )


def _damage(src: Path, dst: Path) -> None:
    """Push the data after the first second along, as in damaged FLEETA clips (the index no longer matches)."""
    data = bytearray(src.read_bytes())
    off = 0
    while off < len(data):
        size, kind = struct.unpack(">I4s", data[off : off + 8])
        if kind == b"mdat":
            break
        off += size
    cut = off + 8 + (size - 8) // 4
    data[cut:cut] = bytes(range(7, 250)) * 3
    # Keep the mdat size right so the file still opens.
    data[off : off + 4] = struct.pack(">I", size + 3 * 243)
    dst.write_bytes(bytes(data))


def _errors(path: Path) -> int:
    done = subprocess.run([FFMPEG, "-v", "error", "-i", str(path), "-f", "null", "-"], capture_output=True, check=False)
    return len([x for x in done.stderr.decode().splitlines() if x.strip()])


def _codecs(path: Path) -> list[str]:
    done = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=codec_name", "-of", "csv=p=0", str(path)],
                          capture_output=True, check=False, text=True)
    return done.stdout.split()


@needs_ffmpeg
def test_clean_clip_keeps_its_picture_and_gets_aac_sound(tmp_path: Path) -> None:
    """A clean clip keeps its picture and gets sound every browser plays."""
    src, out = tmp_path / "in.mp4", tmp_path / "out.mp4"
    _dashcam_like(src)
    assert clipfix.prepare(src, out) == clipfix.CLEAN
    assert _errors(out) == 0
    if shutil.which("ffprobe"):
        assert _codecs(out) == ["h264", "aac"]


@needs_ffmpeg
def test_damaged_clip_is_rebuilt(tmp_path: Path) -> None:
    """A clip whose index no longer matches its frames is rebuilt from the frames and plays cleanly."""
    good, bad, out = tmp_path / "good.mp4", tmp_path / "bad.mp4", tmp_path / "out.mp4"
    _dashcam_like(good)
    _damage(good, bad)
    assert _errors(bad) > 0
    video, sound, pictures = clipfix.rebuild_streams(bad.read_bytes())
    assert pictures >= 38  # 40 pictures in the clip
    assert len(sound) > 1000
    assert clipfix.prepare(bad, out) == clipfix.REPAIRED
    assert _errors(out) == 0


def test_without_ffmpeg_the_clip_is_kept_as_sent(tmp_path: Path) -> None:
    """With no ffmpeg (or one that fails) the clip is kept exactly as FLEETA sent it."""
    src, out = tmp_path / "in.mp4", tmp_path / "out.mp4"
    src.write_bytes(b"\x00\x00\x00\x18ftypmp42" + b"\x01" * 4000)
    assert clipfix.prepare(src, out, ffmpeg=str(tmp_path / "no-ffmpeg")) == clipfix.ORIGINAL
    assert out.read_bytes() == src.read_bytes()


def test_rebuild_ignores_files_without_video() -> None:
    """Data that is not an MP4 with H.264 gives nothing to rebuild."""
    assert clipfix.rebuild_streams(b"not a video at all") == (b"", b"", 0)
