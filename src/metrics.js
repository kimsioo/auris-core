// 延迟打点。
//
// 每个阶段开始和结束都记一笔，窗口内保留最近 500 轮。
// /metrics 输出 p50 / p95，不用接 Prometheus 也能报数。

const { performance } = require('perf_hooks');

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[i];
}

class Metrics {
  constructor(capacity = 500) {
    this.capacity = capacity;
    this.rows = [];
    this.counters = {
      turns: 0,
      streams: 0,
      say: 0,
      interrupts: 0,
      dropped: 0,
      errors: 0
    };
  }

  /** 开一段计时。stage() 记阶段耗时，done() 记总耗时并入库。 */
  begin(extra) {
    const t0 = performance.now();
    const stages = {};
    const self = this;
    return {
      stage(name) {
        stages[name] = Math.round(performance.now() - t0);
      },
      done(extra2) {
        stages.total = Math.round(performance.now() - t0);
        self.rows.push(Object.assign({ at: Date.now() }, extra || {}, stages, extra2 || {}));
        if (self.rows.length > self.capacity) self.rows.shift();
      }
    };
  }

  inc(name, by = 1) {
    this.counters[name] = (this.counters[name] || 0) + by;
  }

  summary() {
    const names = new Set();
    for (const row of this.rows) {
      for (const key of Object.keys(row)) {
        if (key !== 'at') names.add(key);
      }
    }

    const stages = {};
    for (const name of names) {
      const values = this.rows
        .map((row) => row[name])
        .filter((v) => typeof v === 'number')
        .sort((a, b) => a - b);
      if (!values.length) continue;
      stages[name] = {
        count: values.length,
        p50: percentile(values, 50),
        p95: percentile(values, 95),
        min: values[0],
        max: values[values.length - 1]
      };
    }

    return {
      window: this.rows.length,
      counters: this.counters,
      stages: stages
    };
  }

  reset() {
    this.rows = [];
    for (const key of Object.keys(this.counters)) this.counters[key] = 0;
  }
}

module.exports = { Metrics, percentile };
