---
name: web-audio-to-wav
metadata:
  version: "1.0.0"
description: "Renders Web Audio API synthesis JS offline to .wav. Invoke when user has SoundEngine-style Oscillator/Gain/Filter code and wants WAV sound effects; skips AudioBuffer/AudioWorklet/Convolver."
---

# Web Audio → WAV

把用 Web Audio API 实时合成音效的 JS 代码离线渲染成 `.wav` 文件。

## 何时使用

用户给出用 `OscillatorNode`、`GainNode`、`BiquadFilterNode`、`ConstantSourceNode`
实时合成声音的 JS 代码（典型形如 `class SoundEngine { playXxx() {...} }`），
希望得到能拖进 Cocos Creator / Unity / Godot 直接播放的音频文件。

## 不适用（遇到时如实告知用户，不要硬渲染）

- `AudioBufferSourceNode` 加载外部音频文件（那是采样，不是合成）
- `AudioWorkletNode`（逻辑是任意 JS，无法离线复现）
- `ConvolverNode` 带外部 impulse response 的混响
- `MediaElementAudioSourceNode`（`<audio>` 标签）

## 工作流（三步）

以下命令都在**包含 `scripts/` 的目录**（即本 skill 的根目录）下执行。
PowerShell 5 不支持 `&&`，多命令用 `;` 分隔。

### 第零步：确认依赖就绪

```powershell
if (-not (Test-Path node_modules)) { npm install }
```

- `web-audio-engine@^0.13.3`：纯 JS，作为 fallback
- `node-web-audio-api@^2.3.0`：首选引擎，Windows/macOS/Linux 均有预编译包，无需编译工具链

**版本坑**：`node-web-audio-api` 从未发布过 `0.22.x`（0.x 线止于 `0.21.5`）。写成 `^0.22.0`
会被 npm 解析成占位包 `npm:null`，安装"成功"但 `require` 立刻失败，报
`指定了 node-web-audio-api 但未安装`。当前维护线是 `2.x`。

`2.x` 的 `sawtooth` 带限实现与 `0.x` 不同：同样参数下峰值约低 10~15%（谐波更少，
更贴近浏览器行为）。需要与旧版产物逐文件对齐时才锁 `0.21.5`，否则用 `2.x`。

若 `node-web-audio-api` 装不上（无网络或架构不匹配），`render.js` 会自动回退到
`web-audio-engine`；但 AudioParam 调制（LFO）的行为可能不一致，此时必须看
`validate.js` 的 `loop seam discontinuity` 是否报错，报错就不要交付该循环片段。

### 第一步：LLM 解析代码，产出 manifest.json

读入用户的 JS 代码。识别其中每一个"音效单元"——通常是一个 `playXxx()` 方法，
或一段独立的节点图构建逻辑（如 `initAmbient()` 中的每个声音）。对每个单元：

1. 提取节点：波形类型、频率、增益、滤波器参数
2. 提取连接：节点到节点、节点到 AudioParam（LFO 调制）
3. 提取自动化：`setValueAtTime` / `linearRampToValueAtTime` /
   `exponentialRampToValueAtTime` / `setTargetAtTime` 的时间与值
4. 提取 start / stop 时间
5. 计算渲染时长：最后一个节点的 stop 时间 + 0.05s 余量（除非是循环片段，见下）
6. 若为循环片段（环境音、持续音），按"循环规则"计算时长

**重要原则**：不要修改音色设计，只做参数提取。原代码里的
`exponentialRampToValueAtTime(0.001, ...)` 目标值保留 0.001，不要改成 0。

无从渲染的单元不要硬塞进 graph，按"无法渲染的情况"标 `skipped: true`。

### 第二步：渲染

```powershell
node scripts/render.js <manifest.json> --out ./output
```

脚本是确定性的解释器，把 manifest 逐条在 OfflineAudioContext 中重建并输出 WAV，
LLM 不需要再介入。有 `FAIL` 项就回看对应 item 的节点 id / 参数拼写。

### 第三步：自检并交付

