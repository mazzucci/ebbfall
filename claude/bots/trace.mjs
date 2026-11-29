// Sparring readers expect the completed match span first. Spool child spans as each
// decision finishes, then publish the complete JSONL with a same-directory rename.
import { appendFileSync, createReadStream, createWriteStream, renameSync, rmSync, writeFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

export const span = bytes => randomBytes(bytes).toString('hex');
export const now = () => String(BigInt(Date.now()) * 1000000n);

export class Trace {
  constructor(out, match) {
    this.match = match;
    this.path = join(out,match.match_id + '.jsonl');
    this.spool = this.path + '.decisions';
    this.round = 0;
    writeFileSync(this.spool,'',{flag:'wx'});
  }

  decision(type, tick) {
    const m = this.match;
    return {name:'ebbfall.decision',trace_id:m.trace_id,parent_span_id:m.span_id,span_id:span(8),
      match_id:m.match_id,round:this.round++,observed_tick:tick,type,start_time_unix_nano:now(),attempts:[]};
  }

  record(decision) {
    decision.end_time_unix_nano = now();
    appendFileSync(this.spool,JSON.stringify(decision) + '\n');
  }

  async finish() {
    const tmp = this.path + '.tmp';
    this.match.end_time_unix_nano = now();
    try {
      writeFileSync(tmp,JSON.stringify(this.match) + '\n',{flag:'wx'});
      await pipeline(createReadStream(this.spool),createWriteStream(tmp,{flags:'a'}));
      renameSync(tmp,this.path);
    } finally {
      rmSync(tmp,{force:true});
      rmSync(this.spool,{force:true});
    }
    return this.path;
  }
}
