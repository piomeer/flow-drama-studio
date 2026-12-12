import math
import os
import random
import struct
import subprocess
import sys
import wave

SAMPLE_RATE = 44100


def write_wav(path: str, samples: list[float]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with wave.open(path, "w") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        frames = bytearray()
        for s in samples:
            clamped = max(-1.0, min(1.0, s))
            frames.extend(struct.pack("<h", int(clamped * 32767)))
        wf.writeframes(bytes(frames))


def make_ding(path: str) -> None:
    """Bright crisp cartoon bell ding (0.45s)."""
    dur = 0.45
    n = int(SAMPLE_RATE * dur)
    out = []
    for i in range(n):
        t = i / SAMPLE_RATE
        env = math.exp(-t * 9.5) * min(1.0, t / 0.006)
        val = (
            0.55 * math.sin(2 * math.pi * 1318.5 * t)
            + 0.30 * math.sin(2 * math.pi * 2637.0 * t)
            + 0.15 * math.sin(2 * math.pi * 3955.5 * t)
        )
        out.append(val * env * 0.7)
    write_wav(path, out)


def make_question_pop(path: str) -> None:
    """Cute comic rising 'boing/huh?' pop (0.32s)."""
    dur = 0.32
    n = int(SAMPLE_RATE * dur)
    out = []
    phase = 0.0
    for i in range(n):
        t = i / SAMPLE_RATE
        p = t / dur
        freq = 360.0 + 480.0 * (p ** 1.3)
        phase += 2 * math.pi * freq / SAMPLE_RATE
        env = math.sin(math.pi * p) * math.exp(-t * 3.5)
        val = 0.75 * math.sin(phase) + 0.25 * math.sin(2 * phase)
        out.append(val * env * 0.65)
    write_wav(path, out)


def make_whoosh(path: str) -> None:
    """Snappy anime dash whoosh (0.42s)."""
    dur = 0.42
    n = int(SAMPLE_RATE * dur)
    rng = random.Random(42)
    raw = [rng.uniform(-1.0, 1.0) for _ in range(n)]
    out = []
    lp = 0.0
    hp = 0.0
    for i in range(n):
        t = i / SAMPLE_RATE
        p = t / dur
        # Bandpass sweep
        alpha = 0.06 + 0.22 * math.sin(math.pi * p)
        lp += alpha * (raw[i] - lp)
        hp += 0.02 * (lp - hp)
        band = lp - hp
        env = (math.sin(math.pi * p) ** 1.4)
        tone = 0.15 * math.sin(2 * math.pi * (240 + 520 * (1 - p)) * t)
        out.append((band * 1.9 + tone) * env * 0.65)
    write_wav(path, out)


def make_sparkle(path: str) -> None:
    """Magical chime arpeggio for Xiaoyu's lightbulb moment (0.55s)."""
    dur = 0.55
    n = int(SAMPLE_RATE * dur)
    notes = [(0.0, 1046.5), (0.06, 1318.5), (0.12, 1568.0), (0.18, 2093.0)]
    out = [0.0] * n
    for start, freq in notes:
        s_idx = int(start * SAMPLE_RATE)
        for i in range(s_idx, n):
            t = (i - s_idx) / SAMPLE_RATE
            env = math.exp(-t * 9.0) * min(1.0, t / 0.005)
            out[i] += (0.5 * math.sin(2 * math.pi * freq * t) + 0.25 * math.sin(2 * math.pi * freq * 2 * t)) * env * 0.42
    write_wav(path, out)


def make_peek(path: str) -> None:
    """Playful tiptoe plink when Leo sneaks a peek (0.28s)."""
    dur = 0.28
    n = int(SAMPLE_RATE * dur)
    notes = [(0.0, 587.3), (0.10, 784.0)]
    out = [0.0] * n
    for start, freq in notes:
        s_idx = int(start * SAMPLE_RATE)
        for i in range(s_idx, n):
            t = (i - s_idx) / SAMPLE_RATE
            env = math.exp(-t * 16.0) * min(1.0, t / 0.004)
            out[i] += (0.7 * math.sin(2 * math.pi * freq * t) + 0.2 * math.sin(2 * math.pi * freq * 3 * t)) * env * 0.55
    write_wav(path, out)


def make_dong(path: str) -> None:
    """Comic woodblock/cliffhanger 'dong!' accent (0.5s)."""
    dur = 0.50
    n = int(SAMPLE_RATE * dur)
    out = []
    for i in range(n):
        t = i / SAMPLE_RATE
        env = math.exp(-t * 7.0) * min(1.0, t / 0.004)
        freq = 320.0 - 45.0 * min(1.0, t / 0.12)
        val = (
            0.65 * math.sin(2 * math.pi * freq * t)
            + 0.25 * math.sin(2 * math.pi * freq * 2.02 * t)
            + 0.15 * math.sin(2 * math.pi * freq * 3.1 * t)
        )
        out.append(val * env * 0.72)
    write_wav(path, out)


def make_playful_bgm(path: str, duration_sec: float = 28.0) -> None:
    """Light, cheerful pizzicato/marimba children's comedy BGM loop."""
    n = int(SAMPLE_RATE * duration_sec)
    out = [0.0] * n
    bpm = 116.0
    beat = 60.0 / bpm  # ~0.517s

    # Cute C-major / Am / F / G7 cheerful marimba melody & bouncy bass
    melody = [
        523.25, 659.25, 783.99, 659.25,  # C
        880.00, 783.99, 659.25, 587.33,  # Am/G
        698.46, 659.25, 587.33, 523.25,  # F
        587.33, 659.25, 783.99, 0.0,     # G
    ]
    bass = [
        130.81, 196.00, 130.81, 196.00,
        220.00, 164.81, 220.00, 164.81,
        174.61, 130.81, 174.61, 130.81,
        196.00, 146.83, 196.00, 146.83,
    ]

    step_dur = beat * 0.5
    total_steps = int(duration_sec / step_dur)
    for step in range(total_steps):
        t0 = step * step_dur
        s_idx = int(t0 * SAMPLE_RATE)
        m_freq = melody[step % len(melody)]
        b_freq = bass[step % len(bass)] if step % 2 == 0 else 0.0

        note_len = min(int(0.35 * SAMPLE_RATE), n - s_idx)
        for j in range(note_len):
            t = j / SAMPLE_RATE
            val = 0.0
            if m_freq > 0:
                env_m = math.exp(-t * 11.0) * min(1.0, t / 0.005)
                val += (0.55 * math.sin(2 * math.pi * m_freq * t) + 0.18 * math.sin(2 * math.pi * m_freq * 2 * t)) * env_m * 0.24
            if b_freq > 0:
                env_b = math.exp(-t * 8.0) * min(1.0, t / 0.008)
                val += math.sin(2 * math.pi * b_freq * t) * env_b * 0.20
            out[s_idx + j] += val

    # Gentle fade in/out
    fade_n = int(0.4 * SAMPLE_RATE)
    for i in range(fade_n):
        g = i / fade_n
        out[i] *= g
        out[n - 1 - i] *= g

    write_wav(path, out)


def main() -> None:
    root = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "public")
    sfx_dir = os.path.join(root, "sfx")
    os.makedirs(sfx_dir, exist_ok=True)

    make_ding(os.path.join(sfx_dir, "ding.wav"))
    make_question_pop(os.path.join(sfx_dir, "question.wav"))
    make_whoosh(os.path.join(sfx_dir, "whoosh.wav"))
    make_sparkle(os.path.join(sfx_dir, "sparkle.wav"))
    make_peek(os.path.join(sfx_dir, "peek.wav"))
    make_dong(os.path.join(sfx_dir, "dong.wav"))
    make_playful_bgm(os.path.join(sfx_dir, "bgm_playful.wav"), 28.0)
    print("SFX and BGM generated successfully.")


if __name__ == "__main__":
    main()
