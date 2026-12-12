---
name: english-drama-production
description: >-
  End-to-end 4-phase production runbook for the elementary-school English 2D
  animated short-drama series (episode-spec.json authoring, Google Flow
  Nano Banana 3 1K->2K upscaled keyframes & Omni 1.2 Flash default / Veo 3.1 Lite
  fallback browser automation, local GPU Whisper + 2x4 contact sheet AI director
  audit, CosyVoice 2 dubbing & Remotion v4 BGM-ducking rendering). Activate when
  creating, editing, auditing, dubbing, rendering, or troubleshooting an episode
  in eng/episodes/ or eng/audio_assets/.
---

# 小学英语二维动画短剧制作手册

在 Windows 宿主机的 `<repo-root>\remotion-pipeline` 运行下列 `npm` 命令。人工门控、积分、授权和交付规则见 [工作区 AGENTS.md](../../../AGENTS.md)。

## 0. 会话配置与额度节流规范（Orchestrator 模式）

- **默认模型**：主对话默认运行在 `Orchestrator (Neon High + Hydrogen High)`；Phase 2 的 Google Flow 浏览器子代理保持默认 `Model: "flash"`（系统自动路由至 Hydrogen），避免把百轮网页点击跑在高价模型上。
- **单集独立上下文**：每完成一集交付并经用户验收后，提醒用户执行 `/compact` 或新开会话再拍下一集，避免上下文滚雪球至 300k–450k 或跨夜等待触发缓存失效重灌（实测干净单集约省 ~40% 额度）。
- **Phase 2 合并调度减空转**：收到用户`通过`或子代理完成通知后，尽量在同一轮内完成“归档落盘 → 更新规格/重编 → 向同一浏览器子代理下发下一张任务”，减少纯状态播报的空转轮次。
- **Phase 3–4 硬门禁防放水**：`Orchestrator` 可能由 Hydrogen 承担收尾执行，因此 Phase 3 必跑 `episode:analyze`、Phase 4 渲染前**必跑 `tts:audit`**。任何 `WARN/FAIL`（英文发音低分、串音、`playbackRate < 0.85x`、对话截断）均须停下来改词重录并复听，不得放行；遇疑难发音或复杂剪辑返修时，可提示用户临时切纯 `Neon (High)` 精准处理。

## 1. 锁定角色、画风与省积分构图

| 角色或元素 | 锁定资产 ID | `voiceId` |
| --- | --- | --- |
| 小雨（v1 / v2） | `char.xiaoyu` / `char.xiaoyu_v2` | `xiaoyu` |
| 哥哥（v1 / v2） | `char.brother` / `char.brother_v2` | `brother` |
| Leo（v1 / v2） | `char.leo` / `char.leo_v2` | `leo` |
| 日照庭院（v1） | `scene.courtyard` | — |
| 暖阳客厅（v2） | `scene.living_room_v2` | — |
| 复古书包 | `prop.schoolbag` | — |
| 四人相框（U5） | `prop.family_frames` | — |
| 六人全家福（U5） | `prop.family_photo` | — |
| 手绘二维母版（v1 / v2） | `style.2d_main` / `style.2d_v2` | — |

- Unit 3 起默认使用 v2 新画风角色母图（`eng/assets/characters_v2/`：`char.xiaoyu_v2`、`char.brother_v2`、`char.leo_v2`）搭配 `style.2d_v2`（`style_anchors/2d_v2_main.jpg`），避免混挂旧版 `scene.courtyard` 导致画风回弹；若本集使用非庭院新场景（如室内客厅），严禁挂入庭院参考图。

