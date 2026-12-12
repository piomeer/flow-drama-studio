import argparse
import json
import os
import re
import shutil
import sys
import wave
from contextlib import ExitStack, contextmanager
from pathlib import Path, PurePath, PureWindowsPath
from tempfile import NamedTemporaryFile


ROOT = Path(__file__).resolve().parents[1]
MODEL = ROOT / "pretrained_models" / "CosyVoice2-0.5B"
DEFAULT_REFERENCE = ROOT / "asset" / "zero_shot_prompt.wav"
DEFAULT_REFERENCE_TEXT = "希望你以后能够做的比我还好呦。"
DEFAULT_SEED = 42
VOICE_REGISTRY = ROOT / "voices" / "voices.json"
VOICE_MODES = ("zero_shot", "instruct2")
END_OF_PROMPT = "<|endofprompt|>"
BATCH_SAMPLE_RATE = 24000


def load_voices(parser: argparse.ArgumentParser) -> dict:
    try:
        entries = json.loads(VOICE_REGISTRY.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as error:
        parser.error(f"无法读取角色注册表 {VOICE_REGISTRY}（{error}）")
    if not isinstance(entries, list):
        parser.error(f"角色注册表应为 JSON 数组 {VOICE_REGISTRY}")

    voices = {}
    for index, entry in enumerate(entries, start=1):
        fields = ("id", "display_name", "role_description", "reference_wav", "reference_text", "source_info")
        if not isinstance(entry, dict) or any(
            not isinstance(entry.get(field), str) or not entry[field].strip() for field in fields
        ):
            parser.error(f"角色注册表第 {index} 项缺少必填文本字段")
        voice_id = entry["id"]
        if voice_id in voices:
            parser.error(f"角色 ID 重复 {voice_id}")
        if entry.get("default_mode") not in VOICE_MODES:
            parser.error(f"角色 {voice_id} 的 default_mode 无效")
        if type(entry.get("default_seed")) is not int or not isinstance(entry.get("default_instruct"), str):
            parser.error(f"角色 {voice_id} 的 default_seed 应为整数，default_instruct 应为字符串")
        reference = Path(entry["reference_wav"])
        if reference.anchor or ".." in reference.parts or "\\" in entry["reference_wav"]:
            parser.error(f"角色 {voice_id} 的 reference_wav 应为 voices/ 下的相对路径，使用 / 分隔")
        voices[voice_id] = entry
    return voices


def to_wsl_path(value: str) -> str:
    path = value.replace("\\", "/")
    drive_path = re.fullmatch(r"([a-zA-Z]):/(.*)", path)
    if drive_path:
        drive, tail = drive_path.groups()
        return f"/mnt/{drive.lower()}/{tail}"
    wsl_path = re.fullmatch(r"//(?:wsl\$|wsl\.localhost)/Ubuntu-22\.04(?:/(.*))?", path, re.I)
    if wsl_path:
        return "/" + (wsl_path[1] or "")
    return path


def resolve_path(value: str, base: Path) -> Path:
    path = Path(value if os.name == "nt" else to_wsl_path(value))
    return (base / path).resolve()


def path_key(path: PurePath) -> str:
    value = path.as_posix()
    if isinstance(path, PureWindowsPath) or re.match(r"^/mnt/[a-zA-Z](?:/|$)", value):
        return value.casefold()
    return value


def resolve_voice(args, voices: dict, base: Path | None = None) -> None:
    voice = voices.get(args.voice)
    if args.voice is not None and voice is None:
        raise ValueError(f"未知角色 {args.voice}，可用 --list-voices 查看角色 ID")
    default_reference = VOICE_REGISTRY.parent / voice["reference_wav"] if voice else DEFAULT_REFERENCE
    reference = args.reference or default_reference
    if base is None:
        args.reference, args.output = reference.resolve(), args.output.resolve()
    else:
        args.reference = resolve_path(str(reference), base)
        args.output = resolve_path(str(args.output), base)
    if not args.reference.is_file():
        raise ValueError(f"参考音频不存在 {args.reference}")
    if args.output.suffix.lower() != ".wav" or args.output == args.reference:
        raise ValueError("输出应为独立的 WAV 文件路径")

    if args.instruct is None:
        args.instruct = voice["default_instruct"] if voice else ""
    args.instruct = args.instruct.strip()
    if args.seed is None:
        args.seed = voice["default_seed"] if voice else DEFAULT_SEED
    if args.mode in (None, "auto"):
        args.mode = voice["default_mode"] if voice else ("instruct2" if args.instruct else "zero_shot")

    args.reference_text = (args.reference_text or "").strip()
    if not args.reference_text:
        if path_key(args.reference) == path_key(default_reference.resolve()):
            args.reference_text = voice["reference_text"].strip() if voice else DEFAULT_REFERENCE_TEXT
        elif args.mode == "zero_shot":
            raise ValueError("zero_shot 使用自定义参考音频时需要 --reference-text 或 reference_text")
    if args.mode == "instruct2" and not args.instruct:
        raise ValueError("instruct2 模式需要 --instruct、instruct 或角色的 default_instruct")


def parse_batch_item(entry: dict, voices: dict) -> argparse.Namespace:
    for field in ("id", "output"):
        if not isinstance(entry.get(field), str) or not entry[field].strip():
            raise ValueError(f"{field} 应为非空字符串")
    for field in ("voice", "reference", "reference_text", "instruct", "timing_output"):
        if field in entry and not isinstance(entry[field], str):
            raise ValueError(f"{field} 应为字符串")
    for field in ("voice", "reference", "timing_output"):
        if field in entry and not entry[field].strip():
            raise ValueError(f"{field} 应为非空字符串")

    has_segments = "segments" in entry
    if has_segments == ("text" in entry):
        raise ValueError("应提供 text 或 segments 中的一项")
    texts = entry["segments"] if has_segments else [entry["text"]]
    if not isinstance(texts, list) or not texts or any(
        not isinstance(line, str) or not line.strip() for line in texts
    ):
        raise ValueError("text 应为非空字符串，segments 应为非空字符串数组")

    mode = entry.get("mode", "auto")
    if mode not in ("auto", *VOICE_MODES):
        raise ValueError("mode 应为 auto、zero_shot 或 instruct2")
    gap_ms = entry.get("gap_ms", 80)
    # RIFF's data size field is 32 bits and mono PCM16 uses two bytes per sample.
    max_gap_ms = (2**31 - 1) * 1000 / BATCH_SAMPLE_RATE
    if type(gap_ms) not in (int, float) or not 0 <= gap_ms < max_gap_ms:
        raise ValueError("gap_ms 应为 WAV 容量范围内的非负毫秒数")
    close_mic_eq = entry.get("close_mic_eq", False)
    if type(close_mic_eq) is not bool:
        raise ValueError("close_mic_eq 应为布尔值")
    if "seed" in entry and type(entry["seed"]) is not int:
        raise ValueError("seed 应为整数")

    item = argparse.Namespace(
        id=entry["id"].strip(), voice=entry.get("voice"), reference=entry.get("reference"),
        reference_text=entry.get("reference_text"), mode=mode, instruct=entry.get("instruct"),
        seed=entry.get("seed"), texts=[line.strip() for line in texts], trim=has_segments,
        gap_ms=gap_ms, output=entry["output"], timing_output=entry.get("timing_output"),
        close_mic_eq=close_mic_eq,
    )
    resolve_voice(item, voices, ROOT)
    if type(item.seed) is not int or not 0 <= item.seed < 2**32:
        raise ValueError("seed 应为 0 到 4294967295 之间的整数")
    if item.timing_output is not None:
        item.timing_output = resolve_path(item.timing_output, ROOT)
        if item.timing_output.suffix.lower() != ".json":
            raise ValueError("timing_output 应为 JSON 文件路径")
    return item


def load_batch(manifest: Path, parser: argparse.ArgumentParser) -> list[argparse.Namespace]:
    try:
        payload = json.loads(manifest.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as error:
        parser.error(f"无法读取批量清单 {manifest}（{error}）")
    entries = payload.get("items") if isinstance(payload, dict) else payload
    if not isinstance(entries, list) or not entries or any(not isinstance(entry, dict) for entry in entries):
        parser.error("批量清单应包含非空的 items 对象数组")
    voices = load_voices(parser) if any(isinstance(entry.get("voice"), str) for entry in entries) else {}
    items = []
    ids = set()
    for index, entry in enumerate(entries, start=1):
        try:
            item = parse_batch_item(entry, voices)
            if item.id in ids:
                raise ValueError(f"id 重复 {item.id}")
        except (OSError, RuntimeError, ValueError) as error:
            parser.error(f"批量清单第 {index} 项 {entry.get('id', '')}（{error}）")
        ids.add(item.id)
        items.append(item)

    protected = {manifest, VOICE_REGISTRY.resolve(), *(item.reference for item in items)}
    used_paths = {path_key(path) for path in protected}
    used_parents = {path_key(parent) for path in protected for parent in path.parents}
    for item in items:
        for path in (item.output, item.timing_output):
            if path is None:
                continue
            key = path_key(path)
            parents = {path_key(parent) for parent in path.parents}
            if key in used_paths or key in used_parents or parents & used_paths or path.is_dir():
                parser.error(f"批量清单 {item.id} 的输出路径冲突 {path}")
            used_paths.add(key)
            used_parents.update(parents)
    return items


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="在本机用 CosyVoice 2-0.5B 合成 WAV。")
    parser.add_argument("--batch", help="批量合成清单 JSON，清单内相对路径以仓库根目录为基准")
    parser.add_argument("--text", help="待合成文本")
    parser.add_argument("--output", type=Path, help="WSL 下的 WAV 输出路径")
    parser.add_argument("--reference", type=Path, help="参考音频")
    parser.add_argument("--reference-text", help="参考音频逐字稿，zero_shot 模式使用")
    parser.add_argument("--instruct", help="语气等自然语言指令")
    parser.add_argument("--seed", type=int, help="随机种子，未选角色时默认 42")
    parser.add_argument("--voice", help="voices/voices.json 中的角色 ID")
    parser.add_argument("--mode", choices=("auto", *VOICE_MODES), help="推理模式，默认 auto")
    parser.add_argument("--list-voices", action="store_true", help="列出已注册角色并退出")
    args = parser.parse_args(argv)

    if args.batch is not None:
        if args.list_voices or any(value is not None for key, value in vars(args).items()
                                   if key not in ("batch", "list_voices")):
            parser.error("--batch 应独立使用，合成参数在清单中指定")
        try:
            manifest = resolve_path(args.batch, Path.cwd())
        except (OSError, RuntimeError, ValueError) as error:
            parser.error(f"批量清单路径无效（{error}）")
        args.items = load_batch(manifest, parser)
    elif args.list_voices:
        for voice in load_voices(parser).values():
            print(f"{voice['id']}\t{voice['display_name']}\t{voice['default_mode']}\t{voice['role_description']}")
        parser.exit()
    else:
        required = [flag for flag, value in [("--text", args.text), ("--output", args.output)] if value is None]
        if required:
            parser.error(f"缺少必填参数 {', '.join(required)}")
        args.text = args.text.strip()
        if not args.text:
            parser.error("--text 不能为空")
        voices = load_voices(parser) if args.voice is not None else {}
        try:
            resolve_voice(args, voices)
        except (OSError, ValueError) as error:
            parser.error(str(error))

    if not (MODEL / "cosyvoice2.yaml").is_file():
        parser.error(f"模型文件不存在 {MODEL}")
    return args


def load_model():
    sys.path[:0] = [str(ROOT), str(ROOT / "third_party" / "Matcha-TTS")]
    import torch
    from cosyvoice.cli.cosyvoice import AutoModel
    from cosyvoice.utils.common import set_all_random_seed

    if not torch.cuda.is_available():
        raise RuntimeError("CosyVoice 2 GPU inference requires CUDA in WSL.")

    model = AutoModel(
        model_dir=str(MODEL), load_jit=False, load_trt=False, load_vllm=False, fp16=True
    )
    providers = model.frontend.speech_tokenizer_session.get_providers()
    if model.model.device.type != "cuda" or not model.model.fp16 or "CUDAExecutionProvider" not in providers:
        raise RuntimeError(f"CUDA FP16 inference is unavailable. ONNX providers {providers}")
    print(f"GPU {torch.cuda.get_device_name(0)}, FP16={model.model.fp16}, ONNX={providers}", flush=True)
    return model, set_all_random_seed, torch


def infer_chunks(model, args, text):
    if args.mode == "instruct2":
        instruction = args.instruct.removesuffix(END_OF_PROMPT) + END_OF_PROMPT
        chunks = model.inference_instruct2(text, instruction, str(args.reference), stream=False)
    else:
        chunks = model.inference_zero_shot(text, args.reference_text, str(args.reference), stream=False)
    waveforms = [chunk["tts_speech"].detach().float().cpu() for chunk in chunks]
    if not waveforms:
        raise RuntimeError("No audio was generated.")
    return waveforms


@contextmanager
def staged_output(output: Path):
    output.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=output.parent, suffix=output.suffix, delete=False) as handle:
        temporary = Path(handle.name)
    try:
        yield temporary
    finally:
        temporary.unlink(missing_ok=True)


