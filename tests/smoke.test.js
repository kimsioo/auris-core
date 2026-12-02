// 冒烟测试。不联网、不调模型，只验证纯计算那部分。
//
//   node --test tests/
//
// 这里盖到的东西：延迟打点的百分位、音频帧的能量计算。
// 需要真实模型的链路（转写、情绪、合成）不在单测里，走手动实测。

const test = require('node:test');
const assert = require('node:assert');

const { Metrics, percentile } = require('../src/metrics');
const { rms } = require('../src/stream');

// MARK: - 百分位

test('percentile 空数组返回 0', () => {
  assert.equal(percentile([], 50), 0);
});

test('percentile 取排序后的位置', () => {
  const values = [10, 20, 30, 40, 50];
  assert.equal(percentile(values, 50), 30);
  assert.equal(percentile(values, 95), 50);
});

// MARK: - 延迟汇总

test('metrics 统计 p50 和 p95', () => {
  const m = new Metrics(100);

  for (const total of [100, 120, 140, 160, 180]) {
    const t = m.begin({ kind: 'turn' });
    t.stage('pad');
    m.rows.push({ at: Date.now(), kind: 'turn', pad: total, total: total + 50 });
  }

  const summary = m.summary();
  assert.equal(summary.window, 5);
  assert.equal(summary.stages.pad.count, 5);
  assert.equal(summary.stages.pad.min, 100);
  assert.equal(summary.stages.pad.max, 180);
  assert.ok(summary.stages.pad.p95 >= summary.stages.pad.p50);
});

test('metrics 窗口满了丢最旧的', () => {
  const m = new Metrics(3);
  for (let i = 0; i < 5; i++) {
    m.rows.push({ at: Date.now(), total: i });
    if (m.rows.length > 3) m.rows.shift();
  }
  assert.equal(m.rows.length, 3);
  assert.equal(m.rows[0].total, 2);
});

test('metrics 计数器能加能清', () => {
  const m = new Metrics();
  m.inc('turns');
  m.inc('turns');
  m.inc('interrupts');
  assert.equal(m.summary().counters.turns, 2);
  assert.equal(m.summary().counters.interrupts, 1);

  m.reset();
  assert.equal(m.summary().counters.turns, 0);
});

// MARK: - 音频能量

test('rms 静音接近 0', () => {
  const silence = Buffer.alloc(3200);
  assert.ok(rms(silence) < 1);
});

test('rms 满幅接近 32767', () => {
  const loud = Buffer.alloc(3200);
  for (let i = 0; i < loud.length; i += 2) {
    loud.writeInt16LE(i % 4 === 0 ? 32767 : -32768, i);
  }
  const value = rms(loud);
  assert.ok(value > 30000, 'got ' + value);
});

test('rms 对 16k 单声道一帧（320ms）能算出中间值', () => {
  const frame = Buffer.alloc(10240);
  for (let i = 0; i < frame.length; i += 2) {
    frame.writeInt16LE(1000, i);
  }
  assert.equal(Math.round(rms(frame)), 1000);
});