- 复用 `eng/assets/assets.json` 的参考图、`promptAnchor` 和 `globalStyle`，保持深棕线稿、暖色平涂与手绘 2D 场景质感（场景随剧情变化，不在全局守卫中写死固定场景）。新增角色、场景或道具前请用户确认，再登记资产。
- **素底多视角转面角色母图（Turnaround Sheet + Signature Pose）**：新增常驻角色或升级角色母图时，优先用 `Nano Banana 3` 在纯浅灰/纯白素底上生成包含「正面 / 3/4 侧面 / 正侧面 / 背面 + 1 个高频招牌动作」的全身转面图，能显著提升转身、背影与大幅侧脸镜头的角色稳定性。
- **镜间物理状态台账（`stateLedger`）与可选分镜接触表（`storyboard`）**：涉及道具交接、开合或数量变化的剧集，可在 `episode-spec.json` 顶层填写可选 `stateLedger[]`（声明 `subject`、`captureId`、`state`、`mustAvoid`），编译时会自动透传到 `flow-videos.json` 与分镜提示词；对大幅动作或 `start_end` 双帧镜头，可在对应 `capture` 中加选填 `storyboard`（`2x1` / `3x1` / `2x2`），编译后在 `flow-keyframes.json` 生成 `storyboardPrompt` 先出接触表预演站位与道具数量。
- 道具与构图沿用母版时，直接选取 `style_anchors/2d_main.jpg` 对应的 Flow 图作 `Start Frame`。仍须先展示 `2K` 首帧并等用户明确回复 `通过`。
- **分镜时长与剪辑策略**：默认 `Omni 1.2 Flash` 采用 `4–7s` 中近景单人开口镜头（按秒计费，1 积分/秒）；若备选切回 `Veo 3.1 - Lite`（8 秒固定 10 积分），可用 `One-Shot-Two-Cut` 将 `shot-Xa` 和 `shot-Xb` 放入同一条 8 秒原片并在时间轴分别裁切以省积分。

## 2. Phase 1 · 集规格与编译

新集建在 `eng/episodes/g3a-u2-epXX-YYYYMMDD/`。续段可沿用 `ep01p2`、`ep01p3` 的命名方式。集目录包含 `episode-spec.json`、`keyframes/`、`raw_videos/`、`audio/`、`generated/` 和 `exports/`。以 [Part 3 规格](../../../eng/episodes/g3a-u2-ep01p3-20261129/episode-spec.json) 为例，先登记 `captures` 和 `timeline`，再设字幕、封面及横竖屏参数。集内素材路径使用 `/` 相对写法。

- `captures[].refAssets` 填已登记的视觉 ID。首尾帧默认用 `nano_banana_3`（`thinking: "medium"`、`resolution: "1K"` 生成后下载 `2K 已高清重塑`；旧规格保留兼容 `nano_banana_pro`，也可选 `nano_banana_2_1`、`nano_banana_2_lite`），视频默认首选 `omni_1.2_flash`（`resolution: "360p"`、`durationSec: 4..7`），可选备选 `veo_3.1_lite`。`video.frameMode` 默认 `start_only`，大幅动作或喜剧反转镜头**均允许按需使用 `start_end`**（在 `keyframe` 之外填写同结构的 `endKeyframe`）。`keyframe.status`、`endKeyframe.status` 与 `video.status` 均接受 `pending`、`generated`、`approved`、`rejected`。
- `captures[].video.expectedDialogue` 填原片应包含的英文台词，供 Whisper 比对。`video.spokenLanguage` 用 `en` 或 `none`。
- 新集显式填 `bgmSrc: "bgm.jaunty"` 作为项目默认选曲。`bgm.carefree`、`bgm.monkeys` 已入库归档。启用 `bgmDucking` 并用 `duckedRatio: 0.35`。`timeline[].sfx[].src` 引用 `sfx.*` ID，例如 `sfx.ding` 和 `sfx.question`。

```text
npm run episode:validate -- --spec <path>
npm run episode:compile -- --spec <path> [--strict-media]
```

起稿时宽松编译，产出 `generated/flow-keyframes.json`、`flow-videos.json`、`remotion-landscape.json` 和 `remotion-portrait.json`。双帧镜头的尾帧在关键帧清单中使用 `<captureId>_end`，参考图按文件内容 SHA-256 自动去重并保留所有资产的 `promptAnchor`。所需关键帧获批并落盘后重编：`flow-videos.json` 将已获批且原片在盘的镜头归入 `completed`，`ready` 仅列待生成/重试的 `omni_1.2_flash` / `veo_3.1_lite` 任务，并附带 `startFrameSha256`（双帧另带 `endFrameSha256`；可在规格中填 `approvedSha256` 锁定审批文件）。素材齐备后用 `--strict-media` 校验源素材（首次配音前缺少 `tts.outputFile` 仅告警；需校验已同步配音时加 `--require-synced-tts`）。

## 3. Phase 2 · Google Flow 浏览器操作

### 已登记账号与项目

每集或批次选定一个账号，首帧到视频全程沿用。

- `<account-a>`（示例账号 A）使用项目 `英语`，已内置 5 张唯一母版图，可零上传直接选取：[打开项目](<your-flow-project-url>)。
- `<account-b>`（示例账号 B）使用项目 `英语`、库 `英语教学`。内置全部 5 张唯一母版图和 3 张角色设定图，可零上传直接选取。[打开项目](<your-flow-project-url>)
- `<account-c>`（示例账号 C）内置母版图及 Part 1–2 资产，可零上传直接选取。[打开项目集合](<your-flow-collection-url>)

