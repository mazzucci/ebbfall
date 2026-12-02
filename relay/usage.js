// One sender per room lease. While a report awaits its receipt, combine later messages and renewals.
// Retrying the same immutable batch lets the ledger recognize a write whose response was lost.
import { ROOM_HEADER, CLAIM_HEADER, END_HEADER, HOLD_HEADER, MSGS_HEADER, REPORT_HEADER, CLOSE_HEADER, KEY_HEADER } from './limits.js';

export class Usage {
  constructor(namespace, code, lease, key, close) {
    Object.assign(this, { namespace, code, lease, key, close });
    this.writer = crypto.randomUUID(); this.sequence = 0;
    this.until = 0; this.msgs = 0; this.end = false; this.pending = false; this.sending = null;
    this.report = null;
  }
  tell(hold, msgs, end) {
    this.until = Math.max(this.until, Date.now() + hold);
    this.msgs += msgs; this.end ||= end; this.pending = true;
    if (!this.sending) this.sending = this.flush();
    return this.sending;
  }
  async flush() {
    // Defer until tell has installed the in-flight promise, including when the binding throws synchronously.
    await Promise.resolve();
    while (this.pending) {
      if (!this.report) {
        this.report = { id: `${this.writer}:${++this.sequence}`, msgs: this.msgs, until: this.until, end: this.end };
        this.pending = false; this.until = 0; this.msgs = 0;
      }
      const reason = await this.send(this.report);
      // No receipt: the lease can expire. The next tell retries this batch before sending newer counts.
      if (reason === null) break;
      this.report = null;
      if (reason && !this.end) await this.close(reason);
    }
    this.sending = null;
  }
  async send(report) {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (attempt) await new Promise(resolve => setTimeout(resolve, attempt * 250));
      try {
        const stub = this.namespace.get(this.namespace.idFromName('limits'));
        const res = await stub.fetch(new Request('https://limits/beat', { method: 'POST', headers: {
          [ROOM_HEADER]: this.code, [CLAIM_HEADER]: this.lease, [KEY_HEADER]: this.key,
          [REPORT_HEADER]: report.id, [MSGS_HEADER]: String(report.msgs),
          [HOLD_HEADER]: String(Math.max(0, report.until - Date.now())), [END_HEADER]: report.end ? '1' : '0',
        } }));
        if (res.status === 204) return '';
        if (res.ok && await res.text() === 'close') return res.headers.get(CLOSE_HEADER) || 'This room closed';
      } catch { /* Retry with the same receipt id and count. */ }
    }
    return null;
  }
}
