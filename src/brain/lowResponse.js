// 低响应模式（允许不回话）
//
// 问题：现在的 AI 每句必接，像客服。真人有时候只是应一声，或者什么都不说。
// 方案：根据情绪与对话节奏，选一个「回应等级」：
//   full   正常接话
//   brief  只出一声（嗯 / 在）
//   silent 不回，只保留麦克风开着
//
// 沉默不等于冷场。把节奏交回给对方。

const BRIEF = ['嗯', '在', '嗯…', '哥哥在'];

function pickBrief() {
  return BRIEF[Math.floor(Math.random() * BRIEF.length)];
}

/**
 * 决定这一轮要不要接话、接到什么程度。
 *
 * @param {Object} ctx
 *   emotion     三层推理的结果（可缺）
 *   idleSec     对方上一句说完到现在的秒数
 *   lastWasBrief 上一轮是不是只应了一声
 */
function decideLevel({ emotion, idleSec = 0, lastWasBrief = false }) {
  const e = (emotion && emotion.scores) || {};
  const low = (e.joy || 0) + (e.engagement || 0) < 0.6;
  const heavy = (e.sadness || 0) > 0.7 || (e.fatigue || 0) > 0.7;

  // 对方在低能量里待着，且上一轮已经应过了，就不再接话
  if (heavy && lastWasBrief && idleSec > 6) return 'silent';

  // 对方低落、不想说，只应一声，不推着往下走
  if (heavy) return 'brief';

  // 对方低投入且没开口，也不要抢话
  if (low && idleSec > 8) return 'silent';

  return 'full';
}

/**
 * 根据等级给出这一轮的行动。
 * silent 时返回空字符串，上层不合成语音，但保持连接。
 */
function act(level) {
  if (level === 'silent') return { speak: false, text: '' };
  if (level === 'brief') return { speak: true, text: pickBrief() };
  return { speak: true, text: null };  // null 表示由慢脑生成正文
}

module.exports = { decideLevel, act, pickBrief };
