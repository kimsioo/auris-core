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
 * 流式合成。边合成边把 PCM 块交出去，不等整句说完。
 *
 * 返回：首块耗时（毫秒）。客户端靠它算「多久听见第一声」。
 * 音频格式固定为 pcm / 24kHz / 单声道 / 16bit，客户端不用解码。
 */
async function synthesizeStream(text, env, onChunk) {
  const base = env.TTS_BASE.replace(/\/+$/, '');
  const startedAt = Date.now();
  let firstAt = null;

  const res = await fetch(base + '/t2a_v2', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + env.TTS_KEY
    },
    body: JSON.stringify({
      model: env.TTS_MODEL,
      text,
      stream: true,
      voice_setting: { voice_id: env.TTS_VOICE },
      audio_setting: {
        format: 'pcm',
        sample_rate: 24000,
        channel: 1
      }
    })
  });

  if (!res.ok || !res.body) {
    throw new Error('tts stream failed: ' + res.status);
  }

  let buffer = '';
  for await (const chunk of res.body) {
    buffer += chunk.toString('utf8');

    let index = buffer.indexOf('\n');
    while (index >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf('\n');

      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;

      let json = null;
      try { json = JSON.parse(payload); } catch (e) { continue; }

      const hex = json && json.data && json.data.audio;
      if (!hex) continue;

      const pcm = Buffer.from(hex, 'hex');
      if (!pcm.length) continue;

      if (firstAt === null) firstAt = Date.now() - startedAt;
      onChunk(pcm);
    }
  }

  return { firstChunkMs: firstAt, totalMs: Date.now() - startedAt };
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

module.exports = { transcribe, synthesize, synthesizeStream, respond, pickPad };
