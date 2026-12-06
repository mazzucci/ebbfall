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
  // (a slow start: its init and its first turn answer after 600 ms, every later turn at once)
  if (mode === 'slow-start' && (m.type === 'init' || m.tick === 16)) {
    setTimeout(() => console.log(JSON.stringify({orders:[],state:m.state})),600);
    return;
  }
  let orders = [];
  let state = m.state;
  if (m.type === 'init') state = {...state,seat:m.seat,profile:m.profile.name};
  if (mode === 'concede' && m.type === 'init') orders = [{op:'concede'}];
  if (mode === 'report-start' && m.type === 'init') state.starts = m.staticMap.starts;
  if (mode === 'report-start' && m.type === 'turn') {
    const {tx,ty} = m.obs.buildings[0];
    const notes = JSON.stringify({home:[tx,ty],starts:state.starts.map(s => [s.seat,s.tx,s.ty])});
    return console.log(JSON.stringify({orders:m.state.seat === 1 ? [{op:'concede'}] : [],state,notes}));
  }
  if (mode === 'prices' && m.type === 'init') {
    const {buildings:{eclipse},consts:{pop_max,grid_max}} = m.staticMap.definitions;
    const notes = JSON.stringify({cost:eclipse.cost[0],build:eclipse.build,pop_max,grid_max});
    return console.log(JSON.stringify({orders:[],state,notes}));
  }
  if (mode === 'stderr') {
    const turn = m.type === 'init' ? 0 : m.tick / 16;
    for (let i = 0; i < 30; i++) process.stderr.write('turn ' + turn + ' line ' + i + '\r\n');
    process.stderr.write('x'.repeat(2000) + '\n');
    process.stderr.write('end of turn ' + turn + '\n');
  }
  if (mode === 'friction' && m.type === 'turn') {
    // argv: the depot's tile, free and in sight at the start. Notes report what the receipts and units say.
    const [tx,ty] = process.argv.slice(3).map(Number);
    const hq = m.obs.buildings.find(b => b.kind === 'core');
    const depot = m.obs.buildings.find(b => b.kind === 'depot');
    const rally = {op:'rally',bldg:hq.id,x:0,y:hq.y};
    if (m.tick === 16) {
      state.builder = m.obs.units.find(u => u.kind === 'harvester').id;
      state.walker = m.obs.units.find(u => u.kind === 'harvester' && u.id !== state.builder).id;
      orders = [{op:'place',kind:'depot',tx,ty}, rally];
    }
    if (m.tick === 48) orders = [rally, {...rally,x:5}];
    if (m.tick === 80) orders = [{op:'rally',bldg:hq.id,x:hq.x,y:hq.y}];
    if (m.tick === 112) orders = [{op:'rally',bldg:hq.id,x:hq.x,y:hq.y}, {op:'attackMove',unit:state.walker,x:hq.x,y:hq.y-96}];
    if (m.tick > 112 && !state.placed && m.obs.resources[0] >= 100) {
      state.placed = m.tick;
      orders = [{op:'place',kind:'depot',tx,ty,builder:state.builder}];
    }
    const builder = m.obs.units.find(u => u.id === state.builder);
    const report = {receipts:m.receipts, rally:hq.rally, depot:depot && depot.done, builder:builder.task.type,
      starts:m.state.starts, home:[hq.tx,hq.ty]};
    return console.log(JSON.stringify({orders,state,notes:JSON.stringify(report)}));
  }
  if (mode === 'friction' && m.type === 'init') state.starts = m.staticMap.starts;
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
