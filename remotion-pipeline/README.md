# Remotion 自动化视频流水线（`remotion-pipeline`）

基于 Remotion `4.0.547`。英语短剧从集规格编译 Flow 队列与横竖屏 Job，经过原片审计、配音同步，输出视频、封面 PNG 和 `render-report.json`。通用 `AutoStoryboard` 任务也可直接渲染。

## 目录结构

```text
remotion-pipeline/
├── src/
│   ├── index.ts / Root.tsx              # 入口与 Composition 注册
│   ├── schema.ts                       # 通用分镜模型与时间线
│   ├── episode-spec.ts                 # 集规格与锁定视觉资产模型
│   ├── audio-assets.ts                  # 音频资产注册表和 ID 解析
│   ├── audio-ducking.ts                 # 讲话区间与配乐音量曲线
│   ├── drama-schema.ts                  # 英语短剧 Job、字幕、贴纸、配音模型
│   ├── components/                     # 双语字幕、贴纸和封面
│   └── compositions/
│       ├── AutoStoryboard.tsx          # 通用分镜模板
│       └── EnglishDrama.tsx             # 英语短剧横竖屏模板
├── pipeline/
│   ├── validate-episode.ts              # 集规格校验逻辑
│   ├── compile-episode.ts               # 校验 CLI、Flow 队列与横竖屏 Job
│   ├── analyze-media.ts                 # 原片审计、接触表及可选时间回填
│   ├── audit-tts.ts                     # CosyVoice 2 WAV 英文关键词发音 Whisper 抽检
│   ├── clean-vocals.ts                  # 按镜可选 HDEMUCS 干人声分离与 -16 LUFS 归一化
│   ├── import-audio-asset.ts            # FFmpeg 音频归一化及登记
│   ├── preflight.ts                     # 渲染前帧精准预检（未同步 TTS/WAV 越界/裁切超长）
│   ├── tts-cache.ts                     # TTS 输入哈希、PCM 时长探测与 .tts-meta.json 缓存
│   ├── sync-tts.ts                      # CosyVoice 2 批量合成、缓存跳过、单镜重配与安全镜像
│   ├── render.ts                        # 单 Job、批处理、按次隔离暂存、响度报告与 credits.txt
│   ├── episode-compiler.test.ts         # 规格、Flow 队列与编译回归
│   ├── analyze-media.test.ts            # 审计、拼写归一与段内杂音回归
│   ├── audio-assets.test.ts             # 音频注册表、导入、署名、预检与闪避回归
│   ├── clean-vocals.test.ts             # 干人声清理任务、区间缓存与防覆盖回归
│   ├── tts-sync.test.ts                 # TTS 缓存、安全镜像与渲染预检回归
│   ├── audit-tts.test.ts                # 混读告警、TTS 发音审计与纯音频探测回归
│   └── smoke-test.ts                    # 渲染端到端测试
├── scripts/
│   ├── clean_vocals.ps1                 # Windows → WSL 干人声清理桥接
│   ├── clean_vocals.sh                  # WSL 干人声虚拟环境入口
│   ├── clean_vocals.py                  # torchaudio HDEMUCS 分离与区间响度归一化
│   ├── whisper_analyze.ps1              # Windows → WSL 参数与路径桥接
│   ├── whisper_analyze.sh               # WSL 虚拟环境入口
│   └── whisper_analyze.py               # FFprobe 探测与 Whisper 词级转写
├── jobs/
│   ├── sample-landscape.json
│   ├── sample-portrait.json
│   ├── sample-landscape.json
│   └── sample-portrait.json
├── public/                             # 静态资源与渲染暂存
├── out/                                # 默认输出目录
├── remotion.config.ts
└── package.json
```

## 环境与运行目录

在 Windows PowerShell 中切换到 `<repo-root>\remotion-pipeline`。首次运行时先安装依赖和渲染浏览器。

```powershell
npm ci
npm run browser:ensure
```

