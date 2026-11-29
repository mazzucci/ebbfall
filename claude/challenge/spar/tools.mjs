import { INTENTS, CODE_MAX } from '../lib/common.mjs';

function tool(name, description, properties) {
  return { name, description, inputSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false } };
}
const match_id = { type: 'string' };
export const seatTools = [
  tool('read_state', 'Read your frozen seat digest, round, phase and canonical plan.', { match_id }),
  tool('submit_order', 'At the opening send plan fields only. Later send changed fields and ordered intents. For a pass send "" and []. Retry with the same request ID.', {
    match_id, round: { type: 'integer', minimum: 1 }, request_id: { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,80}$' },
    fields: { type: 'string', maxLength: CODE_MAX, description: 'Plan code such as 1.w14.f6m, or empty.' },
    intents: { type: 'array', items: { enum: INTENTS } }, reason: { type: 'string', minLength: 1, maxLength: 140 },
  }),
  tool('wait_for_update', 'Wait for the next seat decision or match end. Start at cursor 0. Timeout preserves the cursor.', {
    after_cursor: { type: 'integer', minimum: 0 }, timeout_s: { type: 'integer', minimum: 0, maximum: 60 },
  }),
];
