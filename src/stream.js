// 上行音频通道：/stream
//
// 手机端接听后把麦克风音频按 16k / 单声道 / Int16 PCM 帧推上来。
// 这里做三件事：攒帧、判静音切句、把切出来的一句交给 handleTurn。
// 结果沿同一条连接推回去：pad 是快脑垫的那句，reply 是慢脑修正后的那句。
//
// 下行语音通道：/say
// 客户端发 {"type":"say","text":"..."}，服务端边合成边把 PCM 块推回去，不等整句说完。
//
// 不引第三方库：仓库是零依赖的，WebSocket 只实现本项目用得到的那部分 RFC6455。

const crypto = require('crypto');
const { synthesizeStream } = require('./brain/fastPath');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const SAMPLE_RATE = 16000;

// 切句门限不再写死。外放音乐、街边、风扇都会把固定阀值顶死，
// 结果就是一整段永远不切。现在按底噪动态算：
//   门限 = 底噪 × NOISE_FACTOR，夹在 MIN_RMS 和 MAX_RMS 之间
const MIN_RMS = 300;             // 再安静也不低于它
const MAX_RMS = 2500;            // 环境再吵也不高于它
const NOISE_FACTOR = 3;
const NOISE_ADAPT = 0.05;        // 底噪跟随速度，每帧更新 5%

const SILENCE_MS = 800;          // 静音这么久就切句
const MAX_UTTERANCE_MS = 15000;  // 一句话最长
const IDLE_DROP_MS = 3000;       // 一直没人说话，丢掉缓冲
const MAX_FRAME_BYTES = 8 * 1024 * 1024;

// MARK: - 最小 WebSocket

class Conn {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.closed = false;
    this.onmessage = null;
    this.onclose = null;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._close());
    socket.on('error', () => this._close());
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const frame = this._parse();
      if (!frame) break;
      this._dispatch(frame);
    }
  }

  _parse() {
    const b = this.buffer;
    if (b.length < 2) return null;

    const fin = (b[0] & 0x80) !== 0;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let len = b[1] & 0x7f;
    let offset = 2;

    if (len === 126) {
      if (b.length < offset + 2) return null;
      len = b.readUInt16BE(offset);
      offset += 2;
    } else if (len === 127) {
      if (b.length < offset + 8) return null;
      const big = b.readBigUInt64BE(offset);
      if (big > BigInt(MAX_FRAME_BYTES)) { this.close(1009, 'too large'); return null; }
      len = Number(big);
      offset += 8;
    }

    let mask = null;
    if (masked) {
      if (b.length < offset + 4) return null;
      mask = b.subarray(offset, offset + 4);
      offset += 4;
    }

    if (b.length < offset + len) return null;

    const payload = Buffer.from(b.subarray(offset, offset + len));
    if (mask) {
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    }

    this.buffer = b.subarray(offset + len);
    return { fin, opcode, payload };
  }

  _dispatch(frame) {
    if (frame.opcode === 0x8) { this.close(1000, ''); return; }
    if (frame.opcode === 0x9) { this._sendFrame(0xA, frame.payload); return; }
    if (frame.opcode === 0xA) return;

    if (frame.opcode === 0x0) {
      this.fragments.push(frame.payload);
    } else {
      this.fragments = [frame.payload];
      this.fragmentOpcode = frame.opcode;
    }
    if (!frame.fin) return;

    const data = Buffer.concat(this.fragments);
    const opcode = this.fragmentOpcode;
    this.fragments = [];
    if (this.onmessage) {
      this.onmessage(opcode === 0x1 ? data.toString('utf8') : data, opcode);
    }
  }

  _sendFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    header[0] = 0x80 | opcode;
    this.socket.write(Buffer.concat([header, payload]));
  }

  sendText(text) {
    this._sendFrame(0x1, Buffer.from(text, 'utf8'));
  }

  sendBinary(buffer) {
    this._sendFrame(0x2, buffer);
  }

  close(code, reason) {
    if (this.closed) return;
    const body = Buffer.alloc(2 + Buffer.byteLength(reason || ''));
    body.writeUInt16BE(code || 1000, 0);
    body.write(reason || '', 2);
    this._sendFrame(0x8, body);
    this.closed = true;
    this.socket.end();
  }

  _close() {
    this.closed = true;
    if (this.onclose) this.onclose();
  }
}

function upgrade(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key) { socket.destroy(); return null; }

  const accept = crypto.createHash('sha1')
    .update(key + GUID)
    .digest('base64');

  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
  );
  return new Conn(socket);
}

// MARK: - 攒帧、切句、送进快慢脑

function rms(buf) {
  const n = buf.length >> 1;
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const v = buf.readInt16LE(i * 2) / 32768;
    sum += v * v;
  }
  return Math.sqrt(sum / n) * 32768;
}

class Stream {
  constructor(conn, sessionId, session, deps) {
    this.conn = conn;
    this.sessionId = sessionId;
    this.session = session;
    this.handleTurn = deps.handleTurn;
    this.metrics = deps.metrics;
    this.pending = [];
    this.pendingBytes = 0;
    this.voiced = false;
    this.silenceMs = 0;
    this.noise = null;      // 环境底噪估计
    this.inflight = 0;      // 还没算完的轮次数
    if (this.metrics) this.metrics.inc('streams');
  }

  start() {
    this.conn.onmessage = (data, opcode) => {
      if (opcode === 0x1) { this.onText(data); return; }
      this.onAudio(data);
    };
    this.conn.onclose = () => {
      this.pending = [];
      this.pendingBytes = 0;
    };
  }

  // 当前该用多高的阀值判「有人说话」
  threshold() {
    const noise = this.noise == null ? MIN_RMS : this.noise;
    return Math.max(MIN_RMS, Math.min(MAX_RMS, noise * NOISE_FACTOR));
  }

