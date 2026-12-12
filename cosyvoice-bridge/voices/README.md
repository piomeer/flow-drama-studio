# 角色参考音库

`voices.json` 注册了 `brother`（哥哥）、`xiaoyu`（小雨）和 `leo`。`reference_wav` 以本目录为基准。小雨和 Leo 来自用户提供的项目原片。哥哥的普通话参考音来自 AISHELL-3 官方原声示例，按 Apache-2.0 发布。 [数据集与许可](https://www.openslr.org/93/) · [原声示例](https://sos1sos2sixteen.github.io/aishell3/#vocoder-mel-reconstruction)

## 替换参考音

1. 录制或选用有权使用的干净人声。哥哥可直接用自己录制的约 10 秒音频。用 FFmpeg 修掉首尾静音，将综合响度调到 −16 LUFS，并导出 24,000 Hz、单声道、16-bit PCM WAV。
2. 覆盖对应角色目录中的 `ref.wav`。在 `voices.json` 更新 `reference_text`（实际说出的逐字稿）与 `source_info`（来源和许可）。

## Windows 和 Remotion 调用

在 Windows PowerShell 中可用绝对脚本路径调用。示例把执行策略设为当前 PowerShell 子进程的 `RemoteSigned`。输出或自定义参考音路径可使用 Windows 盘符、相对当前目录的 Windows 路径或 WSL 绝对路径。

```powershell
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File '<repo-root>\cosyvoice-bridge\local\cosyvoice2.ps1' --list-voices
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File '<repo-root>\cosyvoice-bridge\local\cosyvoice2.ps1' --voice leo --text 'Hi, Xiaoyu! Come and play!' --output '<repo-root>\cosyvoice-bridge\outputs\leo.wav'
```

Remotion 的 Node.js 脚本可用 `spawn` 调用 `powershell.exe`，将 `-File`、脚本路径和各 CLI 参数作为独立的数组元素传入。以退出码 `0` 判断成功，再读取 `--output` 指定的 WAV。

在 WSL 中可直接使用原入口。

```bash
<repo-root>/cosyvoice-bridge/local/cosyvoice2.sh --voice brother --text '我们一起学英语吧！' --output <repo-root>/cosyvoice-bridge/outputs/brother.wav
```

`--mode auto` 默认使用角色的 `default_mode`。可用 `--mode zero_shot` 或 `--mode instruct2` 显式改选，`--instruct` 和 `--seed` 可覆盖角色的对应默认值。为 `zero_shot` 指定新的 `--reference` 时，同时传入匹配的 `--reference-text`。省略 `--voice` 时仍可使用原有自定义参考音和指令参数。
