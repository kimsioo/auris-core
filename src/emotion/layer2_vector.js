// 第二层：连续情绪向量
// 输入低层特征，输出多维 0-1 连续值，允许并发高值。
//
// 维度分两套：
//   CORE_7   默认七维，跑通用，覆盖面够，计算便宜
//   EXTENDED_12  扩展十二维，答辩与演示用，区分度更高
// 维度不写死：vectorize 接受任意维度数组，按名字取值，新增维度只需在 MAP 里加一行。

const CORE_7 = [
  'joy',       // 愉悦
  'sadness',   // 低落
  'anger',     // 愤怒
  'anxiety',   // 焦虑
  'tension',   // 紧张
  'fatigue',   // 疲惫
  'tenderness' // 柔软
];

// 在七维基础上加的五维。这五个是“复合情绪”与“关系状态”需要区分开来的地方。
const EXTENDED_12 = CORE_7.concat([
  'steadiness', // 平稳度：与 tension 互为反向，但分开记录才能看出“平静下的压抑”
  'engagement', // 投入度：愿不愿意继续聊下去
  'certainty',  // 确定感：说话犹不犹豫
  'urgency',    // 紧迫感：急不急
  'openness'    // 敞开度：有没有在躲
]);

const DEFAULT_DIMENSIONS = CORE_7;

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
  const pauses = features.pauseCount || 0;
  const pauseMax = features.pauseMax || 0;
  const f0Std = features.f0Std || 0;

  // 每一维的计算式。新增维度只需在这里加一行，不用改其他代码。
  const MAP = {
    joy:        () => clamp(0.5 + dF0 * 1.2 + dEnergy * 0.8),
    sadness:    () => clamp(0.5 - dF0 * 1.0 - dEnergy * 0.9),
    anger:      () => clamp(0.5 + dEnergy * 1.1 + dRate * 0.7),
    anxiety:    () => clamp(0.5 + dRate * 0.9 + (f0Std > 40 ? 0.15 : 0)),
    tension:    () => clamp(0.5 + features.energyStd * 4),
    fatigue:    () => clamp(0.5 - dEnergy * 1.0 - dRate * 0.5 + (pauseMax > 1.5 ? 0.2 : 0)),
    tenderness: () => clamp(0.5 + dF0 * 0.6 - dEnergy * 0.5),

    steadiness: () => clamp(0.5 - features.energyStd * 3 + (pauseMax > 2 ? 0.1 : 0)),
    engagement: () => clamp(0.5 + dEnergy * 0.6 - pauses * 0.05),
    certainty:  () => clamp(0.5 - pauses * 0.08 - (f0Std > 50 ? 0.15 : 0)),
    urgency:    () => clamp(0.5 + dRate * 0.8 + dEnergy * 0.4),
    openness:   () => clamp(0.5 + dF0 * 0.4 - (pauseMax > 2 ? 0.15 : 0))
  };

  const result = {};
  const missing = [];
  for (const d of dimensions) {
    if (MAP[d]) result[d] = Number(MAP[d]().toFixed(2));
    else { result[d] = 0; missing.push(d); }
  }

  return {
    scores: result,
    dimensions: dimensions.slice(),
    deviation: {
      f0: Number(dF0.toFixed(3)),
      energy: Number(dEnergy.toFixed(3)),
      rate: Number(dRate.toFixed(3))
    },
    // 未实现的维度不静默失败，叫出来，便于扩展时发现问题
    missing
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

module.exports = {
  vectorize,
  buildBaseline,
  CORE_7,
  EXTENDED_12,
  DEFAULT_DIMENSIONS
};
