// Fixed v1 limits, recorded alongside the configurable per-match limits.
export const limits = {
  turnTicks: 16,
  ticksPerSecond: 30,
  stateBytes: 65536,
  lineBytes: 131072,
  sourceBytes: 32 * 1024 * 1024,
  sandboxStartupMs: 10000,
  tempMiB: 16,
  addressSpaceMiB: 4096,
  fileDescriptors: 64,
  nodeOldSpaceMiB: 64,
  stderrLines: 50,
  stderrLineChars: 500,
  // a process's init and its first turn after: at least this long (ms), whatever the match's deadline
  firstDeadlineMs: 2000
};