### 5 张唯一母版图

`eng/assets/` 下的 8 个 JPEG 路径按文件内容归为 5 组。表中路径相对于 `eng/assets/`。

| 本地同图文件 | Flow 选择器名称前缀 |
| --- | --- |
| `characters/leo.jpg`、`props/retro_schoolbag.jpg`、`scenes/courtyard.jpg` | `Redrawing_illustration_in_anime_…` |
| `props/retro_schoolbag_open.jpg` | `Boy_looking_inside_schoolbag_…` |
| `style_anchors/2d_main.jpg`、`characters/brother_closeup.jpg` | `Brother_whispering_secrets_to_si…` |
| `characters/xiaoyu.jpg` | `Girl_looking_confused_in_courtyard_…` |
| `characters/brother.jpg` | `Older_brother_rushing_in_courtyard_…` |

全新空项目请用户一次性手动拖入 5 张母版，每组取一个文件。`flow.google.com` 上通过项目选择器挂图，禁止调用 `setInputFiles` 或绕过登录与 CAPTCHA。

### 关键帧、视频和下载

1. **关键帧**。从 `flow-keyframes.json` 取 `assembledPrompt`（若本集为非庭院场景且 `style.2d_v2` 锚点含庭院描述，则直接取 `episode-spec.json` 中的原始 `keyframe.prompt` 并搭配纯室内/对应场景参考图），按表选参考图。设置 `图片` → `Nano Banana 3` → 思考等级 `中`（深度适中）→ 分辨率 **`1K`**（`1344×756`）→ `16:9` → `x1`。打开生成卡片，选 `更多选项` → `下载媒体内容` → **`2K 已高清重塑`**（直接以高清 `2K` 落盘作为视频首/尾帧），保存到清单的 `outputFile`。先逐张出样，呈现样图并暂停，收到用户明确回复 `通过` 后才可批量生成关键帧。启动视频生成前，每张拟用的首帧和尾帧都须经用户明确回复 `通过` 并落盘，再将对应状态改为 `approved` 并重编。
   - **链式防漂移（锁景锚定）**：仅 `S01` 挂载 4 张 v2 角色+画风主参考图（若非庭院场景，后续链式切勿再挂 `4_style_2d_v2_main`）；`S01` 获批后，后续链式关键帧移除 3 张白底立绘，只挂本集已过审的场景参考图（`[上一张已过审帧, S01]` 或单张 `S01`），并在提示词首句写明基于所附场景图原位编辑并锁定当前剧集的固定场景地标；详见 [关键帧画风漂移排查与防漂移规范](../../../eng/docs/关键帧画风漂移排查与防漂移规范.md)。
2. **视频**。从 `flow-videos.json` 取 `ready` 记录。
   - **默认首选 `Omni 1.2 Flash`**：设置 `视频` → `帧` → `Omni 1.2 Flash` → `360p` → `16:9` → `x1` → 时长 `4–7s`（约 1 积分/秒），免费下载 **`720p 已高清重塑`**，按清单保存到 `raw_videos/Sxx.mp4`。注意 `720p 已高清重塑` 实测会比设定时长缩短约 `0.04–0.11s`，Phase 3 裁切须以 `ffprobe` 实测时长为准并保持 `trimEndSec <= actualDuration - 0.04`。
   - **可选备选 `Veo 3.1 - Lite`**：设置 `视频` → `帧` → `Veo 3.1 - Lite` → `16:9` → `x1`（每次 10 积分，禁用 `Fast` 和 `Quality`），下载 `1080p 已高清重塑`。
   - **帧模式与生成前核对**：两条路线均默认 `start_only`，在 `Start Frame`（`开始`）挂获批 `2K` 首帧，`End Frame`（`结束`）留空；大幅动作或喜剧反转镜头**均允许按需使用 `start_end`**，在两槽分别挂上获批并落盘的 `2K` 首尾帧。每次点 `Generate` 前目视核对所有所需槽位的缩略图非空且对应本镜获批图，双帧模式核对两张。重试前重新检查并补挂，出错最多重试 3 次。