`episode:analyze`、`audio:clean` 和 `tts:sync` 在 Windows 宿主机调用 WSL `Ubuntu-22.04`，使用 `CosyVoice/` 下的本地模型与 `~/.venvs/cosyvoice2`。Whisper 默认为 `small.en`，`audio:clean` 复用内置 `torchaudio.pipelines.HDEMUCS_HIGH_MUSDB_PLUS`，CUDA 可用时用 GPU。FFmpeg 默认 `ffmpeg (or $env:FFMPEG_PATH)`，可用环境变量 `FFMPEG_PATH` 覆盖。配音入口默认 `<repo-root>\cosyvoice-bridge\local\cosyvoice2.ps1`，可通过 `COSYVOICE_PS1` 覆盖。

## Phase 1–4 制作流程

下面使用 Part 3 的实际目录说明参数。制作时将 `$episodeDir` 改成当前作业目录，编译、分析、配音与渲染会写入该集文件。

```powershell
$episodeDir = '..\eng\episodes\g3a-u2-ep01p3-20261129'
$spec = Join-Path $episodeDir 'episode-spec.json'
$landscape = Join-Path $episodeDir 'generated\remotion-landscape.json'
$portrait = Join-Path $episodeDir 'generated\remotion-portrait.json'
$exports = Join-Path $episodeDir 'exports'
```

### Phase 1 · 规格校验与编译

```powershell
npm run episode:validate -- --spec $spec
npm run episode:compile -- --spec $spec
```

`episode:validate` 通过 `compile-episode.ts --validate-only` 调用校验逻辑，检查规格、资产引用、提示词约束与时间线，不写队列或 Job。`episode:compile` 生成 `generated/flow-keyframes.json`、`flow-videos.json`、`remotion-landscape.json`、`remotion-portrait.json`。素材齐备时用 `--strict-media` 将缺失媒体升级为错误。

### Phase 2 · Flow 首帧与原片

宿主端用 `flow-keyframes.json` 逐张生成关键帧（默认 `Nano Banana 3` 中思考 `1K` 生成，下载 **`2K 已高清重塑`** 作为视频所用首/尾帧），由用户明确确认 `通过`。保存获批关键帧并将其状态改为 `approved` 后重新编译。`flow-videos.json` 的 `ready` 队列只接收已获批且已落盘的首帧（`start_end` 需首尾双帧）。宿主端默认首选 **`Omni 1.2 Flash`**（`360p` 生成，1 积分/秒，免费下载 `720p 已高清重塑`，支持 `start_only` 与 `start_end`），保留 **`Veo 3.1 - Lite`**（10 积分/条，下载 `1080p 已高清重塑`）作可选备选，按规格保存到 `raw_videos/Sxx.mp4`。操作步骤见 [制作技能](../.agents/skills/english-drama-production/SKILL.md)。

### Phase 3 · 原片审计与精剪

```powershell
npm run episode:analyze -- --spec $spec
```

分析将词级时间戳与 `captures[].video.expectedDialogue` 比对，输出 `generated/media-audit.json`、`generated/media-audit.md` 与 `generated/contact-sheets/Sxx.jpg`。接触表每秒取一帧，排成 2 行 × 4 列。审阅后可加 `--apply` 回填可安全匹配的原声镜头裁切时间与双语字幕时间。配音镜头、告警项或有歧义的多切段交给导演复核。

### Phase 4 · 干人声清理、配音、混音与渲染

```powershell
npm run audio:clean -- --spec $spec
npm run episode:compile -- --spec $spec --strict-media
npm run tts:sync -- --job $landscape --mirror $portrait
```

