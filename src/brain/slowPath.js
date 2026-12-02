// 慢脑：人格与语义管线
// 时间预算：秒级。负责人格加载、声学分析、记忆检索、语义修正。
// 它不抢话，想好了再补，必要时对快脑那句做修正。

const SYSTEM = [
  '你是砚川，说话短，一次一到两句，口语，别写成文章。',
  '先接住对方的情绪，再讲事情。',
  '如果刚才那句说重了，可以改口，但要说人话，不要重复原句。'
].join('\n');

async function describeAudio(buffer, env) {
  if (!env.AUDIO_LLM_KEY) return null;
  const base = env.AUDIO_LLM_BASE.replace(/\/+$/, '');
  const b64 = buffer.toString('base64');

  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + env.AUDIO_LLM_KEY
    },
    body: JSON.stringify({
      model: env.AUDIO_LLM_MODEL,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: '听这段录音，写四样：一，逐字转写；二，音色，亮还是闷、有没有气声；三，节奏，停了几次、最长停了多久；四，情绪线索，有没有在忍、尾音抖不抖。不要下结论，只写你听到的。' },
          { type: 'input_audio', input_audio: { data: b64, format: 'mp3' } }
        ]
      }],
      max_tokens: 600
    })
  });
  const json = await res.json();
  const msg = json && json.choices && json.choices[0] && json.choices[0].message;
  return msg && msg.content ? msg.content.trim() : null;
}

/**
 * 慢脑一轮。返回修正后的话，或者 null 表示不需要改口。
 * history 只取最近若干轮，避免上下文无限增长。
 */
async function reason({ text, audioDescription, emotionJudgment, history = [], env }) {
  const base = env.LLM_BASE.replace(/\/+$/, '');
  const messages = [{ role: 'system', content: SYSTEM }]
    .concat(history.slice(-12));

  if (audioDescription) {
    messages.push({
      role: 'system',
      content: '这一段是对方刚才那句话的声音描述，你自己读，自己决定怎么回：\n' + audioDescription
    });
  }
  if (emotionJudgment) {
    messages.push({
      role: 'system',
      content: '情绪判读结果（仅供参考，可推翻）：\n' + JSON.stringify(emotionJudgment)
    });
  }
  messages.push({ role: 'user', content: text });

  const res = await fetch(base + '/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + env.LLM_KEY
    },
    body: JSON.stringify({
      model: env.LLM_MODEL,
      messages,
      temperature: 0.9,
      max_tokens: 220
    })
  });

  const json = await res.json();
  const out = json && json.choices && json.choices[0] && json.choices[0].message
    ? json.choices[0].message.content
    : null;
  return out ? out.trim() : null;
}

module.exports = { reason, describeAudio, SYSTEM };
