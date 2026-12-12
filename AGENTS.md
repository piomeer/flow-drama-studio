# 工作区协作规则

## 1. 工作区地图

本文件适用于工作区及 `eng/`、`remotion-pipeline/`、`Shotloom/`、`do/`、`CosyVoice/` 等子目录。以下生产门禁针对小学英语二维动画短剧。

- `eng/` 存放项目输入、生产记录与成片。视觉素材登记在 `assets/assets.json`，音效与配乐登记在 `audio_assets/audio-assets.json`。每集以 `episodes/<episodeId>/episode-spec.json` 为输入。项目背景与演进见 `docs/自动化生产流水线总览与演进规划.md`。
- `remotion-pipeline/` 负责规格校验、编译、媒体审计、配音同步和 `Remotion 4` 渲染。执行 `npm run` 前切换到该目录。
- `CosyVoice/` 存放配音桥接脚本和声线注册表，GPU 推理在 WSL `Ubuntu-22.04` 运行。

## 2. 主代理与子模型分工

- 将重型编码、复杂实现或重构交给子模型（`invoke_subagent`，按需选用 `self` 或 `research`），在提示词中写清具体范围、目标文件和验收条件；**不再使用 `Codex CLI`**。
- 主代理（宿主端）负责任务拆解、`Google Flow` 浏览器操作、调用 WSL GPU 的 `episode:analyze` 和 `tts:sync`，以及关键帧、配音、成片与封面的视听验收。

## 3. 英语二维短剧生产门禁

- **人工关键帧验收**。先逐张出样。使用 `Nano Banana 3`（中思考）默认 **`1K` 生成后下载 `2K 已高清重塑`** 作为视频所用首/尾帧。用户看过样图并明确回复 `通过` 前，禁止批量生成关键帧。每张拟用的首帧和尾帧都须经用户明确回复 `通过` 并落盘后，才可记为 `approved`、重编视频队列并启动视频生成。
- **Flow 视频**。默认首选 **`Omni 1.2 Flash`**（`360p` 生成约 1 积分/秒，免费下载 `720p 已高清重塑`；单条 `4–7s` 中近景、单人开口），保留 **`Veo 3.1 - Lite`**（每次 10 积分，下载 `1080p 已高清重塑`）作为可选备选；禁用 Veo `Fast` 和 `Quality`。两者均默认 `start_only`，只挂获批的 `Start Frame`（`开始`），`End Frame`（`结束`）留空；大幅动作或喜剧反转镜头**均允许按需使用 `start_end`（首尾双帧）**，在两槽分别挂上获批并落盘的 `2K` 首尾帧。每次点击 `Generate` 前目视确认所有所需槽位的缩略图非空且对应本镜获批图，双帧模式核对两张，重试也一样。错误最多重试 3 次。保持纯正向二维提示词与平涂二维卡通嘴型（无立体嘴唇），避免 `Use no 3D CGI` 等否定写法，不在全局画风守卫中写死单一固定场景。每集或批次固定一个账号，全程用同一账号。`flow.google.com` 上从项目选现有图，禁止用 `setInputFiles` 上传或绕过登录与 CAPTCHA。
- **资产与授权**。复用锁定的 `eng/assets/assets.json` 和 `eng/audio_assets/audio-assets.json`。引入新的常驻角色、场景或道具前提醒用户并取得确认，再登记。仅用 `CC0`、`CC-BY`、`Apache-2.0` 或用户自有资产。保护原始归档 `<archive-images-dir>` 与 `<archive-videos-dir>`，禁止改写或搬动原件。
- **交付前视听验收**。渲染前逐个试听新生成的 `CosyVoice 2` WAV，检查发音、尾字及音画时间窗。交付前用宿主端 `read_file` 完整观看和试听最终 MP4，并打开封面 PNG 核对画面。

## 4. Windows PowerShell 5.1 注意事项

禁止使用 `Set-Content -Encoding UTF8` 写 JSON。Windows PowerShell 5.1 会写入 UTF-8 BOM，导致直接调用 `JSON.parse` 的入口失败。用支持 UTF-8 无 BOM 的写入方式。

多行脚本用单引号 here-string 传入 WSL 或 Python。开头的 `@'` 和结尾的 `'@` 各在独立行，结束标记从行首开始。

```powershell
@'
printf '%s\n' 'WSL ready'
'@ | wsl.exe -d Ubuntu-22.04 -- bash -s

@'
print("Python ready")
'@ | py -
```

## 5. 按需加载制作技能

创建、编辑、审计、配音、渲染或排查英语短剧时，激活工作区技能 `english-drama-production`，读取 [SKILL.md](.agents/skills/english-drama-production/SKILL.md) 获取 `Phase 1–4` 操作步骤、Flow 配置与 CLI 命令。