若某些保留原片英文原声（`originalVolume > 0` 且无 `tts`）的镜头启用了 `cleanVocals: true`，`audio:clean` 会在不改写 `raw_videos/` 的前提下生成等长对齐的 `audio/<captureId>_vocals.wav`（按有效裁切区间归一化至 `-16 LUFS`），输出已新于原片时自动跳过，加 `--force` 强制重算。`tts:sync` 生成配音 WAV，按实测分句时间更新 Job 的配音、字幕和播放速度。`--mirror` 把同步后的 `shots` 整组写入同伴 Job。有单独 `portraitOverride` 的集请省略 `--mirror`，将横屏、竖屏作为独立 `--job` 同步。

逐个试听所有新生成的配音 WAV 与 `audio/*_vocals.wav`，确认通过后开始渲染。

```powershell
npm run pipeline -- --job $landscape --out-dir $exports --concurrency 2 --still
```

需要竖屏时，用 `$portrait` 作为 `--job`。`EnglishDrama` 和 `EnglishDramaPortrait` 支持双语字幕、贴纸、镜头缩放、SFX 和配乐闪避。新集在规格显式填 `bgmSrc: "bgm.jaunty"`，可用 `bgmDucking.duckedRatio: 0.35` 在讲话时将 BGM 压至基础音量的 35%。渲染后视听检查 MP4，打开 `*-cover.png` 查看封面，并核对 `render-report.json` 后交付。

## npm 脚本

| 命令或示例 | 用途 |
| --- | --- |
| `npm run studio` | 用 `src/index.ts` 启动 Remotion Studio |
| `npm run typecheck` | 运行 `tsc --noEmit` |
| `npm run browser:ensure` | 运行 `remotion browser ensure` |
| `npm run pipeline -- --job jobs/sample-landscape.json --still` | 调用 `pipeline/render.ts` 渲染单个 Job 并输出封面 |
| `npm run tts:sync -- --job $landscape --mirror $portrait [--shot <id>] [--force]` | 配音与字幕同步（支持缓存跳过、单镜重配与安全 `--mirror`） |
| `npm run tts:audit -- --spec $spec` | 用 Whisper 抽检 CosyVoice 2 WAV 中的英文关键词发音 |
| `npm run episode:validate -- --spec $spec` | 仅校验规格及引用 |
| `npm run episode:compile -- --spec $spec --strict-media` | 严格校验后编译 Flow 队列与横竖屏 Job（自动恢复已缓存配音） |
| `npm run episode:analyze -- --spec $spec --model small.en` | 生成原片审计报告与接触表 |
| `npm run audio:clean -- --spec $spec [--force]` | 按镜分离启用 `cleanVocals` 的 Veo 干人声并归一化至 `-16 LUFS` |
| `npm run audio:import -- --help` | 查看音频导入参数，入库示例见下文 |
| `npm run test:episode` | 运行 `pipeline/episode-compiler.test.ts` |
| `npm run test:analyze` | 运行 `pipeline/analyze-media.test.ts` |
| `npm run test:audio` | 运行 `pipeline/audio-assets.test.ts` |
| `npm run test:vocals` | 运行 `pipeline/clean-vocals.test.ts` |
| `npm run test:tts` | 运行 `pipeline/tts-sync.test.ts` |
| `npm run test:tts-audit` | 运行 `pipeline/audit-tts.test.ts` |
| `npm run pipeline:sample` | 渲染 `jobs/sample-landscape.json`，内置 `--still` |
| `npm run pipeline:batch` | 批量渲染 `jobs/`，内置 `--still`，复用一次打包 |
| `npm test` | 运行 `pipeline/smoke-test.ts` 端到端渲染测试 |

## CLI 参数

### 集规格、审计和配音

| 脚本 | 参数 |
| --- | --- |
| `episode:validate` / `episode:compile` | 必填 `--spec <episode-spec.json>`。可选 `--assets <assets.json>`、`--voices <voices.json>`、`--audio-assets <audio-assets.json>`、`--strict-media`、`--help`。`episode:compile` 另可加 `--validate-only`，`episode:validate` 已内置该参数。 |
| `episode:analyze` | 必填 `--spec <episode-spec.json>`。可选 `--model <name>`、`--apply`、`--mock-whisper <json>`（从文件读转写结果）、`--skip-sheets`、`--ffmpeg <path>`、`--help`。 |
| `audio:clean` | 必填 `--spec <episode-spec.json>`。可选 `--force`（强制重算已有 `audio/*_vocals.wav`）、`--help`。 |
| `tts:sync` | 必填 `--job <job.json>`。可选且可重复 `--mirror <job.json>`。 |

