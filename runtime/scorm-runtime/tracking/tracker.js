import { assertTrackingEvent } from './tracking-event.js';

export class Tracker {
  constructor(adapters = []) {
    this.adapters = [...adapters];
    this.history = [];
  }

  register(adapter) {
    if (!adapter || typeof adapter.handle !== 'function') {
      throw new TypeError('adapter must expose handle(event)');
    }
    this.adapters.push(adapter);
    return this;
  }

  async emit(event) {
    assertTrackingEvent(event);
    this.history.push({ id: event.id, verb: event.verb, sequence: event.sequence, timestamp: event.timestamp });
    const results = [];
    for (const adapter of this.adapters) {
      results.push(await adapter.handle(event));
    }
    return results;
  }

  status() {
    return {
      eventsEmitted: this.history.length,
      adapters: this.adapters.map((adapter) => typeof adapter.status === 'function' ? adapter.status() : { name: adapter.name ?? 'unknown' }),
    };
  }
}
