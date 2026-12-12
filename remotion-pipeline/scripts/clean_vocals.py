import argparse
import json
import math
import re
import subprocess
import tempfile
import time
import wave
from pathlib import Path

from whisper_analyze import wsl_path


MODEL_NAME = "HDEMUCS_HIGH_MUSDB_PLUS"
DEFAULT_SAMPLE_RATE = 44100
PEAK_LIMIT_DB = -1.5


def run_media(args, **kwargs):
    try:
        return subprocess.run(args, check=True, capture_output=True, **kwargs)
    except subprocess.CalledProcessError as exc:
        stderr = exc.stderr.decode("utf-8", errors="replace") if isinstance(exc.stderr, bytes) else exc.stderr
        raise RuntimeError(f"{Path(args[0]).name} failed: {stderr.strip()}") from exc


def ffmpeg(*args, **kwargs):
    return run_media(["/usr/bin/ffmpeg", "-nostdin", "-hide_banner", "-y", *args], **kwargs)


def extract_audio(video_path, wav_path, sample_rate):
    probe = run_media([
        "/usr/bin/ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=start_time,duration:format=start_time,duration",
        "-of", "json", str(video_path),
    ], text=True, encoding="utf-8")
    metadata = json.loads(probe.stdout)
    streams = metadata.get("streams", [])
    if not streams:
        raise ValueError("source has no video stream")
    video = streams[0]
    container = metadata["format"]
    duration_value = video.get("duration")
    start_value = video.get("start_time")
    if duration_value in (None, "N/A"):
        duration_value = container.get("duration", "nan")
    if start_value in (None, "N/A"):
        start_value = container.get("start_time")
    if start_value in (None, "N/A"):
        start_value = 0
    duration, start = float(duration_value), float(start_value)
    if not math.isfinite(duration) or duration <= 0 or not math.isfinite(start):
        raise ValueError("source has no valid video timeline")

    # Preserve the audio offset from the video start and pad a short audio stream.
    ffmpeg(
        "-loglevel", "error", "-copyts", "-itsoffset", f"{-start:.9f}", "-i", str(video_path),
        "-map", "0:a:0", "-af", f"aresample={sample_rate}:async=1:first_pts=0,apad",
        "-t", f"{duration:.9f}", "-ac", "2", "-ar", str(sample_rate), "-c:a", "pcm_s16le", str(wav_path),
    )


def separate_vocals(waveform, model, sample_rate, device, torch):
    mean = waveform.mean()
    std = waveform.std(unbiased=False)
    if std.item() < 1e-8:
        return torch.zeros_like(waveform[0])

    waveform = (waveform - mean) / std
    vocals_index = model.sources.index("vocals")
    num_samples = waveform.shape[-1]
    vocals = torch.zeros_like(waveform[0])
    chunk_size = 8 * sample_rate
    overlap = sample_rate
    fade_in = torch.linspace(0, 1, overlap)
    with torch.inference_mode():
        for start in range(0, num_samples, chunk_size - overlap):
            end = min(start + chunk_size, num_samples)
            chunk = waveform[:, start:end].unsqueeze(0).to(device)
            mono = model(chunk)[0, vocals_index].mean(dim=0).cpu()
            if start:
                mono[:overlap] *= fade_in
            if end < num_samples:
                mono[-overlap:] *= 1 - fade_in
            vocals[start:end] += mono
            if end == num_samples:
                break
    return vocals * std + mean


def loudness_stats(vocals_path, target_lufs, filter_prefix=""):
    loudnorm = f"loudnorm=I={target_lufs}:TP={PEAK_LIMIT_DB}:LRA=11:print_format=json"
    result = ffmpeg(
        "-i", str(vocals_path), "-filter_complex", filter_prefix + loudnorm, "-f", "null", "-",
        text=True, encoding="utf-8",
    )
    match = re.search(r'\{\s*"input_i"[\s\S]*?\}', result.stderr)
    if not match:
        raise RuntimeError("FFmpeg did not report loudnorm measurements")
    stats = json.loads(match.group())
    return float(stats["input_i"]), float(stats["input_tp"])


def active_range_filter(ranges, sample_rate, num_samples):
    intervals = []
    for active in ranges:
        start = max(0, round(active["startSec"] * sample_rate))
        end = min(num_samples, round(active["endSec"] * sample_rate))
        if end > start:
            intervals.append((start, end))
    if not intervals:
        return None

    if len(intervals) == 1:
        start, end = intervals[0]
        return f"[0:a]atrim=start_sample={start}:end_sample={end},asetpts=PTS-STARTPTS,"

    split_labels = "".join(f"[in{index}]" for index in range(len(intervals)))
    trim_filters = "".join(
        f"[in{index}]atrim=start_sample={start}:end_sample={end},asetpts=PTS-STARTPTS[out{index}];"
        for index, (start, end) in enumerate(intervals)
    )
    concat_labels = "".join(f"[out{index}]" for index in range(len(intervals)))
    return f"[0:a]asplit={len(intervals)}{split_labels};{trim_filters}{concat_labels}concat=n={len(intervals)}:v=0:a=1,"


