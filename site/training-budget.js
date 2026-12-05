const DAY = 86400;

// KV reads can lag behind writes. Reserve a slot transactionally before putting anything in KV.
// One object owns all pending slots. Each approved device has its own daily counter.
export class TrainingBudget {
  constructor(state) { this.storage = state.storage; }

  async update(reserve) {
    return this.storage.transaction(async tx => {
      const now = Math.floor(Date.now() / 1000);
      const slots = await tx.get('slots') || {};
      for (const [key, slot] of Object.entries(slots)) {
        if (slot.expires <= now) delete slots[key];
      }
      const result = reserve?.(slots, now);
      const expiries = Object.values(slots).map(s => s.expires);
      if (expiries.length) {
        await tx.put('slots', slots);
        await this.storage.setAlarm(Math.min(...expiries) * 1000);
      } else await tx.delete('slots');
      return result;
    });
  }

  async fetch(req) {
    const path = new URL(req.url).pathname;
    const expires = await this.update((slots, now) => {
      if (path === '/game') {
        const day = slots.day ??= { count: 0, expires: now - now % DAY + DAY };
        if (day.count >= 60) return 0;
        day.count++;
        return day.expires;
      }
      const hash = req.headers.get('X-Device');
      if (!slots[hash] && Object.keys(slots).length >= 20) return 0;
      slots[hash] = { expires: now + 7 * DAY };
      return slots[hash].expires;
    });
    return Response.json(expires);
  }

  async alarm() { await this.update(); }
}
