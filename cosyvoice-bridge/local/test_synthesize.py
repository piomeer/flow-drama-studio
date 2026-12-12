import contextlib
import io
import json
import tempfile
import unittest
import wave
from pathlib import Path, PurePosixPath
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np

import synthesize


class MockTensor:
    def __init__(self, samples):
        self.samples = samples

    def detach(self):
        return self

    def float(self):
        return self

    def cpu(self):
        return self

    def numpy(self):
        return self.samples


class BatchTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.reference = self.root / "voices" / "ref.wav"
        self.reference.parent.mkdir()
        self.reference.touch()
        self.registry = self.root / "voices" / "voices.json"
        self.registry.write_text(json.dumps([{
            "id": "brother", "display_name": "哥哥", "role_description": "少年",
            "reference_wav": "ref.wav", "reference_text": "参考句。", "source_info": "fixture",
            "default_mode": "instruct2", "default_seed": 21, "default_instruct": "吐字干脆。",
        }]), encoding="utf-8")
        model_dir = self.root / "model"
        model_dir.mkdir()
        (model_dir / "cosyvoice2.yaml").touch()
        constants = patch.multiple(
            synthesize, ROOT=self.root, MODEL=model_dir, VOICE_REGISTRY=self.registry,
            DEFAULT_REFERENCE=self.reference,
        )
        constants.start()
        self.addCleanup(constants.stop)
        self.manifest = self.root / "outputs" / "batch manifest.json"
        self.manifest.parent.mkdir()
        self.model = Mock(sample_rate=24000)
        self.audio = np.r_[np.full(2400, 0.002), np.full(2400, 0.5), np.full(2400, 0.002)]
        for mode in (self.model.inference_zero_shot, self.model.inference_instruct2):
            mode.side_effect = lambda *a, **kw: iter([
                {"tts_speech": MockTensor(self.audio[None, :3600])},
                {"tts_speech": MockTensor(self.audio[None, 3600:])},
            ])
        self.seed = Mock()
        torch = SimpleNamespace(cuda=Mock())
        torch.cuda.max_memory_allocated.return_value = 0
        self.loader = Mock(return_value=(self.model, self.seed, torch))

    def run_batch(self, items):
        self.manifest.write_text(json.dumps({"items": items}), encoding="utf-8-sig")
        with (patch.object(synthesize, "load_model", self.loader, create=True),
              patch("sys.argv", ["synthesize.py", "--batch", str(self.manifest)]),
              contextlib.redirect_stdout(io.StringIO())):
            return synthesize.main()

    def read_wav(self, name):
        with wave.open(str(self.root / "outputs" / name), "rb") as wav:
            self.assertEqual((wav.getframerate(), wav.getnchannels(), wav.getsampwidth()), (24000, 1, 2))
            return np.frombuffer(wav.readframes(wav.getnframes()), dtype="<i2")

    def test_model_loaded_once_and_segments_trimmed_to_sample_aligned_timing(self):
        exit_code = self.run_batch([
            {"id": "s6", "voice": "brother", "segments": ["第一句。", "It's my schoolbag！"],
             "output": "outputs/s6.wav", "timing_output": "outputs/s6.timing.json"},
            {"id": "single", "mode": "zero_shot", "seed": 123, "text": "One line.",
             "reference": r"voices\ref.wav", "reference_text": "自定义参考句。",
             "output": str(self.root / "outputs" / "single.wav"), "timing_output": "outputs/single.json"},
        ])
        self.assertEqual(exit_code, 0)
        self.loader.assert_called_once_with()
        self.assertEqual([call.args for call in self.seed.call_args_list], [(21,), (123,)])
        self.assertEqual([call.args[:2] for call in self.model.inference_instruct2.call_args_list], [
            ("第一句。", "吐字干脆。<|endofprompt|>"),
            ("It's my schoolbag！", "吐字干脆。<|endofprompt|>"),
        ])
        self.model.inference_zero_shot.assert_called_once_with(
            "One line.", "自定义参考句。", str(self.reference), stream=False,
        )
        joined = self.read_wav("s6.wav")
        self.assertEqual(len(joined), 8160)  # 2 * (2400 + 2 * 360) + 1920
        self.assertTrue(np.all(joined[3120:5040] == 0))
        for start in (0, 5040):
            self.assertTrue(np.all(joined[start:start + 360] == 66))
            self.assertTrue(np.all(joined[start + 360:start + 2760] == 16384))
            self.assertTrue(np.all(joined[start + 2760:start + 3120] == 66))
        self.assertEqual(json.loads((self.root / "outputs/s6.timing.json").read_text(encoding="utf-8")), [
            {"text": "第一句。", "startSec": 0.00, "endSec": 0.13},
            {"text": "It's my schoolbag！", "startSec": 0.21, "endSec": 0.34},
        ])
        self.assertEqual(len(self.read_wav("single.wav")), 7200)
        self.assertEqual(json.loads((self.root / "outputs/single.json").read_text(encoding="utf-8")), [
            {"text": "One line.", "startSec": 0.00, "endSec": 0.30},
        ])

    def test_zero_gap_and_eq_preserve_length_without_clipping(self):
        signal = np.tile([0.02, 0.96, -0.96, -0.02], 600)
        self.audio = np.pad(signal, 2400)
        self.assertEqual(self.run_batch([{
            "id": "eq", "segments": ["一", "二"], "gap_ms": 0, "close_mic_eq": True,
            "output": "outputs/eq.wav",
        }]), 0)
        result = self.read_wav("eq.wav")
        self.assertEqual(len(result), 6240)
        self.assertLess(np.max(np.abs(result.astype(np.int32))), 32767)
        self.assertNotEqual(result[360], 655)

    def test_invalid_manifest_fails_before_model_loading(self):
        base = {"id": "bad", "segments": ["一"], "output": "outputs/bad.wav"}
        for overrides in (
            {"segments": [" "]}, {"text": "both"}, {"gap_ms": True}, {"gap_ms": float("nan")},
            {"close_mic_eq": "false"}, {"timing_output": "outputs/bad.wav"}, {"seed": -1}, {"seed": None},
            {"timing_output": "outputs/bad.wav/nested.json"},
        ):
            with self.subTest(overrides=overrides), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as result:
                    self.run_batch([base | overrides])
                self.assertEqual(result.exception.code, 2)
        self.loader.assert_not_called()

    def test_failed_item_does_not_prevent_next_item(self):
        successful_inference = self.model.inference_zero_shot.side_effect

        def infer(text, *args, **kwargs):
            if text == "silent":
                return iter([{"tts_speech": MockTensor(np.zeros((1, 2400)))}])
            if text == "unsupported reference":
                raise AssertionError("prompt wav is longer than 30s")
            return successful_inference(text, *args, **kwargs)

        self.model.inference_zero_shot.side_effect = infer
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            self.assertEqual(self.run_batch([
                {"id": "bad", "segments": ["first", "silent"],
                 "output": "outputs/bad.wav", "timing_output": "outputs/bad.json"},
                {"id": "unsupported", "text": "unsupported reference", "output": "outputs/unsupported.wav"},
                {"id": "good", "text": "next", "output": "outputs/good.wav"},
            ]), 1)
        self.assertIn("bad", stderr.getvalue())
        self.assertIn("[unsupported]", stderr.getvalue())
        self.assertFalse((self.root / "outputs/bad.wav").exists())
        self.assertFalse((self.root / "outputs/bad.json").exists())
        self.assertEqual(len(self.read_wav("good.wav")), 7200)

    def test_output_replace_failure_preserves_existing_wav_and_timing(self):
        output = self.root / "outputs" / "retry.wav"
        timing = self.root / "outputs" / "retry.json"
        output.write_bytes(b"previous wav")
        timing.write_bytes(b"previous timing")
        replace = Path.replace

        for locked in (timing, output):
            def reject_locked(path, target):
                if target == locked:
                    raise PermissionError("destination locked")
                return replace(path, target)

            with (self.subTest(locked=locked.name), patch.object(Path, "replace", reject_locked),
                  contextlib.redirect_stderr(io.StringIO())):
                self.assertEqual(self.run_batch([{
                    "id": "retry", "text": "一句", "output": "outputs/retry.wav", "timing_output": "outputs/retry.json",
                }]), 1)
                self.assertEqual(output.read_bytes(), b"previous wav")
                self.assertEqual(timing.read_bytes(), b"previous timing")
                self.assertEqual(set(self.manifest.parent.iterdir()), {self.manifest, output, timing})

    def test_path_collision_comparison_for_wsl_mounted_drives(self):
        self.assertEqual(synthesize.path_key(PurePosixPath("/mnt/e/Outputs/A.wav")),
                         synthesize.path_key(PurePosixPath("/mnt/e/outputs/a.wav")))
        self.assertNotEqual(synthesize.path_key(PurePosixPath("/home/user/A.wav")),
                            synthesize.path_key(PurePosixPath("/home/user/a.wav")))

    def test_single_voice_defaults_are_preserved(self):
        args = synthesize.parse_args(["--voice", "brother", "--text", " 一句 ",
                                      "--output", str(self.root / "outputs/legacy.wav")])
        self.assertEqual((args.text, args.mode, args.seed), ("一句", "instruct2", 21))
        self.assertEqual((args.reference, args.reference_text), (self.reference, "参考句。"))

    def test_manifest_path_translation_for_wsl(self):
        cases = {
            r"E:\workspace\CosyVoice\outputs\a b.wav": "/mnt/e/workspace/CosyVoice/outputs/a b.wav",
            "e:/data/voices/a.wav": "/mnt/e/data/voices/a.wav",
            r"\\wsl.localhost\Ubuntu-22.04\home\user\ref.wav": "/home/user/ref.wav",
            r"\\wsl$\Ubuntu-22.04\home\user\ref.wav": "/home/user/ref.wav",
            "/mnt/e/voices/ref.wav": "/mnt/e/voices/ref.wav",
            r"voices\ref.wav": "voices/ref.wav",
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                self.assertEqual(synthesize.to_wsl_path(source), expected)


if __name__ == "__main__":
    unittest.main()