def normalize_vocals(vocals_path, output_path, ranges, target_lufs, sample_rate, num_samples):
    if ranges:
        active_filter = active_range_filter(ranges, sample_rate, num_samples)
        measured_lufs = loudness_stats(vocals_path, target_lufs, active_filter)[0] if active_filter else -math.inf
        # A full-file true peak sets the ceiling for the single gain applied to every sample.
        _, peak = loudness_stats(vocals_path, target_lufs)
    else:
        measured_lufs, peak = loudness_stats(vocals_path, target_lufs)

    gain = min(18, max(-12, target_lufs - measured_lufs)) if measured_lufs > -60 else 0
    if math.isfinite(peak):
        # loudnorm reports peaks to two decimal places.
        gain = min(gain, PEAK_LIMIT_DB - 0.01 - peak)

    output_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=output_path.parent, suffix=".wav", delete=False) as pending:
        pending_path = Path(pending.name)
    try:
        ffmpeg(
            "-loglevel", "error", "-i", str(vocals_path), "-af", f"volume={gain:.6f}dB",
            "-ac", "1", "-ar", str(sample_rate), "-c:a", "pcm_s16le", str(pending_path),
        )
        pending_path.replace(output_path)
    finally:
        pending_path.unlink(missing_ok=True)
    return measured_lufs if math.isfinite(measured_lufs) else None, gain


def clean_item(item, model, model_rate, device, torch):
    started = time.perf_counter()
    video_path = wsl_path(item["videoPath"])
    output_path = wsl_path(item["outputPath"]).resolve()
    target_lufs = float(item.get("targetLufs", -16))
    sample_rate = int(item.get("sampleRate", DEFAULT_SAMPLE_RATE))
    if not -70 <= target_lufs <= -5 or sample_rate <= 0:
        raise ValueError("targetLufs must be between -70 and -5 and sampleRate must be positive")

    with tempfile.TemporaryDirectory(prefix="clean-vocals-") as work:
        input_wav = Path(work) / "source.wav"
        vocals_wav = Path(work) / "vocals.wav"
        extract_audio(video_path, input_wav, model_rate)
        with wave.open(str(input_wav), "rb") as source:
            frames = source.getnframes()
            pcm = bytearray(source.readframes(frames))
        if not pcm:
            raise ValueError("source has no audio samples")
        waveform = torch.frombuffer(pcm, dtype=torch.int16).reshape(-1, 2).T.float() / 32768
        mono = separate_vocals(waveform, model, model_rate, device, torch)
        num_samples = max(1, round(frames * sample_rate / model_rate))
        ffmpeg(
            "-loglevel", "error", "-f", "f32le", "-ar", str(model_rate), "-ac", "1", "-i", "-",
            "-af", f"aresample={sample_rate},apad=whole_len={num_samples},atrim=end_sample={num_samples}",
            "-c:a", "pcm_f32le", str(vocals_wav),
            input=mono.contiguous().numpy().tobytes(),
        )
        measured_lufs, gain = normalize_vocals(
            vocals_wav, output_path, item.get("activeRanges", []), target_lufs, sample_rate, num_samples,
        )

    return {
        "captureId": item["captureId"],
        "outputPath": item["outputPath"],
        "durationSec": num_samples / sample_rate,
        "measuredLufs": measured_lufs,
        "appliedGainDb": gain,
        "elapsedSec": time.perf_counter() - started,
    }


def check_output_paths(items, manifest_path, summary_path):
    input_paths = {manifest_path.resolve(), *(wsl_path(item["videoPath"]).resolve() for item in items)}
    output_paths = set()
    for path in [summary_path, *(wsl_path(item["outputPath"]) for item in items)]:
        resolved = path.resolve()
        if resolved in input_paths or any(part.lower() == "raw_videos" for part in (*path.parts, *resolved.parts)):
            raise ValueError(f"Output would overwrite source media or write into raw_videos: {path}")
        if resolved in output_paths:
            raise ValueError(f"Duplicate output path: {path}")
        output_paths.add(resolved)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", required=True, type=wsl_path)
    parser.add_argument("--output", required=True, type=wsl_path)
    args = parser.parse_args()
    items = json.loads(args.manifest.read_text(encoding="utf-8-sig"))["items"]
    check_output_paths(items, args.manifest, args.output)

    import torch
    from torchaudio.pipelines import HDEMUCS_HIGH_MUSDB_PLUS

    device = "cuda" if torch.cuda.is_available() else "cpu"
    bundle = HDEMUCS_HIGH_MUSDB_PLUS
    model = bundle.get_model().to(device).eval()
    cleaned = []
    for item in items:
        try:
            cleaned.append(clean_item(item, model, bundle.sample_rate, device, torch))
        except Exception as exc:
            raise RuntimeError(f"Could not clean vocals for {item['captureId']}: {exc}") from exc
    payload = {"device": device, "model": MODEL_NAME, "items": cleaned}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    pending = tempfile.NamedTemporaryFile(dir=args.output.parent, mode="w", encoding="utf-8", delete=False)
    pending_path = Path(pending.name)
    try:
        with pending:
            json.dump(payload, pending, ensure_ascii=False, allow_nan=False, indent=2)
            pending.write("\n")
        pending_path.replace(args.output)
    finally:
        pending_path.unlink(missing_ok=True)


if __name__ == "__main__":
    main()
