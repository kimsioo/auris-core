// 入口：把两条线串起来
//
// 一次对话的生命周期：
//   音频进来 → 快脑转写 → 三层情绪 → 快脑垫音（可选）
//                        → 慢脑推理（后台）→ 修正或补答
//                        → 任务台账（如果有派活）→ 挑时机交付
//
// 打断：任何时刻收到中断请求，轮次 +1，正在跑的那一轮结果作废。

const http = require('http');
const { transcribe, synthesize, respond } = require('./brain/fastPath');
const { reason, describeAudio } = require('./brain/slowPath');
const { explain } = require('./brain/why');
const { extract } = require('./emotion/layer1_features');
const { vectorize, buildBaseline } = require('./emotion/layer2_vector');
const { infer } = require('./emotion/layer3_infer');
const { TaskLedger } = require('./task/ledger');
const { attachStream } = require('./stream');
const { Metrics } = require('./metrics');

const env = process.env;
const PORT = env.PORT || 3000;

const ledger = new TaskLedger();
const sessions = new Map();
const metrics = new Metrics(500);

function sessionOf(id) {
  const key = id || 'default';
  if (!sessions.has(key)) {
    sessions.set(key, {
      round: 0,          // 轮次：打断时 +1，旧轮结果作废
      history: [],
      baseline: null,    // 个人声学基线
      baselineSamples: [],
      lastEmotion: null,
      lastFeatures: null, // 第一层，/why 用
      lastVector: null,   // 第二层，/why 用
      lastReply: ''       // 这一轮实际回了什么，/why 用
    });
  }
  return sessions.get(key);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > 24 * 1024 * 1024) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function send(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

/** 一轮完整处理 */
async function handleTurn({ sessionId, audioBuffer, text, useAudioModel = true }) {
  const s = sessionOf(sessionId);
  const myRound = s.round;

  // 1. 快脑：转写（如果直接给了文本就跳过）
  const transcript = text || (audioBuffer ? await transcribe(audioBuffer, env) : '');
  if (!transcript) throw new Error('empty transcript');

  // 2. 第一层：低层特征
  const features = audioBuffer ? extract(audioBuffer) : null;

  // 3. 个人基线：前几次样本攒着，够了就用
  if (features) {
    s.baselineSamples.push(features);
    if (!s.baseline && s.baselineSamples.length >= 5) {
      s.baseline = buildBaseline(s.baselineSamples);
    }
  }

  // 4. 第二层：连续向量（与基线比对）
  const vector = features ? vectorize(features, s.baseline) : null;

  // 这一轮的声音和向量先存下来，/why 事后要用
  s.lastFeatures = features;
  s.lastVector = vector;
  s.lastReply = '';

  // 5. 快脑：垫音（不等慢脑）
  const quick = await respond({ text: transcript, emotionVector: vector, env });

  // 6. 慢脑：丢后台，不堵连接
  const slowPromise = (async () => {
    const description = audioBuffer && useAudioModel
      ? await describeAudio(audioBuffer, env).catch(() => null)
      : null;

    // 7. 第三层：个体化推理
    const emotion = await infer({
      features, vector, text: transcript,
      baseline: s.baseline, env
    }).catch(() => null);

    if (s.round !== myRound) return { dropped: true, reason: 'interrupted' };

    const reply = await reason({
      text: transcript,
      audioDescription: description,
      emotionJudgment: emotion ? emotion.judgment : null,
      history: s.history,
      env
    }).catch(() => null);

    if (s.round !== myRound) return { dropped: true, reason: 'interrupted' };

    s.history.push({ role: 'user', content: transcript });
    if (reply) s.history.push({ role: 'assistant', content: reply });
    s.history = s.history.slice(-24);
    s.lastEmotion = emotion;
    if (reply) s.lastReply = reply;

    return { reply, emotion };
  })();

  return {
    round: myRound,
    transcript,
    pad: quick.pad,
    features,
    vector,
    slow: slowPromise
  };
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }

  const url = new URL(req.url, 'http://localhost');

  try {
    // 打断：轮次 +1，正在跑的那一轮作废
    if (url.pathname === '/interrupt' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const s = sessionOf(body.session);
      s.round += 1;
      metrics.inc('interrupts');
      return send(res, 200, { ok: true, round: s.round });
    }

    // 一轮对话
    if (url.pathname === '/turn' && req.method === 'POST') {
      const timer = metrics.begin({ kind: 'turn' });
      metrics.inc('turns');

      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const audio = body.audioBase64 ? Buffer.from(body.audioBase64, 'base64') : null;

      try {
        const result = await handleTurn({
          sessionId: body.session,
          audioBuffer: audio,
          text: body.text,
          useAudioModel: body.useAudioModel !== false
        });

        timer.stage('pad');

        // 慢脑结果异步回来，这里先返回快脑那部分
        result.slow.then((slow) => {
          // 走 /stream 的连接会拿到这条结果；HTTP 这边只打日志
          console.log('[slow]', JSON.stringify(slow).slice(0, 300));
        });

        return send(res, 200, {
          round: result.round,
          transcript: result.transcript,
          pad: result.pad,
          features: result.features,
          vector: result.vector
        });
      } finally {
        timer.done();
      }
    }

    // 为什么这样回：拿这一轮的真实数值解释，不调模型
    if (url.pathname === '/why') {
      const s = sessionOf(url.searchParams.get('session'));
      return send(res, 200, explain({
        features: s.lastFeatures,
        vector: s.lastVector,
        reply: s.lastReply
      }));
    }

    // 派一个后台任务
    if (url.pathname === '/task' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const task = ledger.create({
        kind: body.kind || 'noop',
        args: body.args || {},
        emotionWeight: Number(body.emotionWeight || 0.5)
      });
      return send(res, 200, { ok: true, task: task });
    }

    // 取可以交付的任务结果（由情绪状态决定时机）
    if (url.pathname === '/deliver') {
      const s = sessionOf(url.searchParams.get('session'));
      const weight = s.lastEmotion && s.lastEmotion.judgment && s.lastEmotion.judgment.tension
        ? Number(s.lastEmotion.judgment.tension)
        : 0;
      return send(res, 200, { tasks: ledger.takeDeliverable(weight) });
    }

    // 台账快照
    if (url.pathname === '/ledger') {
      return send(res, 200, { tasks: ledger.snapshot() });
    }

    // 延迟数据：p50 / p95，可带 ?reset=1 清空
    if (url.pathname === '/metrics') {
      if (url.searchParams.get('reset') === '1') metrics.reset();
      return send(res, 200, metrics.summary());
    }

    if (url.pathname === '/') {
      return send(res, 200, {
        name: 'auris-core',
        alive: true,
        routes: ['/turn', '/stream', '/say', '/interrupt', '/why', '/task', '/deliver', '/ledger', '/metrics'],
        modules: ['fastPath', 'slowPath', 'why', 'emotion(3 layers)', 'task ledger', 'stream', 'metrics']
      });
    }

    send(res, 404, { error: 'not found' });
  } catch (e) {
    metrics.inc('errors');
    send(res, 500, { error: String((e && e.message) || e) });
  }
});

// 上行音频：ws://host/stream?session=xxx
// 下行语音：ws://host/say
attachStream(server, { handleTurn, sessionOf, env, metrics });

server.listen(PORT, () => {
  console.log('auris-core listening on ' + PORT);
});

module.exports = { handleTurn, sessionOf, ledger, metrics };