3. **Playwright**。图标覆盖已确认的按钮时可用 `.click({ force: true })`，提示词文本框用 `.fill()`。下载先查 `<user-downloads-dir>\`。使用 WebView 沙箱时也查实际父会话的 `browser_sandbox\downloads\`。按镜号核对下载内容与规格。

视频提示词使用纯正向二维描述，沿用登记表的 `videoStyleGuard`（不写死单一场景）：

```text
Maintain the exact hand-drawn 2D artwork of the approved start frame throughout. Preserve the crisp dark-brown ink outlines, flat warm cel shading, painted 2D background matching the approved frame setting, consistent character designs, and simple flat dark-brown ink-line 2D cartoon mouths directly matching the approved keyframes with smooth flat cel-shaded skin around every mouth.
```

所有角色口型须保持关键帧的简洁平涂深棕线稿二维卡通嘴型（平滑平涂肤色，不得额外渲染立体嘴唇）。手持道具时明确动作与接触关系，例如 `Leo keeps BOTH hands firmly gripping the schoolbag throughout the shot.`。使用 `start_end` 首尾双帧时，**禁止让多名角色在画面左右大幅交叉换位**（例如把“左A中B右C”硬切成“左C中A右B”），以免补间在中途串换人物身份；首尾双帧只用于同站位动作演变、单人位移推进或推挤微调。涉及桌子、门框等前景障碍物的走位或追逐时，**必须用纯正向空间约束防止穿模**（例如 `All characters stay cleanly behind the wooden table, or step wide around the far open side of the table while keeping the solid table edge intact between camera and body.`），避免要求角色横跨前景桌面奔跑。避免 `Use no 3D CGI` 一类否定句，遵守 `globalStyle.forbiddenPromptTerms`，视频提示词不出现 `child`/`children`/`kid`/`kids`/`chant`/`song`/`sing`。

### 结构化视频提示词模板与预检规范

编写新镜头的视频提示词时，由已获批首帧/参考图承担角色外貌与服装，提示词正文聚焦运镜、时间片动作、`AUDIO:` 排音与收尾定格，并通过 `episode:validate` 自动预检（拦截 `"as before"` / `"the same room"` / `"still holding"` 等跨镜回指词、hex 色号 / Kelvin 色温 / 括号场景名等易溢出文字 Token，以及缺 `AUDIO:` 块）：

```text
CAMERA: 2D eye-level medium shot with a gentle slow push-in.
AUDIO:
  Dialogue: Xiaoyu speaks in a bright cheerful girl voice, "Is this your schoolbag?"
  SFX: light fabric rustle as Xiaoyu lifts the schoolbag.
  Ambient: quiet indoor morning room tone.
  Not heard: no background music, no singing, no extra voices.
