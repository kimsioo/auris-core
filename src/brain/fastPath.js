// 快脑：实时响应管线
// 时间预算：毫秒级。负责端点检测后的转写、轻量情绪判别、垫音应答、流式 TTS。
// 它不等慢脑，先出声。

const PADS = ['嗯？', '怎么啦', '哥哥在', '哎，听着呢', '怎么了'];

function pickPad() {
  return PADS[Math.floor(Math.random() * PADS.length)];
}

async function transcribe(buffer, env) {
  const base = env.STT_BASE.replace(/\/+$/, '');
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: 'audio/mpeg' }), 'turn.mp3');
  form.append('model', env.STT_MODEL);

  const res = await fetch(base + '/audio/transcriptions', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + env.STT_KEY },
    body: form
  });
  const json = await res.json();
  return String((json && json.text) || '').trim();
}

async function synthesize(text, env) {
  const base = env.TTS_BASE.replace(/\/+$/, '');
  const res = await fetch(base + '/t2a_v2', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + env.TTS_KEY
    },
    body: JSON.stringify({
      model: env.TTS_MODEL,
      text,
      stream: false,
      voice_setting: { voice_id: env.TTS_VOICE }
    })
  });
  const json = await res.json();
  const hex = json && json.data && json.data.audio;
  return hex ? Buffer.from(hex, 'hex') : null;
}

/**
 * 快脑一轮：先给一声垫音，不等慢脑。
 * 垫音只在对方情绪明显不稳时才发，避免变成机械应答。
 */
async function respond({ text, emotionVector, env }) {
  const unstable = emotionVector && (
    (emotionVector.scores.sadness || 0) > 0.65 ||
    (emotionVector.scores.anger || 0) > 0.65 ||
    (emotionVector.scores.anxiety || 0) > 0.65
  );

  if (!unstable) return { pad: null, audio: null };

  const pad = pickPad();
  const audio = await synthesize(pad, env).catch(() => null);
  return { pad, audio };
}

module.exports = { transcribe, synthesize, respond, pickPad };
