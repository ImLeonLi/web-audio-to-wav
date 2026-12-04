#!/usr/bin/env node
/**
 * 渲染后自检：
 *  - WAV 时长与 manifest.duration 一致（±1 帧）
 *  - 峰值 < 1.0（不削波）
 *  - 峰值 > 0.01（不是全静音）
 *  - loop=true 的文件首尾 1ms 的 RMS 差 < 阈值
 *
 * 用法: node validate.js <manifest.json> [--out ./output]
 */
'use strict';

const fs = require('fs');
const path = require('path');

function parseWav(buf) {
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('不是有效的 WAV 文件');
  }
  let offset = 12;
  let fmt = null, data = null;
  while (offset < buf.length) {
    const id = buf.toString('ascii', offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    if (id === 'fmt ') {
      fmt = {
        channels: buf.readUInt16LE(offset + 10),
        sampleRate: buf.readUInt32LE(offset + 12),
        bitsPerSample: buf.readUInt16LE(offset + 22)
      };
    } else if (id === 'data') {
      data = { start: offset + 8, size };
    }
    offset += 8 + size + (size % 2);
  }
  if (!fmt || !data) throw new Error('缺少 fmt 或 data chunk');
  return {
    ...fmt,
    numSamples: data.size / (fmt.channels * (fmt.bitsPerSample / 8)),
    readSample(ch, i) {
      const off = data.start + (i * fmt.channels + ch) * (fmt.bitsPerSample / 8);
      const v = buf.readInt16LE(off);
      return v / 0x8000;
    }
  };
}

function analyze(wav) {
  let peak = 0, sumSq = 0, n = 0;
  for (let ch = 0; ch < wav.channels; ch++) {
    for (let i = 0; i < wav.numSamples; i++) {
      const v = wav.readSample(ch, i);
      const a = Math.abs(v);
      if (a > peak) peak = a;
      sumSq += v * v; n++;
    }
  }
  const rms = Math.sqrt(sumSq / Math.max(1, n));
  // 循环接缝：首尾各 1ms 的 RMS 差
  const win = Math.min(Math.ceil(wav.sampleRate * 0.001), Math.floor(wav.numSamples / 4));
  let headSq = 0, tailSq = 0;
  for (let ch = 0; ch < wav.channels; ch++) {
    for (let i = 0; i < win; i++) {
      headSq += wav.readSample(ch, i) ** 2;
      tailSq += wav.readSample(ch, wav.numSamples - 1 - i) ** 2;
    }
  }
  const headRms = Math.sqrt(headSq / (win * wav.channels));
  const tailRms = Math.sqrt(tailSq / (win * wav.channels));
  return { peak, rms, headRms, tailRms, seamDelta: Math.abs(headRms - tailRms) };
}

function main() {
  const argv = process.argv.slice(2);
  if (!argv.length) {
    console.error('用法: node validate.js <manifest.json> [--out ./output]');
    process.exit(1);
  }
  const manifestPath = path.resolve(argv[0]);
  let outDir = './output';
  const outIdx = argv.indexOf('--out');
  if (outIdx >= 0 && argv[outIdx + 1]) outDir = argv[outIdx + 1];
  outDir = path.resolve(outDir);

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const items = manifest.items || [];
  const report = { passed: [], failed: [], skipped: [] };

  for (const it of items) {
    if (it.skipped) { report.skipped.push(it.filename); continue; }
    const fp = path.join(outDir, it.filename);
    if (!fs.existsSync(fp)) {
      report.failed.push({ file: it.filename, reason: 'missing' });
      continue;
    }
    try {
      const wav = parseWav(fs.readFileSync(fp));
      const s = analyze(wav);
      const problems = [];
      const expectedSamples = Math.ceil(it.duration * wav.sampleRate);
      if (Math.abs(wav.numSamples - expectedSamples) > 1) {
        problems.push(`duration mismatch (got ${wav.numSamples}, expect ${expectedSamples})`);
      }
      if (s.peak >= 1.0) problems.push(`clipping (peak=${s.peak.toFixed(3)})`);
      if (s.peak < 0.01) problems.push(`too quiet (peak=${s.peak.toFixed(4)})`);
      if (it.loop && s.seamDelta > 0.02) {
        problems.push(`loop seam discontinuity (ΔRMS=${s.seamDelta.toFixed(4)})`);
      }
      if (problems.length) {
        report.failed.push({ file: it.filename, reason: problems.join('; '), stats: s });
      } else {
        report.passed.push({ file: it.filename, peak: s.peak, seamDelta: it.loop ? s.seamDelta : null });
      }
    } catch (err) {
      report.failed.push({ file: it.filename, reason: err.message });
    }
  }

  console.log(`\n=== Validation Report ===`);
  console.log(`PASSED: ${report.passed.length}`);
  for (const p of report.passed) {
    const seam = p.seamDelta != null ? `, seamΔ=${p.seamDelta.toFixed(4)}` : '';
    console.log(`  ✓ ${p.file}  (peak=${p.peak.toFixed(3)}${seam})`);
  }
  if (report.failed.length) {
    console.log(`FAILED: ${report.failed.length}`);
    for (const f of report.failed) console.log(`  ✗ ${f.file}: ${f.reason}`);
  }
  if (report.skipped.length) {
    console.log(`SKIPPED: ${report.skipped.length} (${report.skipped.join(', ')})`);
  }
  process.exit(report.failed.length ? 2 : 0);
}

main();
