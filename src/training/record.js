export function buildRecord(game, result, { input, device, map, build }, stagedTest = false) {
  // Read synchronously. A rematch frees this WASM world while compression is in flight.
  const replay = game.replayInputs(stagedTest);
  if (!replay) return null;
  const { setup, commands, deltas, ticks } = JSON.parse(replay);
  return { setup: { ...setup, map }, commands, deltas, ticks, result, build, input, device };
}

export async function gzip(record) {
  const json = new Blob([JSON.stringify(record)]);
  return new Response(json.stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
}
