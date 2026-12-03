// Exactly one request in flight. Bounded framing happens before decoding or JSON parsing.
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, constants, mkdtempSync, openSync, rmdirSync, rmSync, unlinkSync } from 'node:fs';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { limits } from './limits.mjs';

const launcher = fileURLToPath(new URL('isolate.py', import.meta.url));
export const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);

// libuv's spawn pipes on Linux are Unix sockets. Across network namespaces Node cannot
// identify those as stdin/stdout streams. Pass real kernel pipes (unlinked FIFOs) instead.
function fifo(root, name, toBot, raw) {
  const path = join(root, name);
  execFileSync('/usr/bin/mkfifo', ['-m','600',path], {stdio:'ignore'});
  function open(flags) {
    const fd = openSync(path, flags);
    raw.add(fd);
    return fd;
  }
  const reader = open(constants.O_RDONLY | constants.O_NONBLOCK);
  const writer = open(constants.O_WRONLY);
  // A guest reader must block until the host writes its next request.
  const child = toBot ? open(constants.O_RDONLY) : writer;
  unlinkSync(path);
  const fd = toBot ? writer : reader;
  const host = new Socket({fd, readable:!toBot, writable:toBot});
  raw.delete(fd); // The socket now owns this end. The other FDs close after spawn.
  return {child,host};
}

const cut = line => {
  const text = line.replace(/\r$/,'');
  return text.length > limits.stderrLineChars ? text.slice(0,limits.stderrLineChars) + '…' : text;
};

// The last lines of one seat's stderr, across its process restarts, bounded for the match log.
export class StderrTail {
  constructor() {
    this.lines = [];
    this.partial = '';
    this.dropped = 0;
  }

  write(text) {
    const max = limits.stderrLineChars;
    for (const [i,part] of text.split('\n').entries()) {
      if (i) this.flush(true);
      // Keep one character past the limit to mark the line as cut.
      if (this.partial.length <= max) this.partial += part.slice(0,max + 1 - this.partial.length);
    }
  }

  flush(newline = false) {
    if (!newline && !this.partial) return;
    this.lines.push(cut(this.partial));
    this.partial = '';
    if (this.lines.length > limits.stderrLines) {
      this.lines.shift();
      this.dropped++;
    }
  }

  toJSON() {
    const partial = this.partial ? [cut(this.partial)] : [];
    const lines = [...this.lines,...partial];
    return {lines:lines.slice(-limits.stderrLines),droppedLines:this.dropped + Math.max(0,lines.length - limits.stderrLines)};
  }
}

export class BotPipe {
  constructor(source, stderr = new StderrTail()) {
    const root = mkdtempSync(join(tmpdir(), 'ebbfall-jail-'));
    const fds = [], raw = new Set();
    try {
      for (const name of ['in','out','err']) fds.push(fifo(root,name,name === 'in',raw));
      this.child = spawn('/usr/bin/setpriv', ['--pdeathsig','KILL','--','/usr/bin/unshare','-Urnmpi','--kill-child','/usr/bin/python3','-I',launcher,
        root, source.snapshot, JSON.stringify(limits), source.executable, ...source.args], {
        env: { PATH: '/usr/bin:/bin' }, stdio: [...fds.map(p => p.child),'pipe']
      });
    } catch (error) {
      for (const fd of fds) fd.host.destroy();
      rmSync(root,{recursive:true,force:true});
      throw error;
    } finally {
      for (const fd of raw) closeSync(fd);
    }
    this.input = fds[0].host;
    const streamsClosed = Promise.all(fds.map(({host}) => {
      host.on('error', e => this.fail(e));
      return new Promise(resolve => host.once('close', resolve));
    }));
    let diagnostic = '';
    const decoder = new TextDecoder();
    fds[2].host.on('data', b => {
      diagnostic = (diagnostic + b.toString()).slice(-1024);
      stderr.write(decoder.decode(b,{stream:true}));
    });
    const childClosed = new Promise(resolve => this.child.once('close', (code, sig) => {
      this.fail(new Error('Bot exited (' + (sig ?? code) + '): ' + diagnostic));
      for (const fd of fds) fd.host.destroy();
      resolve();
    }));
    this.closed = Promise.all([childClosed, streamsClosed]).then(() => rmdirSync(root));
    this.child.on('error', e => this.fail(e));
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
    if (!this.input.writable || this.child.exitCode !== null || this.child.signalCode !== null) {
      throw Error('Bot input is closed');
    }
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
    this.input.destroy();
    this.child.kill('SIGKILL'); // unshare --kill-child also tears down the PID namespace
    await this.closed;
  }
}
