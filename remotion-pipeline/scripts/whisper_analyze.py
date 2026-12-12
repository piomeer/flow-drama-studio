import argparse
import json
import math
import re
import subprocess
from fractions import Fraction
from pathlib import Path


def wsl_path(value):
    drive_path = re.fullmatch(r"([a-zA-Z]):[\\/](.*)", value)
    if drive_path:
        drive, tail = drive_path.groups()
        return Path(f"/mnt/{drive.lower()}/" + tail.replace("\\", "/"))
    return Path(value).expanduser()


def frame_rate(stream):
    for field in ("avg_frame_rate", "r_frame_rate"):
        value = stream.get(field)
        if value not in (None, "N/A", "0/0"):
            fps = float(Fraction(value))
            if fps > 0:
                return fps
    raise ValueError("ffprobe did not report a valid frame rate")


def probe_video(video_path):
    completed = subprocess.run(
        [
            "ffprobe", "-v", "error", "-show_format", "-show_streams",
            "-of", "json", str(video_path),
        ],
        check=True,
        capture_output=True,
        text=True,
        encoding="utf-8",
    )
    probe = json.loads(completed.stdout)
    streams = probe.get("streams", [])
    video = next((stream for stream in streams if stream["codec_type"] == "video"), None)
    audio = next((stream for stream in streams if stream["codec_type"] == "audio"), None)
    if video is None and audio is None:
        raise ValueError("ffprobe did not find a video or audio stream")
    duration = probe.get("format", {}).get("duration")
    if duration in (None, "N/A"):
        duration = (video if video is not None else audio).get("duration")
    if duration in (None, "N/A"):
        raise ValueError("ffprobe did not report a media duration")
    duration = float(duration)
    if not math.isfinite(duration) or duration <= 0:
        raise ValueError("ffprobe did not report a valid media duration")
    width = height = fps = None
    if video is not None:
        width, height = video.get("width", 0), video.get("height", 0)
        if not isinstance(width, int) or not isinstance(height, int) or width <= 0 or height <= 0:
            raise ValueError("ffprobe did not report valid video dimensions")
        fps = frame_rate(video)
    return {
        "durationSec": duration,
        "width": width,
        "height": height,
        "fps": fps,
        "hasAudio": audio is not None,
    }


def analyze_item(item, model, fp16):
    video_path = wsl_path(item["videoPath"])
    try:
        metadata = probe_video(video_path)
    except subprocess.CalledProcessError as exc:
        raise RuntimeError(f"ffprobe failed for {video_path}: {exc.stderr.strip()}") from exc
    except ValueError as exc:
        raise RuntimeError(f"ffprobe failed for {video_path}: {exc}") from exc

    result = {
        "captureId": item["captureId"],
        **metadata,
        "transcript": "",
        "segments": [],
        "words": [],
    }
    if not metadata["hasAudio"]:
        return result

    transcription = model.transcribe(
        str(video_path),
        language=item.get("language") or "en",
        word_timestamps=True,
        condition_on_previous_text=False,
        fp16=fp16,
    )
    result["transcript"] = transcription["text"].strip()
    for segment in transcription["segments"]:
        result["segments"].append({
            "start": segment["start"],
            "end": segment["end"],
            "text": segment["text"].strip(),
            "noSpeechProb": segment["no_speech_prob"],
            "avgLogprob": segment["avg_logprob"],
        })
        result["words"].extend({
            "word": word["word"].strip(),
            "start": round(word["start"], 3),
            "end": round(word["end"], 3),
            "probability": round(word["probability"], 3),
        } for word in segment.get("words", []))
    return result


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", required=True, type=wsl_path)
    parser.add_argument("--output", required=True, type=wsl_path)
    args = parser.parse_args()

    import torch
    import whisper

    manifest = json.loads(args.manifest.read_text(encoding="utf-8-sig"))
    model_name = manifest["model"]
    download_root = wsl_path(manifest["download_root"])
    download_root.mkdir(parents=True, exist_ok=True)
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = whisper.load_model(model_name, device=device, download_root=str(download_root))
    fp16 = device == "cuda"

    items = [analyze_item(item, model, fp16) for item in manifest["items"]]
    args.output.parent.mkdir(parents=True, exist_ok=True)
    payload = {"model": model_name, "device": device, "items": items}
    args.output.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
