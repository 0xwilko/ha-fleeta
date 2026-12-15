"""Make FLEETA event clips play in any browser.

The clips are MP4 files written by the dashcam. Some arrive damaged: the
file's index (the table saying where each frame is) no longer matches the
frames in it, so a browser stops with a decode error after a second or so.

When ffmpeg is on the Home Assistant host (it normally is), each clip is
checked once when it is fetched:
- a clean clip keeps its picture as it is; its sound is turned into AAC (browsers
  do not play the dashcam's 11 kHz MP3 sound inside an MP4) and it is rearranged
  so it starts playing straight away;
- a damaged clip is rebuilt from the frames that really are in the file,
  then re-encoded so every browser can play it.
Without ffmpeg, or if anything fails, the clip is kept exactly as FLEETA sent it.

Everything here runs in Home Assistant's executor (it blocks).
"""

from __future__ import annotations

import logging
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile

_LOGGER = logging.getLogger(__name__)

STEP_TIMEOUT = 120
ORIGINAL = "original"
CLEAN = "clean"
REPAIRED = "repaired"

_DURATION = re.compile(r"Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)")
_START = b"\x00\x00\x00\x01"
# MPEG-2 and 2.5 layer III (what BlackVue records sound in): bitrates in kbit/s.
_MP3_KBPS = {1: 8, 2: 16, 3: 24, 4: 32, 5: 40, 6: 48, 7: 56, 8: 64, 9: 80, 10: 96, 11: 112, 12: 128, 13: 144, 14: 160}
_MP3_RATE = {(0, 0): 11025, (0, 1): 12000, (0, 2): 8000, (2, 0): 22050, (2, 1): 24000, (2, 2): 16000}
# Sound is turned into AAC: browsers do not play BlackVue's 11 kHz MP3 sound inside an MP4.
_SOUND = ["-c:a", "aac", "-ar", "44100", "-b:a", "64k"]
# H.264 frame and parameter NAL types that can sit in a dashcam clip.
_NAL_TYPES = (1, 5, 6, 7, 8, 9)


def _run(cmd: list[str]) -> tuple[int, str]:
    try:
        done = subprocess.run(  # noqa: S603 - fixed arguments, paths made here
            cmd, capture_output=True, timeout=STEP_TIMEOUT, check=False
        )
    except (OSError, subprocess.SubprocessError) as err:
        return -1, type(err).__name__
    return done.returncode, done.stderr.decode("utf-8", "replace")


def _errors(ffmpeg: str, path: Path) -> int:
    """How many decode errors ffmpeg reports playing the whole clip (-1: it would not open)."""
    code, err = _run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-i", str(path), "-f", "null", "-"])
    if code != 0:
        return -1
    return len([line for line in err.splitlines() if line.strip()])


def _duration(ffmpeg: str, path: Path) -> float | None:
    _, err = _run([ffmpeg, "-hide_banner", "-nostdin", "-i", str(path)])
    found = _DURATION.search(err)
    if not found:
        return None
    hours, minutes, seconds = found.groups()
    total = int(hours) * 3600 + int(minutes) * 60 + float(seconds)
    return total if total > 0 else None


def _box(data: bytes, name: bytes) -> tuple[int, int] | None:
    """Offset and size of a top-level MP4 box."""
    off = 0
    while off + 8 <= len(data):
        size, kind = struct.unpack(">I4s", data[off : off + 8])
        if size == 1 and off + 16 <= len(data):
            size = struct.unpack(">Q", data[off + 8 : off + 16])[0]
        elif size == 0:
            size = len(data) - off
        if size < 8:
            return None
        if kind == name:
            return off, size
        off += size
    return None


def _parameter_sets(data: bytes) -> list[bytes]:
    """The SPS and PPS from the clip's avcC box (needed to rebuild the video)."""
    at = data.find(b"avcC")
    if at < 0:
        return []
    c = data[at + 4 : at + 4 + 1024]
    try:
        sets: list[bytes] = []
        pos = 6
        for _ in range(c[5] & 0x1F):
            size = struct.unpack(">H", c[pos : pos + 2])[0]
            sets.append(c[pos + 2 : pos + 2 + size])
            pos += 2 + size
        count = c[pos]
        pos += 1
        for _ in range(count):
            size = struct.unpack(">H", c[pos : pos + 2])[0]
            sets.append(c[pos + 2 : pos + 2 + size])
            pos += 2 + size
    except (IndexError, struct.error):
        return []
    return [s for s in sets if s]


def _mp3_frame(data: bytes, pos: int) -> int:
    """Length of the MP3 frame starting here, or 0 if there isn't one."""
    if pos + 4 > len(data) or data[pos] != 0xFF or data[pos + 1] & 0xE0 != 0xE0:
        return 0
    version = (data[pos + 1] >> 3) & 3
    if (data[pos + 1] >> 1) & 3 != 1 or version not in (0, 2):
        return 0
    rate_key = (version, (data[pos + 2] >> 2) & 3)
    kbps = _MP3_KBPS.get(data[pos + 2] >> 4)
    if kbps is None or rate_key not in _MP3_RATE:
        return 0
    return 72000 * kbps // _MP3_RATE[rate_key] + ((data[pos + 2] >> 1) & 1)


