// 第三层：个体化推理
// 输入四路：低层特征、情绪向量、文本、个人基线，交给推理模型给最终判断。
//
// 关键约束：模型输出必须是可以回溯的，所以这里同时把输入原样带回去。

async function infer({ features, vector, text, baseline, env }) {
  const base = env.LLM_BASE.replace(/\/+$/, '');
  const system = [
    '你是一个情绪判读模块。你只做一件事：根据给出的证据，判断这个人此刻的情绪状态。',
    '规则：',
    '1. 情绪可以并存。不要强行归为一个。',
    '2. 只能使用给出的证据，不要编造。',
    '3. 输出 JSON，不要解释。'
  ].join('\n');

  const user = JSON.stringify({
    acoustic_features: features,
    emotion_vector: vector ? vector.scores : null,
    deviation_from_baseline: vector ? vector.deviation : null,
    personal_baseline: baseline,
    transcript: text
  }, null, 2);

  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + env.LLM_KEY
    },
    body: JSON.stringify({
      model: env.LLM_MODEL,
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user }
      ],
      temperature: 0.2,
      response_format: { type: 'json_object' }
    })
  });

  const json = await res.json();
  const raw = json && json.choices && json.choices[0] && json.choices[0].message
    ? json.choices[0].message.content
    : '';

  let parsed = null;
  try { parsed = JSON.parse(raw); } catch (e) { /* 保持 null，上层据此降级 */ }

  // 原始证据一并带回，供回溯
  return {
    judgment: parsed,
    evidence: { features, vector, text },
    degraded: parsed === null
  };
}

module.exports = { infer };
