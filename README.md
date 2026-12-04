# web-audio-to-wav

**English** | [简体中文](#简体中文)

A general-purpose tool that renders Web Audio API synthesized sound effects offline to WAV files.

## Install

```bash
npm install
```

Dependencies:

- `web-audio-engine`: pure JS implementation, zero build dependencies, used as fallback
- `node-web-audio-api`: Rust bindings, closer to browser behavior, used as the preferred engine
  (if it fails to install, keep only `web-audio-engine` and set the top-level `engine` to `web-audio-engine` in the manifest)

## Usage

```bash
# 1. First let an LLM turn the original JS code into a manifest (see SKILL.md)
#    A complete example manifest is already at examples/sound-engine.manifest.json

# 2. Render
node scripts/render.js examples/sound-engine.manifest.json

# 3. Self-check
node scripts/validate.js examples/sound-engine.manifest.json
```

Output goes to `./output/` by default; override it with `--out <dir>`:

```bash
node scripts/render.js examples/sound-engine.manifest.json --out ./dist
```

## Layout

- `SKILL.md`: working instructions for the LLM
- `scripts/render.js`: generic renderer (manifest in, WAV out)
- `scripts/validate.js`: post-render self-check
- `scripts/manifest.schema.json`: JSON Schema for the manifest
- `examples/sound-engine.manifest.json`: full UrbanPulse example (18 sound effects)

---

## 简体中文

[English](#web-audio-to-wav) | **简体中文**

把 Web Audio API 实时合成音效离线渲染为 WAV 文件的通用工具。

## 安装

```bash
npm install
```

依赖说明：

- `web-audio-engine`：纯 JS 实现，零编译依赖，作为 fallback
- `node-web-audio-api`：Rust 绑定，更贴近浏览器行为，作为首选
  （若安装失败可只保留 web-audio-engine，并在 manifest 顶层把 `engine` 设为 `web-audio-engine`）

## 使用

```bash
# 1. 先用 LLM 从原始 JS 代码产出 manifest（见 SKILL.md）
#    示例 manifest 已在 examples/sound-engine.manifest.json

# 2. 渲染
node scripts/render.js examples/sound-engine.manifest.json

# 3. 自检
node scripts/validate.js examples/sound-engine.manifest.json
```

输出目录默认为 `./output/`，可用 `--out <dir>` 覆盖：

```bash
node scripts/render.js examples/sound-engine.manifest.json --out ./dist
```

## 目录

- `SKILL.md`：给 LLM 的工作指引
- `scripts/render.js`：通用渲染器（只认 manifest）
- `scripts/validate.js`：渲染后自检
- `scripts/manifest.schema.json`：manifest 的 JSON Schema
- `examples/sound-engine.manifest.json`：UrbanPulse 音效的完整示例（18 个音效）