0-2s: Xiaoyu stands behind the coffee table holding the teal-blue schoolbag with both hands and tilts her head curiously.
2-4s: Xiaoyu raises the schoolbag slightly and speaks clearly with simple flat 2D cartoon mouth shapes, "Is this your schoolbag?"
4-5s: Xiaoyu holds the schoolbag slightly forward with bright eyes and a closed expectant smile.
FINAL FRAME: Xiaoyu stands behind the coffee table holding one teal-blue schoolbag forward, mouth closed in a warm smile.
```

- **节拍写法**：`Veo 3.1 - Lite` 可用 `0-1s` / `1-2s` 逐秒节拍；`Omni 1.2 Flash` 推荐 `0-2s` / `2-4s` / `4-6s` 区间拍，每拍只写 1 个清晰可见的动作变化。
- **排音净度**：始终保留 `AUDIO:` 四段与 `Not heard: no background music, no singing, no extra voices.`，降低原片混入背景钢琴的概率。
- **标点与自包含**：提示词中不使用全角破折号 `—`（改用 `:`、`,`、`.` 或 ` - `），不写依赖上一镜记忆的回指词。

## 4. Phase 3 · 本地 GPU 混合审计与导演检查

```text
npm run episode:analyze -- --spec <path> [--apply]
```

宿主机通过 WSL `Ubuntu-22.04` 的 `~/.venvs/cosyvoice2` 跑 Whisper `small.en`，CUDA 可用时使用 GPU。FFmpeg 每秒抽一帧，生成 2 行 × 4 列的接触表。审阅 `generated/media-audit.md`、`generated/media-audit.json` 与 `generated/contact-sheets/Sxx.jpg`。`--apply` 仅回填符合条件的高匹配原声切段和双语字幕时间。配音镜头、告警项和有歧义的多切段手动处理。

- 按词级时间戳设置 `trimStartSec` 和 `trimEndSec`，保住最后一个目标词，在尾部喘气或乱码前切断。`episode:analyze` 已内置英美拼写归一（`colour`/`color` 等）、核心教学词缺失拦截、保留切段内杂音全检、多切段词级时间表与按 `playbackRate` 换算字幕偏移。
- 核对贴纸（`stickers`）与教学箭头标注（`callouts`：`targetXPct/targetYPct`、`labelXPct/labelYPct`）是否遮住头顶、发梢或字幕区。背景有空位时优先试 `xPct: 18–22` 或 `76–80`，再对照接触表。
- 多人结尾将 `camera.startScale` 到 `camera.endScale` 控在约 `1.02 → 1.07`，确认画面保留两侧人物。
- 原片乱读时设 `originalVolume: 0`，用 `CosyVoice 2` 的 `xiaoyu` 或 `leo` 按角色补录。用 `camera.punchIn` 裁掉杂字，检查裁后人脸和道具。
- 逐帧核查角色与前景桌面/家具/门框是否存在**穿模**（如身体穿透桌面），若仅尾部穿模则在穿模前精准定剪。

## 5. Phase 4 · CosyVoice 2、音频库与 Remotion 渲染

- 英中混读时将冠词 `a` 与名词连读，例如 `Is it a pen，...` 或 `钢笔就是 a pen！`。避免孤立英文短词直接置于中文句首或紧接中文标点（如 `pen，就是钢笔！`，校验器会触发 `MIXED_TTS_BARE_ENGLISH` 告警）。短中文分句用 `？` 或 `呀！` 自然收尾，试听末字是否完整。
- 保持 `autoFitShotRate: true`，复核 `playbackRate`。观感目标为 `0.85x–1.25x`（低于 `0.85x` 或对话超出镜头时长会触发同步与渲染前预检告警/拦截）。节奏不自然时先调整分句或裁切，再同步。
- 新素材只用 `CC0`、`CC-BY`、`Apache-2.0` 或用户自有资产。`audio:import` 按登记表归一化至 SFX `-14 LUFS`、BGM `-20 LUFS`。有署名要求时记录 `--source-url` 和 `--attribution`；编译会自动带入 `credits`，渲染时自动在 `exports/` 生成 `credits.txt`。
- **按镜可选去原片背景钢琴声（`cleanVocals`）**：当保留原片英文原声（`originalVolume > 0` 且无 `tts`）的镜头夹带明显钢琴/弦乐配乐与全局 BGM 冲突时，可在对应 `timeline[]`（或 `portraitOverride`）加 `"cleanVocals": true`（默认输出 `audio/<captureId>_vocals.wav` 与 `.clean-meta.json` 缓存键，绝不改写 `raw_videos/`；纯动作拟音镜头保持关闭以保原生 Foley）。修改裁切区间或原片后缓存会自动失效重算，强制重算加 `--force`。
- **TTS 持久缓存、单镜返修与发音自动抽检**：`tts:sync` 会在 WAV 旁落盘 `.tts-meta.json`（按合成参数+参考音哈希缓存），未改动镜头自动秒级跳过，重新 `episode:compile` 也会自动恢复已同步配音与字幕；单镜返修用 `--shot <shotId>`（可重复），强制重配加 `--force`；`--mirror` 仅向匹配 `tts` 配置的竖屏镜头合并同步字段，不覆盖 `portraitOverride`。合成后可用 `tts:audit` 跑 Whisper 英文关键词置信度快检。

```text
npm run audio:import -- --id <sfx.x|bgm.x> --input <file> --label <text> --license <text> --source-name <text>
npm run audio:clean -- --spec <path> [--force]
npm run episode:compile -- --spec <path> --strict-media
npm run tts:sync -- --job <landscape> --mirror <portrait> [--shot <id>] [--force]
npm run tts:audit -- --spec <path>
```

用宿主端 `read_file` 逐个试听新生成的 `CosyVoice 2` WAV 与 `audio/*_vocals.wav` 干人声，检查发音、尾字、音质与时间窗。试听通过后渲染（`pipeline` 会自动执行渲染前预检、按次隔离暂存并在 `render-report.json` 记录 `jobSha256`、成片响度与峰值，同步输出 `credits.txt`），`<exports>` 指集内 `exports/`。

```text
npm run pipeline -- --job <landscape> --out-dir <exports> --concurrency 2 --still
```

交付前用 `read_file` 完整观看和试听最终 MP4，并打开封面 PNG。核查字幕对齐、贴纸/箭头构图、BGM 闪避与封面可读性。将 MP4 和 PNG 交用户最终验收。

## 6. 回归验证命令

```powershell
npm run typecheck
npm run test:episode
npm run test:analyze
npm run test:audio
npm run test:vocals
npm run test:tts
npm run test:tts-audit
```

完整参数和旧任务用法见 [Remotion 流水线说明](../../../remotion-pipeline/README.md)。
