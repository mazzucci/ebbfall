// Protocol fixture. State and receipts must survive between requests.
const fs = require('node:fs');
const readline = require('node:readline');
const mode = process.argv[2];
readline.createInterface({input:process.stdin}).on('line',line => {
  const m = JSON.parse(line);
  if (mode === 'invalid') return console.log('{');
  if (mode === 'crash') process.exit(7);
  if (mode === 'oversize') return console.log(JSON.stringify({orders:[],state:{x:'x'.repeat(65536)}}));
  if (mode === 'timeout' && m.tick === 16) {
    setTimeout(() => console.log(JSON.stringify({orders:[{op:'concede'}],state:{}})),10000);
    return;
  }
  let orders = [];
  const n = m.state.n ?? 0;
  if (mode === 'cap' && m.tick === 16) {
    orders = Array.from({length:6}, () => ({op:'hold',unit:999999}));
  }
  if (mode === 'state' && m.type === 'turn') {
    if (n !== m.tick/16) throw Error('State round trip failed');
    if (m.tick === 16) orders = [{op:'stop',unit:m.obs.units[0].id}, {op:'hold',unit:999999},
      {op:'queue',bldg:m.obs.buildings[0].id,kind:'trooper'}];
    else if (m.tick === 32) {
      if (m.receipts.length !== 3 || !m.receipts[0].ok || m.receipts[1].ok || m.receipts[2].ok) throw Error('Wrong receipts');
      orders = [{op:'concede'}];
    }
  }
  if (mode === 'isolation') {
    if (process.cwd() !== '/bot' || fs.existsSync('/etc/passwd') || fs.existsSync('/proc')) throw Error('Host filesystem exposed');
    try { fs.writeFileSync('/bot/output','x'); throw Error('Bot directory writable'); } catch (e) { if (e.code !== 'EROFS') throw e; }
    fs.writeFileSync('/tmp/output','x');
    const socket = require('node:dgram').createSocket('udp4');
    socket.on('error',e => { if (e.code !== 'EPERM') throw e; respond(); });
    socket.bind(0,() => { throw Error('Socket unexpectedly created'); });
    return;
  }
  respond();
  function respond() { console.log(JSON.stringify({orders,state:{n:n+1},notes:mode === 'timeout' ? 'restored ' + n : mode})); }
});
