// Shared sequence poll. Unrelated events wake the predicate without completing the wait.
export function longPoll(polls, pick, milliseconds, connection) {
  return new Promise(resolve => {
    function finish(value) {
      clearTimeout(timer);
      polls.delete(wake);
      connection?.off('close', cancel);
      resolve(value);
    }
    function wake() {
      const value = pick();
      if (value) finish(value);
    }
    const cancel = () => finish(null);
    const timer = setTimeout(cancel, milliseconds);
    polls.add(wake);
    connection?.once('close', cancel);
    wake();
  });
}