def trim_segment(audio, sample_rate: int):
    import numpy as np

    window = round(sample_rate * 0.005)
    pad = round(sample_rate * 0.015)
    frame_count = (len(audio) + window - 1) // window
    frames = np.pad(audio, (0, frame_count * window - len(audio))).reshape(-1, window)
    active = np.flatnonzero(np.mean(frames**2, axis=1) >= 10**(-38 / 10))
    if active.size == 0:
        return audio
    start = max(0, active[0] * window - pad)
    end = min(len(audio), (active[-1] + 1) * window + pad)
    return audio[start:end]


def apply_close_mic_eq(audio, sample_rate: int):
    import numpy as np

    # Gentle linear-phase presence lift. Leave room at the PCM peak without clipping.
    delay = round(sample_rate / 8000)
    extended = np.pad(audio, delay, mode="edge")
    presence = audio - 0.5 * (extended[:-2 * delay] + extended[2 * delay:])
    filtered = audio + 0.08 * presence
    return filtered * min(1.0, 0.99 / np.max(np.abs(filtered)))


def synthesize_batch_item(model, item) -> float:
    import numpy as np

    rate = model.sample_rate
    gap = round(item.gap_ms * rate / 1000)
    parts, timing = [], []
    cursor = 0
    for line in item.texts:
        try:
            chunks = infer_chunks(model, item, line)
            audio = np.concatenate([chunk.numpy() for chunk in chunks], axis=-1)
            if (audio.ndim != 2 or audio.shape[0] != 1 or not audio.size
                    or not np.isfinite(audio).all() or np.max(np.abs(audio)) <= 0.001):
                raise RuntimeError("Generated audio is silent, invalid, or not mono.")
            audio = audio[0]
            if item.trim:
                audio = trim_segment(audio, rate)
            if item.close_mic_eq:
                audio = apply_close_mic_eq(audio, rate)
        except (AssertionError, RuntimeError, ValueError, OSError) as error:
            raise RuntimeError(f"第 {len(parts) + 1} 段 {line!r}（{error}）") from error
        start = cursor + (gap if parts else 0)
        cursor = start + len(audio)
        timing.append({"text": line, "startSec": round(start / rate, 2), "endSec": round(cursor / rate, 2)})
        pcm = np.rint(audio * 32768).clip(-32768, 32767).astype("<i2")
        parts.append(pcm)

    if cursor * 2 > 2**32 - 37:
        raise ValueError("输出超出 PCM WAV 文件容量")
    with ExitStack() as stack:
        temporary = stack.enter_context(staged_output(item.output))
        with wave.open(str(temporary), "wb") as output:
            output.setparams((1, 2, rate, cursor, "NONE", "not compressed"))
            # Stream long gaps in bounded blocks instead of allocating them in memory.
            silence = bytes(min(gap, rate) * 2) if len(parts) > 1 else b""
            for index, pcm in enumerate(parts):
                if index and silence:
                    blocks, remainder = divmod(gap * 2, len(silence))
                    for _ in range(blocks):
                        output.writeframesraw(silence)
                    output.writeframesraw(silence[:remainder])
                output.writeframesraw(pcm.tobytes())
        if item.timing_output is None:
            temporary.replace(item.output)
        else:
            timing_file = stack.enter_context(staged_output(item.timing_output))
            timing_file.write_text(json.dumps(timing, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            timing_backup = None
            if item.timing_output.exists():
                timing_backup = stack.enter_context(staged_output(item.timing_output))
                shutil.copy2(item.timing_output, timing_backup)
            timing_file.replace(item.timing_output)
            try:
                temporary.replace(item.output)
            except OSError:
                if timing_backup is None:
                    item.timing_output.unlink(missing_ok=True)
                else:
                    timing_backup.replace(item.timing_output)
                raise
    return cursor / rate


def main() -> int:
    args = parse_args()
    model, set_all_random_seed, torch = load_model()
    if args.batch is not None:
        if model.sample_rate != BATCH_SAMPLE_RATE:
            raise RuntimeError(f"Expected {BATCH_SAMPLE_RATE} Hz model, got {model.sample_rate} Hz")
        failures = 0
        for item in args.items:
            try:
                set_all_random_seed(item.seed)
                torch.cuda.reset_peak_memory_stats()
                duration = synthesize_batch_item(model, item)
                peak_mib = torch.cuda.max_memory_allocated() / 1024**2
                print(f"[{item.id}] {item.output} ({duration:.2f} s, {model.sample_rate} Hz, PyTorch peak {peak_mib:.0f} MiB)",
                      flush=True)
            except (OSError, RuntimeError, ValueError, wave.Error) as error:
                failures += 1
                print(f"[{item.id}] 合成失败（{error}）", file=sys.stderr, flush=True)
        return int(failures > 0)

    import torchaudio

    set_all_random_seed(args.seed)
    torch.cuda.reset_peak_memory_stats()
    audio = torch.cat(infer_chunks(model, args, args.text), dim=-1)
    if not torch.isfinite(audio).all() or audio.numel() == 0 or audio.abs().max() <= 0.001:
        raise RuntimeError("Generated audio is silent or invalid.")
    with staged_output(args.output) as temporary:
        torchaudio.save(
            str(temporary), audio, model.sample_rate, encoding="PCM_S", bits_per_sample=16, backend="soundfile"
        )
        temporary.replace(args.output)
    duration = audio.shape[-1] / model.sample_rate
    max_allocated_mib = torch.cuda.max_memory_allocated() / 1024**2
    print(f"{args.output} ({duration:.2f} s, {model.sample_rate} Hz, PyTorch peak {max_allocated_mib:.0f} MiB)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
