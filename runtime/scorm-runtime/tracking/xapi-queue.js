export class MemoryXapiQueue {
  constructor({ sender, maxAttempts = 3 } = {}) {
    this.sender = sender ?? (async () => ({ ok: true }));
    this.maxAttempts = maxAttempts;
    this.items = [];
    this.sentIds = new Set();
  }

  enqueue(statement) {
    if (!statement?.id) throw new TypeError('xAPI statement id is required');
    if (this.sentIds.has(statement.id) || this.items.some((item) => item.statement.id === statement.id)) {
      return { enqueued: false, duplicate: true, id: statement.id };
    }
    this.items.push({ statement, attempts: 0, lastError: null });
    return { enqueued: true, duplicate: false, id: statement.id };
  }

  async drain() {
    const results = [];
    const remaining = [];
    for (const item of this.items) {
      item.attempts += 1;
      try {
        const result = await this.sender(item.statement);
        if (result?.ok === false) throw new Error(result.error || 'xAPI sender returned not ok');
        this.sentIds.add(item.statement.id);
        results.push({ id: item.statement.id, sent: true, attempts: item.attempts });
      } catch (error) {
        item.lastError = error.message;
        results.push({ id: item.statement.id, sent: false, attempts: item.attempts, error: error.message });
        if (item.attempts < this.maxAttempts) remaining.push(item);
      }
    }
    this.items = remaining;
    return results;
  }

  status() {
    return { pending: this.items.length, sent: this.sentIds.size };
  }
}