def _nal_size(data: bytes, pos: int, end: int) -> int:
    """Size of the H.264 unit starting here (length-prefixed), or 0 if there isn't one."""
    if pos + 5 > end:
        return 0
    size = struct.unpack(">I", data[pos : pos + 4])[0]
    head = data[pos + 4]
    if 1 <= size <= 2_000_000 and pos + 4 + size <= end and not head & 0x80 and head & 0x1F in _NAL_TYPES:
        return size
    return 0


def _known(data: bytes, pos: int, end: int) -> bool:
    """True at the end of the data, or where a frame or sound starts."""
    return pos >= end - 5 or bool(_nal_size(data, pos, end)) or bool(_mp3_frame(data, pos))


def rebuild_streams(data: bytes) -> tuple[bytes, bytes, int]:
    """The clip's video (H.264 with start codes) and sound (MP3), found by reading the data itself.

    Returns the video, the sound and how many pictures were found.
    """
    mdat = _box(data, b"mdat")
    sets = _parameter_sets(data)
    if mdat is None or not sets:
        return b"", b"", 0
    end = min(len(data), mdat[0] + mdat[1])
    pos = mdat[0] + 8
    video = bytearray()
    sound = bytearray()
    pictures = 0
    while pos < end - 5:
        size = _nal_size(data, pos, end)
        # A frame only counts if what follows it is another frame, sound or the end:
        # this keeps random bytes in a damaged stretch from being read as a frame.
        if size and _known(data, pos + 4 + size, end):
            kind = data[pos + 4] & 0x1F
            if kind == 5:
                video += b"".join(_START + s for s in sets)
            video += _START + data[pos + 4 : pos + 4 + size]
            pictures += kind in (1, 5)
            pos += 4 + size
            continue
        frame = _mp3_frame(data, pos)
        if frame and pos + frame <= end and _known(data, pos + frame, end):
            sound += data[pos : pos + frame]
            pos += frame
            continue
        pos += 1
    return bytes(video), bytes(sound), pictures


def _repair(ffmpeg: str, src: Path, dst: Path, work: Path) -> bool:
    """Rebuild a damaged clip from its frames and re-encode it."""
    data = src.read_bytes()
    video, sound, pictures = rebuild_streams(data)
    seconds = _duration(ffmpeg, src)
    if pictures < 2 or not seconds:
        return False
    fps = f"{min(60.0, max(1.0, pictures / seconds)):.3f}"
    v_path, a_path = work / "v.h264", work / "a.mp3"
    v_path.write_bytes(video)
    inputs = ["-err_detect", "ignore_err", "-r", fps, "-f", "h264", "-i", str(v_path)]
    maps = ["-map", "0:v"]
    if len(sound) > 1000:
        a_path.write_bytes(sound)
        inputs += ["-err_detect", "ignore_err", "-f", "mp3", "-i", str(a_path)]
        maps += ["-map", "1:a", *_SOUND, "-shortest"]
    for video_codec in (["-c:v", "libx264", "-preset", "veryfast", "-crf", "24", "-pix_fmt", "yuv420p"], ["-c:v", "copy"]):
        code, _ = _run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-y", *inputs, *maps, *video_codec, "-movflags", "+faststart", str(dst)])
        if code == 0 and dst.is_file() and dst.stat().st_size > 1000 and _errors(ffmpeg, dst) >= 0:
            return True
    return False


def prepare(src: Path, dst: Path, ffmpeg: str | None = None) -> str:
    """Write a playable copy of the clip at dst and say how it was made.

    src is left in place for the caller to remove.
    """
    ffmpeg = ffmpeg or shutil.which("ffmpeg")
    if ffmpeg:
        try:
            with tempfile.TemporaryDirectory(prefix="fleeta_fix_") as tmp:
                work = Path(tmp)
                out = work / "out.mp4"
                found = _errors(ffmpeg, src)
                if found == 0:
                    code, _ = _run([ffmpeg, "-hide_banner", "-nostdin", "-v", "error", "-y", "-i", str(src),
                                    "-map", "0:v", "-map", "0:a?", "-c:v", "copy", *_SOUND, "-movflags", "+faststart", str(out)])
                    if code == 0 and out.is_file() and out.stat().st_size > 1000:
                        shutil.move(str(out), dst)
                        return CLEAN
                elif _repair(ffmpeg, src, out, work):
                    _LOGGER.debug("FLEETA clip had %s decode errors and was rebuilt", found)
                    shutil.move(str(out), dst)
                    return REPAIRED
        except (OSError, ValueError) as err:
            _LOGGER.debug("FLEETA clip could not be checked: %s", type(err).__name__)
    shutil.copyfile(src, dst)
    return ORIGINAL
