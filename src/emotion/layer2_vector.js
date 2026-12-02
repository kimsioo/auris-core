// 第二层：连续情绪向量
// 输入低层特征，输出多维 0-1 连续值，允许并发高值。
// 维度不写死，这里给一套默认七维，可自行扩展。

const DEFAULT_DIMENSIONS = [
  'joy',      // 愉悦
  'sadness',  // 低落
  'anger',    // 愤怒
  'anxiety',  // 焦虑
  'tension',  // 紧张
  'fatigue',  // 疲惫
  'tenderness'// 柔软
];

/**
 * 把低层特征映射成一组连续分值。
 *
 * 注意：这里给的是与个人基线比对后的偏离度，不是绝对值。
 * 同一个基频值，对不同人意义完全不同，所以必须先有 baseline。
 */
function vectorize(features, baseline, dimensions = DEFAULT_DIMENSIONS) {
  if (!features) return null;

  const base = baseline || {
    f0Mean: features.f0Mean,
    energyMean: features.energyMean,
    zcrMean: features.zcrMean
  };

  // 偏离度：以基线为 0，正负分别代表高于/低于常态
  const dF0 = base.f0Mean ? (features.f0Mean - base.f0Mean) / base.f0Mean : 0;
  const dEnergy = base.energyMean ? (features.energyMean - base.energyMean) / base.energyMean : 0;
  const dRate = base.zcrMean ? (features.zcrMean - base.zcrMean) / base.zcrMean : 0;

  const clamp = (v) => Math.max(0, Math.min(1, v));

  const scores = {
    joy: clamp(0.5 + dF0 * 1.2 + dEnergy * 0.8),
    sadness: clamp(0.5 - dF0 * 1.0 - dEnergy * 0.9),
    anger: clamp(0.5 + dEnergy * 1.1 + dRate * 0.7),
    anxiety: clamp(0.5 + dRate * 0.9 + (features.f0Std > 40 ? 0.15 : 0)),
    tension: clamp(0.5 + features.energyStd * 4),
    fatigue: clamp(0.5 - dEnergy * 1.0 - dRate * 0.5 + (features.pauseMax > 1.5 ? 0.2 : 0)),
    tenderness: clamp(0.5 + dF0 * 0.6 - dEnergy * 0.5)
  };

  const result = {};
  for (const d of dimensions) result[d] = Number((scores[d] || 0).toFixed(2));

  return {
    scores: result,
    deviation: {
      f0: Number(dF0.toFixed(3)),
      energy: Number(dEnergy.toFixed(3)),
      rate: Number(dRate.toFixed(3))
    }
  };
}

/**
 * 用一段常态录音建立个人基线。
 * 建议采集该用户平静说话时的若干段样本，取中位数。
 */
function buildBaseline(sampleFeatures) {
  const valid = sampleFeatures.filter(Boolean);
  if (!valid.length) return null;
  const median = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  };
  return {
    f0Mean: median(valid.map((f) => f.f0Mean)),
    energyMean: median(valid.map((f) => f.energyMean)),
    zcrMean: median(valid.map((f) => f.zcrMean))
  };
}

module.exports = { vectorize, buildBaseline, DEFAULT_DIMENSIONS };
