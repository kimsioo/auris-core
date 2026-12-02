// 异步任务台账
//
// 通话中派发的任务在后台执行，不阻塞对话。
// 台账记录每个任务的编号、状态、版本、交付历史。
// 版本的意义：用户改口后，旧版本的结果即使回来了也不能再播报。

const STATES = ['pending', 'running', 'done', 'cancelled', 'failed'];

class TaskLedger {
  constructor() {
    this.tasks = new Map();
    this.seq = 0;
  }

  create({ kind, args = {}, emotionWeight = 0.5 }) {
    const id = 't' + (++this.seq);
    const task = {
      id,
      kind,
      args,
      state: 'pending',
      version: 1,
      emotionWeight,   // 交付时机的权重：情绪越不稳，越晚播报
      createdAt: Date.now(),
      finishedAt: null,
      delivered: false,
      result: null,
      error: null
    };
    this.tasks.set(id, task);
    return task;
  }

  /** 用户改口：版本递增，旧结果作废 */
  revise(id, args) {
    const t = this.tasks.get(id);
    if (!t) return null;
    t.version += 1;
    t.args = Object.assign({}, t.args, args);
    t.state = 'pending';
    t.delivered = false;
    return t;
  }

  start(id) {
    const t = this.tasks.get(id);
    if (t) t.state = 'running';
    return t;
  }

  /**
   * 完成。返回 true 表示这个结果仍然有效（版本没变），可以进入交付队列。
   * 返回 false 表示已被用户改口作废。
   */
  finish(id, version, result) {
    const t = this.tasks.get(id);
    if (!t) return false;
    t.finishedAt = Date.now();
    if (version !== t.version) {
      t.state = 'cancelled';
      return false;
    }
    t.state = 'done';
    t.result = result;
    return true;
  }

  fail(id, error) {
    const t = this.tasks.get(id);
    if (t) { t.state = 'failed'; t.error = String(error); }
    return t;
  }

  /**
   * 取可以交付的结果。
   * 情绪越不稳（emotionWeight 越高），等待阈值越长，避免在对方难受时插播。
   */
  takeDeliverable(currentEmotionWeight = 0) {
    const out = [];
    for (const t of this.tasks.values()) {
      if (t.state !== 'done' || t.delivered) continue;
      const waitMs = 800 + t.emotionWeight * 6000 + currentEmotionWeight * 4000;
      if (Date.now() - t.finishedAt >= waitMs) {
        t.delivered = true;
        out.push(t);
      }
    }
    return out;
  }

  snapshot() {
    return Array.from(this.tasks.values()).map((t) => ({
      id: t.id, kind: t.kind, state: t.state,
      version: t.version, delivered: t.delivered
    }));
  }
}

module.exports = { TaskLedger, STATES };
