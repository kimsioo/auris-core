// 可解释：把第一层声学特征和第二层情绪向量，翻成一句人话
//
// 用途：用户事后问「你刚才为什么只回了我一声」，
// 系统能拿这一轮真实的数值回答，而不是现编一个理由。
//
// 只读第一层和第二层，不碰第三层推理，也不调模型。

const SIGNALS = [
  { key: 'rateHigh', test: (f, v) => v.deviation.rate > 0.15, say: '语速比平时快' },
  { key: 'rateLow', test: (f, v) => v.deviation.rate < -0.15, say: '语速比平时慢' },
  { key: 'pauseFew', test: (f) => (f.pauseCount || 0) <= 1, say: '中间几乎没停' },
  { key: 'pauseLong', test: (f) => (f.pauseMax || 0) > 1.5, say: '中间停了一会儿' },
  { key: 'energyLow', test: (f, v) => v.deviation.energy < -0.15, say: '声音比平时轻' },
  { key: 'energyHigh', test: (f, v) => v.deviation.energy > 0.15, say: '声音比平时响' },
  { key: 'f0High', test: (f, v) => v.deviation.f0 > 0.1, say: '音调比平时高' },
  { key: 'f0Low', test: (f, v) => v.deviation.f0 < -0.1, say: '音调比平时低' },
  { key: 'shake', test: (f) => (f.f0Std || 0) > 40, say: '声音有点抖' },
  { key: 'flat', test: (f) => (f.energyStd || 0) < 0.02, say: '声音很平' }
];

const MAX_SIGNALS = 3;

const DIM_LABELS = {
  joy: '愉悦', sadness: '低落', anger: '愤怒', anxiety: '焦虑',
  tension: '紧张', fatigue: '疲惫', tenderness: '柔软',
  steadiness: '平稳', engagement: '投入', certainty: '确定',
  urgency: '紧迫', openness: '敞开'
};

function replyLength(text) {
  const n = String(text || '').replace(/\s/g, '').length;
  if (n === 0) return { label: '没回', action: '这一轮没有回话' };
  if (n <= 6) return { label: '很短', action: '所以我只回了一声' };
  if (n <= 30) return { label: '短', action: '所以我只回了短短一句' };
  return { label: '长', action: '所以我回了一整段' };
}

function topDimensions(vector, n = 2) {
  if (!vector || !vector.scores) return [];
  return Object.entries(vector.scores)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([name, value]) => ({ name, label: DIM_LABELS[name] || name, value }));
}

/**
 * 给这一轮的回话一个能说出口的理由。
 * 输入：第一层特征、第二层向量、这一轮实际回了什么。
 */
function explain({ features, vector, reply } = {}) {
  const len = replyLength(reply);

  if (!features || !vector) {
    return {
      why: '这一轮没有声音，只有文字，只能按内容判断，' + len.action + '。',
      signals: [],
      replyLength: len.label,
      top: [],
      basis: null
    };
  }

  const hits = [];
  for (const s of SIGNALS) {
    if (hits.length >= MAX_SIGNALS) break;
    try {
      if (s.test(features, vector)) hits.push(s.say);
    } catch (e) {
      // 单个信号算不出来就跳过，不让整条解释挂掉
    }
  }

  const why = hits.length === 0
    ? '这一轮没听出明显偏离，就按平常的节奏' + len.action.replace('所以', '') + '。'
    : '你刚才' + hits.join('、') + '，' + len.action + '。';

  return {
    why,
    signals: hits,
    replyLength: len.label,
    top: topDimensions(vector),
    basis: {
      deviation: vector.deviation,
      scores: vector.scores
    }
  };
}

module.exports = { explain, SIGNALS, DIM_LABELS };