  // 客户端发来的控制消息：目前只有打断
  onText(text) {
    let msg = null;
    try { msg = JSON.parse(text); } catch (e) { return; }
    if (!msg || msg.type !== 'interrupt') return;

    this.session.round += 1;
    this.pending = [];
    this.pendingBytes = 0;
    this.voiced = false;
    this.silenceMs = 0;
    if (this.metrics) this.metrics.inc('interrupts');
    this.conn.sendText(JSON.stringify({ type: 'interrupted', round: this.session.round }));
  }

  onAudio(frame) {
    const level = rms(frame);
    const frameMs = (frame.length / 2 / SAMPLE_RATE) * 1000;
    const threshold = this.threshold();

    // 底噪只在「不高于当前门限」的帧上更新，说话声不会被当成噪声
    if (this.noise == null) this.noise = level;
    else if (level <= threshold) this.noise = this.noise * (1 - NOISE_ADAPT) + level * NOISE_ADAPT;

    if (level >= threshold) {
      this.voiced = true;
      this.silenceMs = 0;
    } else if (this.voiced) {
      this.silenceMs += frameMs;
    }

    this.pending.push(frame);
    this.pendingBytes += frame.length;

    const durationMs = (this.pendingBytes / 2 / SAMPLE_RATE) * 1000;

    if (this.voiced && this.silenceMs >= SILENCE_MS) {
      this.flush();
      return;
    }
    if (durationMs >= MAX_UTTERANCE_MS) {
      this.flush();
      return;
    }
    if (!this.voiced && durationMs > IDLE_DROP_MS) {
      this.pending = [];
      this.pendingBytes = 0;
    }
  }

  flush() {
    // 上一轮还没算完，新人声又进来了：不丢这一句，直接打断旧轮次。
    // 旧轮次的结果回来时会因为 round 对不上而被丢掉。
    if (this.inflight > 0) {
      this.session.round += 1;
      if (this.metrics) this.metrics.inc('auto_interrupts');
    }

    const audio = Buffer.concat(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    this.voiced = false;
    this.silenceMs = 0;
    if (!audio.length) return;

    const round = this.session.round;
    const timer = this.metrics ? this.metrics.begin({ kind: 'turn' }) : null;
    this.inflight += 1;

    Promise.resolve()
      .then(() => this.handleTurn({
        sessionId: this.sessionId,
        audioBuffer: audio,
        text: '',
        useAudioModel: true
      }))
      .then((result) => {
        if (timer) timer.stage('pad');
        if (this.session.round !== round) {
          if (this.metrics) this.metrics.inc('dropped');
          this.conn.sendText(JSON.stringify({ type: 'dropped', round: round, reason: 'interrupted' }));
          return null;
        }
        this.conn.sendText(JSON.stringify({
          type: 'turn',
          round: result.round,
          transcript: result.transcript,
          pad: result.pad,
          vector: result.vector
        }));
        return result.slow.then((slow) => {
          if (this.session.round !== round) return;
          this.conn.sendText(JSON.stringify({
            type: 'reply',
            round: result.round,
            text: slow && slow.reply ? slow.reply : '',
            emotion: slow && slow.emotion ? slow.emotion : null
          }));
        });
      })
      .catch((e) => {
        if (this.metrics) this.metrics.inc('errors');
        this.conn.sendText(JSON.stringify({
          type: 'error',
          message: String((e && e.message) || e)
        }));
      })
      .then(() => {
        this.inflight = Math.max(0, this.inflight - 1);
        if (timer) timer.done({ round: round });
      });
  }
}

// MARK: - 下行语音：边合成边推 PCM

class SayStream {
  constructor(conn, env, deps) {
    this.conn = conn;
    this.env = env;
    this.metrics = deps && deps.metrics;
  }

  start() {
    this.conn.onmessage = (data, opcode) => {
      if (opcode !== 0x1) return;
      let msg = null;
      try { msg = JSON.parse(data); } catch (e) { return; }
      if (!msg || msg.type !== 'say' || !msg.text) return;
      this.say(String(msg.text));
    };
  }

  async say(text) {
    if (this.metrics) this.metrics.inc('say');
    const timer = this.metrics ? this.metrics.begin({ kind: 'say' }) : null;

    this.conn.sendText(JSON.stringify({ type: 'begin', text: text }));

    try {
      const result = await synthesizeStream(text, this.env, (pcm) => {
        this.conn.sendBinary(pcm);
      });
      if (timer) timer.stage('tts');
      this.conn.sendText(JSON.stringify({
        type: 'end',
        firstChunkMs: result.firstChunkMs,
        totalMs: result.totalMs
      }));
    } catch (e) {
      if (this.metrics) this.metrics.inc('errors');
      this.conn.sendText(JSON.stringify({
        type: 'error',
        message: String((e && e.message) || e)
      }));
    } finally {
      if (timer) timer.done();
    }
  }
}

// MARK: - 挂到现有 http server 上

function attachStream(server, deps) {
  const { handleTurn, sessionOf, env, metrics } = deps;

  server.on('upgrade', (req, socket) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch (e) {
      socket.destroy();
      return;
    }

    const isUp = url.pathname === '/stream';
    const isSay = url.pathname === '/say';
    if (!isUp && !isSay) {
      socket.destroy();
      return;
    }

    const conn = upgrade(req, socket);
    if (!conn) return;

    if (isSay) {
      new SayStream(conn, env, { metrics }).start();
      return;
    }

    const sessionId = url.searchParams.get('session') || 'default';
    new Stream(conn, sessionId, sessionOf(sessionId), { handleTurn, metrics }).start();
  });
}

module.exports = { attachStream, rms };