```powershell
node scripts/validate.js <manifest.json> --out ./output
```

不通过就修 manifest 里的参数（时长、峰值、循环接缝），不要放宽容差。
交付时说明：生成了哪些文件、每条峰值、`loop=true` 的接缝差、
以及哪些 item 被 `skipped` 及原因。

## manifest.json 格式

见 `scripts/manifest.schema.json`。顶层结构：

```json
{
  "name": "project-name",
  "engine": "auto",          // auto | node-web-audio-api | web-audio-engine
  "items": [ { ... }, ... ]
}
```

每个 item 的关键字段：

| 字段 | 说明 |
|---|---|
| `name` | 逻辑名称，snake_case |
| `filename` | 输出文件名，如 `switch.wav` |
| `duration` | 渲染时长（秒） |
| `loop` | 是否为无缝循环片段 |
| `engine` | 可选，覆盖顶层 engine |
| `note` | 可选，给人类看的备注（LLM 可在此说明推断依据） |
| `graph` | 节点图描述 |

`graph` 支持：

- `nodes`：节点数组，每项 `{ id, type, ...params }`
  - `oscillator`: `wave`, `frequency`, `detune`
  - `gain`: `gain`
  - `biquadFilter`: `filterType`, `frequency`, `Q`, `gain`
  - `constantSource`: `offset`
- `connections`：连接数组
  - 连节点：`{ from: "osc1", to: "gain1" }`
  - 连 AudioParam：`{ from: "lfo", to: "osc1.frequency" }`
  - 连输出：`{ from: "gain1", to: "destination" }`
- `automation`：`{ node, param, events: [{ t, type, v, tc? }] }`
  - `type`: `setValueAtTime` / `linearRampToValueAtTime` /
    `exponentialRampToValueAtTime` / `setTargetAtTime`
- `starts` / `stops`：仅源节点（oscillator、constantSource）需要，
  `{ id, t }`

## 环境音 / 循环片段规则

- `loop=true` 时，`duration` 必须是**最低频成分周期的整数倍**；
  有 LFO 调制时，`duration` 必须是 **LFO 周期的整数倍**。
  - 例：68Hz 嗡鸣 → 1.0s（68 个整周期）
  - 例：1.65Hz LFO 调制 → 1.8182s（3 个 LFO 周期）
- 固定音量用 `setValueAtTime`，**不要用 ramp**，避免首尾包络不连续产生爆音。
- 循环片段的音量取"正常可听"值。原代码里常是 `0.0001` 的静音占位
  （因为实时播放时由 `updateAmbient` 动态调），需按上下文推断合理值
  （参考同类短音效的量级，通常在 0.02~0.05），并在 `note` 字段说明依据。
- 循环片段不渲染"由远及近"的分级版本——远近变化由使用方在引擎中
  通过音量控制实现。

## 无法渲染的情况

遇到 `AudioBufferSourceNode` / `AudioWorklet` / `ConvolverNode` /
`MediaElementAudioSourceNode` 时：

- 该条 item 标记 `skipped: true`
- 用 `reason` 字段说明原因
- 不要硬渲染出错误结果
- 在最终交付时向用户明示哪些音效没能生成

## 验收

1. `node scripts/render.js <manifest.json>` 生成所有 WAV 到 `output/`
2. `node scripts/validate.js <manifest.json>` 通过全部检查：
   - 时长与 manifest 一致（±1 帧）
   - 峰值 < 1.0（不削波）
   - 峰值 > 0.01（不是全静音）
   - `loop=true` 的文件首尾 1ms 的 RMS 差 < 阈值
3. 用 Audacity 或系统播放器抽检音色与原始实时播放一致
4. 拖入 Cocos Creator 能被识别为 AudioClip

## 扩展

- 新增音效类型（如 `delay`、`waveshaper`）时，扩展 `render.js` 的
  `buildNode()`，而不是改主渲染逻辑
- 若某个节点在某引擎上行为异常，给该 item 单独指定 `engine`
- 若整体偏好更新引擎，把顶层 `engine` 设为 `node-web-audio-api`
