// Exactly one request in flight. Bounded framing happens before decoding or JSON parsing.
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, constants, mkdtempSync, openSync, rmdirSync, unlinkSync } from 'node:fs';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { limits } from './limits.mjs';

const launcher = fileURLToPath(new URL('isolate.py', import.meta.url));
export const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);

// libuv's spawn pipes on Linux are Unix sockets. Across network namespaces Node cannot
// identify those as stdin/stdout streams. Pass real kernel pipes (unlinked FIFOs) instead.
function fifo(root, name, toBot) {
  const path = join(root, name);
  execFileSync('/usr/bin/mkfifo', ['-m','600',path], {stdio:'ignore'});
  const reader = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  const writer = openSync(path, constants.O_WRONLY);
  // A guest reader must block until the host writes its next request.
  const child = toBot ? openSync(path, constants.O_RDONLY) : writer;
  if (toBot) closeSync(reader);
  unlinkSync(path);
  const host = new Socket({fd:toBot ? writer : reader, readable:!toBot, writable:toBot});
  return {child,host};
}

export class BotPipe {
  constructor(source) {
    const root = mkdtempSync(join(tmpdir(), 'ebbfall-jail-'));
    const fds = ['in','out','err'].map((name,i) => fifo(root,name,i === 0));
    this.input = fds[0].host;
    this.child = spawn('/usr/bin/setpriv', ['--pdeathsig','KILL','--','/usr/bin/unshare','-Urnmpi','--kill-child','/usr/bin/python3','-I',launcher,
      root, source.snapshot, JSON.stringify(limits), source.executable, ...source.args], {
      env: { PATH: '/usr/bin:/bin' }, stdio: [...fds.map(p => p.child),'pipe']
    });
    for (const fd of fds) closeSync(fd.child);
    let diagnostic = '';
    fds[2].host.on('data', b => { diagnostic = (diagnostic + b.toString()).slice(-1024); });
    this.closed = new Promise(resolve => this.child.once('close', (code, sig) => {
      this.fail(new Error('Bot exited (' + (sig ?? code) + '): ' + diagnostic));
      for (const fd of fds) fd.host.destroy();
      rmdirSync(root);
      resolve();
    }));
    this.child.on('error', e => this.fail(e));
    this.input.on('error', e => this.fail(e));
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(Error('Sandbox startup timed out')), limits.sandboxStartupMs);
      this.startFailed = e => { clearTimeout(timer); reject(e); };
      this.child.stdio[3].once('data', () => {
        clearTimeout(timer);
        this.startFailed = null;
        resolve();
      });
    });
    this.buffer = Buffer.alloc(0);
    fds[1].host.on('data', data => this.read(data));
    fds[1].host.on('end', () => this.fail(Error('Bot closed stdout: ' + diagnostic)));
  }

  fail(err) {
    this.error ??= err;
    this.startFailed?.(err);
    this.pending?.reject(err);
  }

  read(data) {
    if (this.error) return;
    if (!this.pending || data.length + this.buffer.length > limits.lineBytes) {
      this.fail(Error('Unsolicited or oversized bot reply'));
      return;
    }
    this.buffer = Buffer.concat([this.buffer, data]);
    const newline = this.buffer.indexOf(10);
    if (newline < 0) return;
    try {
      if (newline !== this.buffer.length - 1) throw Error('Extra bot output');
      const reply = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(this.buffer));
      if (!isObject(reply) || !Array.isArray(reply.orders) || !isObject(reply.state)
          || (reply.notes !== undefined && typeof reply.notes !== 'string')) throw Error('Malformed bot reply');
      // Ensure even rejected orders can be serialized into the trace (including nesting depth).
      JSON.stringify(reply);
      if (Buffer.byteLength(JSON.stringify(reply.state)) > limits.stateBytes) throw Error('Oversized bot state');
      this.buffer = Buffer.alloc(0);
      this.pending.resolve(reply);
    } catch (e) { this.fail(e); }
  }

  async request(message, deadline) {
    await this.ready;
    if (this.error) throw this.error;
    const line = JSON.stringify(message) + '\n';
    return new Promise((resolve, reject) => {
      const end = performance.now() + deadline;
      const finish = (callback, value) => {
        clearTimeout(timer);
        this.pending = null;
        callback(value);
      };
      const timer = setTimeout(() => finish(resolve, null), deadline);
      this.pending = {
        resolve: reply => finish(resolve, performance.now() <= end ? reply : null),
        reject: error => finish(reject, error)
      };
      this.input.write(line);
    });
  }

  async close() {
    this.child.kill('SIGKILL'); // unshare --kill-child also tears down the PID namespace
    await this.closed;
  }
}