编译器默认使用 [视觉资产注册表](../eng/assets/assets.json)、[音频资产注册表](../eng/audio_assets/audio-assets.json) 与 [声线注册表](../CosyVoice/voices/voices.json)。`bgmSrc` 和 `sfx[].src` 可引用已登记的 `bgm.*` / `sfx.*` ID，也兼容 `sfx/bgm_playful.wav` 等旧路径。

### 音频导入

```text
npm run audio:import -- --id <sfx.xxx|bgm.xxx> --input <file> --label <text> --license <text> --source-name <text> [--source-url <url>] [--attribution <text>] [--tags a,b] [--registry <path>] [--ffmpeg <path>] [--no-trim]
```

示例中的 `$audioInput` 指向用户自有音效文件。

```powershell
npm run audio:import -- --id sfx.classroom_bell --input $audioInput --label '教室铃声' --license 'User-owned' --source-name '项目自录'
```

默认写入 `../eng/audio_assets/audio-assets.json` 和对应 WAV。按注册表归一化为 44.1 kHz，SFX 单声道 `-14 LUFS`，BGM 双声道 `-20 LUFS`。SFX 默认裁首尾静音，可用 `--no-trim` 保留。

### 渲染

| 参数 | 说明 |
| --- | --- |
| `--job <path>` | 加载单个 Job JSON，可重复指定 |
| `--batch <dir-or-file>` | 批量加载目录顶层的 JSON，或传入含 `{"jobs": [...]}` 的清单文件 |
| `--out-dir <dir>` | 输出目录，默认 `out/` |
| `--codec <codec>` | `h264`、`h265`、`vp8`、`vp9`。优先用此参数，再用 Job 的 `codec`，默认 `h264`。VP8/VP9 默认生成 WebM，H.264/H.265 默认生成 MP4。显式 `outputFile` 时沿用 Job 文件名。 |
| `--concurrency <n>` | 渲染并发度。英语短剧默认 2，通用分镜沿用 Remotion 默认值 |
| `--still` | 输出 `*-cover.png`。英语短剧带封面配置时使用专用封面布局 |
| `--browser-executable <path>` | 本地 Chrome/Chromium。也可设 `REMOTION_BROWSER_EXECUTABLE`，默认使用 Remotion 无头浏览器 |
| `--keep-staged` | 保留 `public/_staged/` 以便调试 |
| `--sync-tts` | 渲染前同步显式 `--job` 指定的单任务文件。正式短剧用单独的 `tts:sync` 步骤来保留渲染前试听环节 |

## AutoStoryboard 与本地素材

`AutoStoryboard` 支持通用图文、横屏与竖屏。多个示例可用重复的 `--job` 或 `--batch` 一次渲染。

```powershell
npm run pipeline -- --job jobs/sample-landscape.json --still
npm run pipeline -- --job jobs/sample-landscape.json --job jobs/sample-portrait.json --still
npm run pipeline -- --batch jobs --still
```

通用 Job 用 `props.audioSrc`、`props.scenes[i].imageSrc` 填素材。英语短剧 Job 还解析镜头视频、配音、音效、配乐及封面引用。路径可以是 HTTP(S) URL、`data:` URL、相对 `public/` 的静态路径，或本机绝对路径及相对于 Job JSON 的路径，例如 `../../eng/图片/...`。渲染器打包前将外部本地媒体复制到 `public/_staged/`，默认渲染结束后清理暂存。

项目结构、资产索引与示例成片见 [英语短剧项目 README](../eng/README.md)。
