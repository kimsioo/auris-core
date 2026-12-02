// 记忆按情绪峰值切片
//
// 问题：整段通话全量写入记忆，记忆被废话淹没，关键信息被埋。
// 方案：实时记录每句的音高与停顿，提取「音高突升」「停顿骤长」的片段作为峰值，
//       通话结束只将峰值前后若干句写入长期记忆，其余丢弃。

/**
 * 从一轮轮的记录里挑出情绪峰值。
 *
 * @param {Array} turns 每轮的结构：
 *   { text, at, features: { f0Mean, energyMean, pauseMax, energyStd } }
 * @param {Object} baseline 个人基线（可缺）
 * @param {Object} opts 阈值配置
 * @returns {Array} 峰值片段（含前后上下文）
 */
function slicePeaks(turns, baseline, opts = {}) {
  const window = opts.window || 2;              // 峰值前后各带几句
  const f0Jump = opts.f0Jump || 0.35;           // 基频偏离基线超过 35% 算突升
  const pauseLong = opts.pauseLong || 1.5;      // 停顿超过 1.5 秒算骤长
  const energySpike = opts.energySpike || 2.0;  // 能量标准差超过 2 倍基线算波动

  if (!turns || !turns.length) return [];

  const peaks = [];

  for (let i = 0; i < turns.length; i++) {
    const t = turns[i];
    const f = t.features;
    if (!f) continue;

    const reasons = [];

    if (baseline && baseline.f0Mean && f.f0Mean) {
      const dev = Math.abs(f.f0Mean - baseline.f0Mean) / baseline.f0Mean;
      if (dev >= f0Jump) reasons.push('f0_jump:' + dev.toFixed(2));
    }

    if (f.pauseMax && f.pauseMax >= pauseLong) {
      reasons.push('pause_long:' + f.pauseMax.toFixed(1));
    }

    if (baseline && baseline.energyMean && f.energyStd) {
      const ratio = f.energyStd / (baseline.energyMean || 1);
      if (ratio >= energySpike) reasons.push('energy_spike:' + ratio.toFixed(2));
    }

    if (reasons.length) {
      peaks.push({ index: i, reasons });
    }
  }

  if (!peaks.length) return [];

  // 把相邻峰值合并成一个片段，并向前后扩展上下文
  const segments = [];
  for (const p of peaks) {
    const start = Math.max(0, p.index - window);
    const end = Math.min(turns.length - 1, p.index + window);
    const last = segments[segments.length - 1];
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end);
      last.reasons.push.apply(last.reasons, p.reasons);
    } else {
      segments.push({ start, end, reasons: p.reasons.slice() });
    }
  }

  // 输出可直接写入长期记忆的片段
  return segments.map((seg) => ({
    from: turns[seg.start].at || null,
    to: turns[seg.end].at || null,
    reasons: seg.reasons,
    text: turns.slice(seg.start, seg.end + 1).map((t) => t.text).filter(Boolean).join('\n')
  }));
}

/**
 * 从一轮音频直接算特征并入参，方便上层直接调用。
 */
function collectTurn(turns, { text, at, features }) {
  turns.push({ text, at: at || new Date().toISOString(), features });
  return turns;
}

module.exports = { slicePeaks, collectTurn };
