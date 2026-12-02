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
  let state = m.state;
  if (m.type === 'init') state = {...state,seat:m.seat,profile:m.profile.name};
  if (mode === 'concede' && m.type === 'init') orders = [{op:'concede'}];
  if (mode === 'report-start' && m.type === 'turn') {
    const {tx,ty} = m.obs.buildings[0];
    return console.log(JSON.stringify({orders:m.state.seat === 1 ? [{op:'concede'}] : [],state,notes:JSON.stringify([tx,ty])}));
  }
  if (mode === 'pace' && m.type === 'turn') {
    if (state.profile !== 'easy') throw Error('Expected easy profile');
    orders = [{op:'setRetreat',on:true}];
  }
  if (mode === 'attention' && m.type === 'turn') {
    const u = m.obs.units[0];
    const targetX = m.tick === 16 ? u.x : (u.x + 1024) % 3072;
    orders = [{op:'groupAttackMove',units:m.obs.units.map(member => member.id),x:targetX,y:u.y}];
  }
  if (mode === 'far-move') {
    if (m.type === 'init') state.mapWidth = m.staticMap.width * m.staticMap.tileSize;
    else {
      const unit = m.obs.units[0], base = m.obs.buildings[0];
      if (m.tick === 16) orders = [{op:'move',unit:unit.id,x:state.mapWidth-1-base.x,y:base.y}];
      if (m.tick === 48) orders = [{op:'queue',bldg:base.id,kind:'harvester'}];
      if (m.tick === 80) orders = [{op:'move',unit:unit.id,x:base.x,y:base.y}];
    }
  }
  if (mode === 'duel') {
    if (m.type === 'init') fs.writeFileSync('/tmp/seat',String(m.seat));
    else {
      if (fs.readFileSync('/tmp/seat','utf8') !== String(state.seat)) throw Error('Shared /tmp');
      if (m.obs.units.some(u => u.seat !== state.seat) || m.obs.visibleUnits.length) throw Error('Wrong sight');
      if (m.tick === 16) orders = [{op:'hold',unit:m.obs.units[0].id}];
      const receiptTick = state.profile === 'master' ? 32 : 48;
      if (m.tick === receiptTick && (m.receipts.length !== 1 || !m.receipts[0].ok)) throw Error('Wrong receipt');
      if (m.tick < receiptTick && m.receipts.length) throw Error('Early receipt');
      if (state.seat === 1 && m.tick === 64) orders = [{op:'concede'}];
    }
  }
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
    } else if (m.tick === 48) orders = [{op:'concede'}];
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
  function respond() { console.log(JSON.stringify({orders,state:{...state,n:n+1},notes:mode === 'timeout' ? 'restored ' + n : mode})); }
});
