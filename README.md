# flow-drama-studio

An end-to-end 4-phase AI 2D animated short-drama production pipeline built for **Google Flow** (Nano Banana 3 + Omni 1.2 Flash / Veo 3.1 Lite), local GPU **Whisper** media auditing, **CosyVoice 2** bilingual dubbing, and **Remotion v4** automated rendering.

面向 **Google Flow**（Nano Banana 3 + Omni 1.2 Flash / Veo 3.1 Lite）、本地 GPU **Whisper** 音画审计、**CosyVoice 2** 中英配音与 **Remotion v4** 自动合成的四阶段 AI 二维动画短剧生产流水线。

---

## Architecture / 四阶段生产架构

1. **Phase 1 · Episode Spec & Compiler (`remotion-pipeline/`)**: Author `episode-spec.json`, validate against schema and prompt guardrails (`episode:validate`), and compile Flow keyframe queues, Flow video queues, and landscape/portrait Remotion jobs (`episode:compile`).
2. **Phase 2 · Google Flow Generation (`.agents/skills/english-drama-production/`)**: Human-gated 2K keyframe approval (`Nano Banana 3`, `1K -> 2K`) followed by `Omni 1.2 Flash` (`360p -> 720p`) or `Veo 3.1 - Lite` (`1080p`) video generation.
3. **Phase 3 · Local GPU Hybrid Audit (`episode:analyze`)**: Whisper `small.en` word-level timestamps + `2x4` FFmpeg contact sheets for trim alignment and director review.
4. **Phase 4 · Dubbing & Remotion v4 Rendering (`tts:sync`, `tts:audit`, `pipeline`)**: Local CosyVoice 2 synthesis, automated pronunciation/pacing audit, BGM ducking, SFX triggers, bilingual subtitles, and landscape/portrait MP4 + cover export.

## Repository Layout / 目录结构

```text
flow-drama-studio/
├── AGENTS.md                                  # Workspace collaboration & production gates
├── .agents/skills/english-drama-production/   # 4-phase production runbook skill
├── remotion-pipeline/                         # TypeScript + Zod compiler, media analyzer, Remotion v4 renderer
├── cosyvoice-bridge/                          # Local Windows -> WSL CosyVoice 2 synthesis bridge & voice schema
├── docs/                                      # Architecture, scriptwriting, and anti-drift guides
├── examples/                                  # Sanitized example configs (assets, audio-assets, episode-spec)
├── LICENSE                                    # MIT License
└── README.md
```

> **Note:** Private media files (`.mp4`, `.wav`, `.jpg`, `.png`), `node_modules/`, and pretrained model weights are intentionally excluded from this repository. Use the templates in `examples/` and `cosyvoice-bridge/voices/voices.example.json` to configure your own workspace.

## Quickstart / 快速开始

```bash
cd remotion-pipeline
npm ci
npm run typecheck
npm run test:episode
npm run test:analyze
npm run test:audio
npm run test:vocals
npm run test:tts
npm run test:tts-audit
```

## Roadmap / 后续演进计划（每步独立 Git 提交）

- [x] **Baseline**: Sanitized initial baseline of the 4-phase `remotion-pipeline` + `cosyvoice-bridge` + production skill.
- [ ] **Prompt & Pre-flight Upgrades**:
  - [x] Explicit 4-part `AUDIO:` block (including `Not heard:` exclusions) to reduce background music bleed.
  - [x] Second-by-second / interval beat choreography and self-contained `FINAL FRAME:` anchors.
  - [x] Mechanical pre-flight linter rules in `episode:validate` (backward-reference detection, token-bleed checks, em-dash & missing `AUDIO:` warnings).
  - [x] State ledger verification (`stateLedger`) & optional `2x1` / `3x1` / `2x2` storyboard contact-sheet compiler + multi-view turnaround character sheet guidelines.

## Acknowledgements / 致谢

- Inspired by [`agbelemi/google-flow-scripting-skill`](https://github.com/agbelemi/google-flow-scripting-skill) (MIT) for Google Flow prompt engineering, continuity state ledgers, storyboard contact-sheet design, and mechanical pre-generation validation ideas.
- Powered by [Remotion v4](https://www.remotion.dev/), [CosyVoice 2](https://github.com/FunAudioLLM/CosyVoice), and [Faster-Whisper / OpenAI Whisper](https://github.com/openai/whisper).

## License

[MIT](LICENSE)
