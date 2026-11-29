import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { seatTools } from './tools.mjs';

const disabled = ['shell_tool', 'unified_exec', 'shell_snapshot', 'view_image', 'apps', 'plugins', 'hooks',
  'browser_use', 'computer_use', 'multi_agent', 'multi_agent_v2', 'image_generation', 'memories',
  'workspace_dependencies', 'skill_search', 'tool_suggest', 'code_mode', 'code_mode_host',
  'sleep_tool', 'goals', 'remote_plugin', 'in_app_browser', 'in_app_local_automation'];

// Shell and patch tools are also model-catalog capabilities. Keep the CLI's model settings,
// but remove its coding tools before starting the first turn. Only read the built-in catalog.
export function prepareCodex(cwd, requestedModel, transport) {
  let models;
  try {
    const output = execFileSync('codex', ['debug', 'models', '--bundled'], {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000, maxBuffer: 16 * 1024 * 1024,
    });
    models = JSON.parse(output).models;
  } catch { throw new Error('Codex could not load its bundled model catalog'); }
  const restricted = seatModel(models, requestedModel);
  const catalog = join(dirname(cwd), 'seat-model.json');
  writeFileSync(catalog, JSON.stringify({ models: [restricted] }), { mode: 0o600 });
  // --ignore-user-config belongs to exec. Give the offline MCP inventory the same empty user
  // configuration, so additional system-configured servers cause a failure before a model call.
  const home = mkdtempSync(join(dirname(cwd), 'mcp-config-'));
  try {
    const listed = execFileSync('codex', ['mcp', 'list', '--json', ...mcpArgs(cwd, transport),
      '--disable', 'apps', '--disable', 'plugins'], {
      cwd, env: { ...process.env, CODEX_HOME: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000,
    });
    const active = JSON.parse(listed).filter(s => s.enabled);
    const server = active[0];
    if (active.length !== (transport ? 1 : 0) || (transport && (server.name !== 'ebbfall' ||
        server.transport.type !== 'stdio' || server.transport.command !== transport.command ||
        JSON.stringify(server.transport.args) !== JSON.stringify(transport.args)))) throw new Error();
  } catch { throw new Error('Codex MCP configuration isolation check failed'); }
  finally { rmSync(home, { recursive: true, force: true }); }
  return { model: restricted.slug, defaultEffort: models.find(m => m.slug === restricted.slug)?.default_reasoning_level, catalog };
}

export function seatModel(models, requestedModel) {
  const entry = models.find(m => m.slug === requestedModel) ?? models[0];
  if (!entry) throw new Error('Empty Codex model catalog');
  const model = requestedModel ?? entry.slug;
  return { ...entry, slug: model, shell_type: 'disabled', apply_patch_tool_type: null,
    tool_mode: null, experimental_supported_tools: [], supports_search_tool: false, node_repl_disabled: true,
    include_skills_usage_instructions: false, include_apps_usage_instructions: false, include_plugin_usage_instructions: false };
}

function mcpArgs(cwd, transport) {
  if (!transport) return ['-c', 'mcp_servers={}'];
  const entries = Object.entries(transport.env).map(([key, value]) => key + '=' + JSON.stringify(value));
  const server = ['command=' + JSON.stringify(transport.command), 'args=' + JSON.stringify(transport.args),
    'env={' + entries.join(',') + '}', 'enabled_tools=' + JSON.stringify(seatTools.map(t => t.name)), 'required=true'];
  return ['-c', 'projects.' + JSON.stringify(cwd) + '.trust_level="trusted"',
    '-c', 'mcp_servers={ebbfall={' + server.join(',') + '}}'];
}

// Inline TOML keeps the installed user's servers and repo config out of the game. Never use "resume --last".
export function codexArgs({ cwd, model, effort, transport, thread, catalog, instructions }) {
  const args = ['exec', '--ignore-user-config', '--ignore-rules', '--strict-config', '--sandbox', 'read-only',
    '--cd', cwd, '--skip-git-repo-check', '--json', '-c', 'approval_policy="never"',
    '-c', 'web_search="disabled"', '-c', 'shell_environment_policy.inherit="none"',
    '-c', 'project_doc_max_bytes=0', '-c', 'skills.include_instructions=false', '-c', 'cloud.skills.enabled=false',
    '-c', 'tools.update_plan.enabled=false', '-c', 'tools.experimental_request_user_input.enabled=false',
    '-c', 'model_catalog_json=' + JSON.stringify(catalog), '--enable', 'skip_host_skill_discovery'];
  for (const feature of disabled) args.push('--disable', feature);
  if (instructions) args.push('-c', 'developer_instructions=' + JSON.stringify(instructions));
  if (model) args.push('--model', model);
  if (effort) args.push('-c', 'model_reasoning_effort=' + JSON.stringify(effort));
  args.push(...mcpArgs(cwd, transport));
  if (!transport) args.push('--ephemeral');
  if (thread) args.push('resume', thread);
  return [...args, '-'];
}

export function codexResult(output, transport, expired = false) {
  let thread, usage, message, completed = false, failed = false;
  // A deadline may cut the final line in the middle of a JSON event.
  const lines = output.split('\n');
  if (expired && lines.at(-1)) {
    try { JSON.parse(lines.at(-1)); } catch { lines.pop(); }
  }
  for (const line of lines.filter(Boolean)) {
    let event;
    try { event = JSON.parse(line); } catch { throw new Error('Invalid codex exec JSON event'); }
    if (event.type === 'thread.started') thread = event.thread_id;
    if (event.type === 'turn.completed') {
      completed = true;
      usage = event.usage;
    }
    if (event.type === 'turn.failed') failed = true;
    const item = event.item;
    if (item?.type === 'agent_message' && event.type === 'item.completed') message = item.text;
    if (item && !['agent_message', 'reasoning', 'error'].includes(item.type)) {
      const allowed = transport && item.type === 'mcp_tool_call' && item.server === 'ebbfall' && seatTools.some(t => t.name === item.tool);
      if (!allowed) failed = true;
    }
  }
  return { thread, usage, message, completed: completed && !failed };
}
