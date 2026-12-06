// Only derived indexes are asynchronous. Note writes commit before work is queued.
export class IndexWorker {
  constructor(store, rag, { indexIntervalMs = 60000, indexBatchSize = 4, indexDelayMs = 500 } = {}) {
    this.store = store;
    this.rag = rag;
    this.intervalMs = Math.max(1000, Math.min(Number(indexIntervalMs) || 60000, 3600000));
    this.batchSize = Math.max(1, Math.min(Math.floor(Number(indexBatchSize)) || 4, 16));
    this.delayMs = Math.max(0, Math.min(Number(indexDelayMs) || 500, 10000));
    this.queued = new Set();
    this.timer = null;
    this.interval = null;
    this.running = null;
    this.stopped = false;
    this.lastError = null;
  }

  start() {
    if (this.stopped || this.interval) return;
    const queueOwner = () => { const owner = this.store.owner(); if (owner) this.schedule(owner.id); };
    this.interval = setInterval(queueOwner, this.intervalMs);
    this.interval.unref();
    queueOwner();
  }

  schedule(userId) {
    if (this.stopped || !userId) return;
    this.queued.add(userId);
    if (this.running || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.drain().catch(() => {
        // Do not publish upstream bodies, URLs, credentials, or source documents.
        this.lastError = '资料索引暂未完成，稍后自动重试。';
      }).finally(() => {
        this.running = null;
        if (this.queued.size && !this.stopped) this.schedule(this.queued.values().next().value);
      });
    }, this.delayMs);
    this.timer.unref();
  }

  async drain() {
    // A single bounded pass per user avoids monopolizing the service on an outage.
    const users = [...this.queued];
    this.queued.clear();
    for (const userId of users) {
      if (this.stopped) break;
      const before = this.rag.status(userId);
      await this.rag.reconcile(userId, { limit: this.batchSize });
      const after = this.rag.status(userId);
      this.lastError = null;
      if (after.pendingNotes > 0 && (after.pendingNotes < before.pendingNotes || after.indexedChunks > before.indexedChunks)) this.queued.add(userId);
    }
  }

  status() { return { running: !!this.running, queued: this.queued.size > 0, lastError: this.lastError }; }

  async close() {
    this.stopped = true;
    clearTimeout(this.timer);
    clearInterval(this.interval);
    this.queued.clear();
    await this.running;
  }
}
