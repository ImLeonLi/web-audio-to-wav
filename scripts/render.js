#!/usr/bin/env node
/**
 * 通用 Web Audio → WAV 离线渲染器
 * 用法: node render.js <manifest.json> [--out ./output]
 *
 * 依赖（二选一即可，优先 node-web-audio-api，fallback web-audio-engine）：
 *   npm i node-web-audio-api
 *   npm i web-audio-engine
 */
'use strict';

const fs = require('fs');
const path = require('path');

// ---- 引擎加载 -----------------------------------------------------------

function loadEngine(name) {
  // name = 'node-web-audio-api' | 'web-audio-engine' | 'auto'
  if (name === 'node-web-audio-api' || name === 'auto') {
    try {
      const mod = require('node-web-audio-api');
      if (mod && mod.OfflineAudioContext) {
        return { ctx: mod.OfflineAudioContext, source: 'node-web-audio-api' };
      }
    } catch (_) { /* fall through */ }
    if (name === 'node-web-audio-api') {
      throw new Error('指定了 node-web-audio-api 但未安装');
    }
  }
  const mod = require('web-audio-engine');
  if (!mod || !mod.OfflineAudioContext) {
    throw new Error('web-audio-engine 不可用且未安装 node-web-audio-api');
  }
  return { ctx: mod.OfflineAudioContext, source: 'web-audio-engine' };
}

// ---- 节点构造 -----------------------------------------------------------

function buildNode(ctx, desc) {
  switch (desc.type) {
    case 'oscillator': {
      const n = ctx.createOscillator();
      n.type = desc.wave || 'sine';
      if (desc.frequency != null) n.frequency.value = desc.frequency;
      if (desc.detune != null) n.detune.value = desc.detune;
      return n;
    }
    case 'gain': {
      const n = ctx.createGain();
      n.gain.value = desc.gain != null ? desc.gain : 1;
      return n;
    }
    case 'biquadFilter': {
      const n = ctx.createBiquadFilter();
      n.type = desc.filterType || 'lowpass';
      if (desc.frequency != null) n.frequency.value = desc.frequency;
      if (desc.Q != null) n.Q.value = desc.Q;
      if (desc.gain != null) n.gain.value = desc.gain;
      return n;
    }
    case 'constantSource': {
      const n = ctx.createConstantSource();
      if (desc.offset != null) n.offset.value = desc.offset;
      return n;
    }
    default:
      throw new Error(`未知节点类型: ${desc.type}`);
  }
}

function connect(fromNode, toSpec, nodes, ctx) {
  if (toSpec === 'destination') {
    fromNode.connect(ctx.destination);
    return;
  }
  if (toSpec.includes('.')) {
    const [nodeId, paramName] = toSpec.split('.');
    const target = nodes[nodeId];
    if (!target) throw new Error(`连接目标不存在: ${nodeId}`);
    const param = target[paramName];
    if (!param) throw new Error(`AudioParam 不存在: ${nodeId}.${paramName}`);
    fromNode.connect(param);
  } else {
    const target = nodes[toSpec];
    if (!target) throw new Error(`连接目标不存在: ${toSpec}`);
    fromNode.connect(target);
  }
}

function applyAutomation(node, paramName, events) {
  const param = node[paramName];
  if (!param) throw new Error(`AudioParam 不存在: ${paramName}`);
  // 按时间排序，防止 manifest 书写顺序影响
  const sorted = [...events].sort((a, b) => a.t - b.t);
  for (const e of sorted) {
    switch (e.type) {
      case 'setValueAtTime':
        param.setValueAtTime(e.v, e.t); break;
      case 'linearRampToValueAtTime':
        param.linearRampToValueAtTime(e.v, e.t); break;
      case 'exponentialRampToValueAtTime':
        param.exponentialRampToValueAtTime(e.v, e.t); break;
      case 'setTargetAtTime':
        if (e.tc == null) throw new Error(`setTargetAtTime 缺 tc: ${paramName}@${e.t}`);
        param.setTargetAtTime(e.v, e.t, e.tc); break;
      default:
        throw new Error(`未知自动化事件: ${e.type}`);
    }
  }
}

