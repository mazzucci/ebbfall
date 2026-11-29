// Both headless drivers run Claude with these limits. The MCP config is either JSON or a path.
export function claudeFlags(config, tools) {
  return [
    '--mcp-config', config,
    '--strict-mcp-config',
    '--tools', '',
    '--allowedTools', tools.join(','),
    '--permission-mode', 'dontAsk',
    '--permission-prompts', 'none',
    '--setting-sources', 'project',
    '--disable-slash-commands',
    '--no-chrome',
  ];
}
