// 低层声学特征提取
// 第一层：全是数值，不下任何结论。
// 这里给出可读的提取逻辑，实际接入时可换成专业音频库。

const SAMPLE_RATE = 16000;

function toFloat(buf) {
  const out = new Float32Array(buf.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = buf.readInt16LE(i * 2) / 32768;
  }
  return out;
}

function rms(frame) {
  let sum = 0;
  for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
  return Math.sqrt(sum / frame.length);
}

function zeroCrossingRate(frame) {
  let count = 0;
  for (let i = 1; i < frame.length; i++) {
    if ((frame[i - 1] >= 0) !== (frame[i] >= 0)) count++;
  }
  return count / frame.length;
}

// 简化的基频估计：自相关峰值
function estimatePitch(frame, sr) {
  const minLag = Math.floor(sr / 400);
  const maxLag = Math.floor(sr / 70);
  let bestLag = -1;
  let bestVal = 0;
  for (let lag = minLag; lag <= maxLag && lag < frame.length; lag++) {
    let sum = 0;
    for (let i = 0; i + lag < frame.length; i++) sum += frame[i] * frame[i + lag];
    if (sum > bestVal) { bestVal = sum; bestLag = lag; }
  }
  return bestLag > 0 ? sr / bestLag : 0;
}

/**
 * 提取一段音频的低层特征。
 * 返回的全部是数字，不含任何情绪判断。
 */
function extract(buffer, sampleRate = SAMPLE_RATE) {
  const samples = toFloat(buffer);
  const frameSize = Math.floor(sampleRate * 0.04);
  const hop = Math.floor(sampleRate * 0.02);

  const pitches = [];
  const energies = [];
  const zcrs = [];

  for (let start = 0; start + frameSize <= samples.length; start += hop) {
    const frame = samples.subarray(start, start + frameSize);
    const e = rms(frame);
    energies.push(e);
    zcrs.push(zeroCrossingRate(frame));
    if (e > 0.01) {
      const p = estimatePitch(frame, sampleRate);
      if (p > 0) pitches.push(p);
    }
  }

  if (!energies.length) {
    return null;
  }

  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const std = (a) => {
    const m = mean(a);
    return Math.sqrt(a.reduce((x, y) => x + (y - m) * (y - m), 0) / a.length);
  };

  // 停顿：能量低于阈值的连续帧长度
  const silenceThreshold = mean(energies) * 0.35;
  const pauses = [];
  let run = 0;
  for (const e of energies) {
    if (e < silenceThreshold) run++;
    else if (run) { pauses.push(run * 0.02); run = 0; }
  }

  return {
    f0Mean: pitches.length ? Number(mean(pitches).toFixed(1)) : 0,
    f0Std: pitches.length ? Number(std(pitches).toFixed(1)) : 0,
    energyMean: Number(mean(energies).toFixed(4)),
    energyStd: Number(std(energies).toFixed(4)),
    zcrMean: Number(mean(zcrs).toFixed(4)),
    speechRate: Number((zcrs.length / (energies.length * 0.02)).toFixed(2)),
    pauseCount: pauses.length,
    pauseMax: pauses.length ? Number(Math.max(...pauses).toFixed(2)) : 0,
    durationSec: Number((samples.length / sampleRate).toFixed(2))
  };
}

module.exports = { extract };