// ---- WAV 编码 -----------------------------------------------------------

function audioBufferToWav(buffer) {
  const numCh = buffer.numberOfChannels;
  const sr = buffer.sampleRate;
  const numFrames = buffer.length;
  const bytesPerSample = 2;
  const blockAlign = numCh * bytesPerSample;
  const dataSize = numFrames * blockAlign;
  const totalSize = 44 + dataSize;
  const ab = new ArrayBuffer(totalSize);
  const view = new DataView(ab);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);                 // PCM
  view.setUint16(22, numCh, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * blockAlign, true);   // byteRate
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);                // bitsPerSample
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let c = 0; c < numCh; c++) channels.push(buffer.getChannelData(c));

  let off = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numCh; c++) {
      let s = channels[c][i];
      if (s > 1) s = 1; else if (s < -1) s = -1;
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      off += 2;
    }
  }
  return Buffer.from(ab);
}

// ---- 单条渲染 -----------------------------------------------------------

async function renderOne(item, engineName, sampleRate) {
  const { ctx: Ctor, source } = loadEngine(item.engine || engineName);
  const length = Math.max(1, Math.ceil(item.duration * sampleRate));
  const ctx = new Ctor(2, length, sampleRate);

  const nodes = {};
  for (const d of item.graph.nodes) nodes[d.id] = buildNode(ctx, d);
  for (const c of item.graph.connections) {
    connect(nodes[c.from], c.to, nodes, ctx);
  }
  for (const a of item.graph.automation || []) {
    applyAutomation(nodes[a.node], a.param, a.events);
  }
  // 启动源节点
  for (const s of item.graph.starts || []) {
    nodes[s.id].start(s.t != null ? s.t : 0);
  }
  // 停止源节点；未声明 stop 的源节点在 duration 处停止
  const stopMap = new Map((item.graph.stops || []).map(s => [s.id, s.t]));
  for (const s of item.graph.starts || []) {
    const node = nodes[s.id];
    if (typeof node.stop === 'function') {
      const t = stopMap.has(s.id) ? stopMap.get(s.id) : item.duration;
      node.stop(t);
    }
  }

  const buf = await ctx.startRendering();
  return { buffer: buf, engine: source };
}

// ---- 主流程 -------------------------------------------------------------

async function main() {
  const argv = process.argv.slice(2);
  if (!argv.length) {
    console.error('用法: node render.js <manifest.json> [--out ./output]');
    process.exit(1);
  }
  const manifestPath = path.resolve(argv[0]);
  let outDir = './output';
  const outIdx = argv.indexOf('--out');
  if (outIdx >= 0 && argv[outIdx + 1]) outDir = argv[outIdx + 1];
  outDir = path.resolve(outDir);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const engineName = manifest.engine || 'auto';
  const sampleRate = manifest.sampleRate || 44100;

  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });

  const items = manifest.items || [];
  let ok = 0, skip = 0, fail = 0;
  const t0 = Date.now();

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const tag = `[${i + 1}/${items.length}]`;
    if (it.skipped) {
      console.log(`${tag} SKIP ${it.filename} (${it.reason || 'unsupported'})`);
      skip++; continue;
    }
    const start = Date.now();
    try {
      const { buffer, engine } = await renderOne(it, engineName, sampleRate);
      const wav = audioBufferToWav(buffer);
      const outPath = path.join(outDir, it.filename);
      fs.writeFileSync(outPath, wav);
      const ms = Date.now() - start;
      console.log(`${tag} OK   ${it.filename} (${ms}ms, ${engine})`);
      ok++;
    } catch (err) {
      console.error(`${tag} FAIL ${it.filename}: ${err.message}`);
      fail++;
    }
  }

  const total = Date.now() - t0;
  console.log(`\nDone in ${total}ms — ok=${ok} skipped=${skip} failed=${fail}`);
  console.log(`Output: ${outDir}`);
  if (fail > 0) process.exit(2);
}

main().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
