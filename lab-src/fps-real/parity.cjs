// Fail if the presentation fork drifts from the original game logic.
const fs=require('fs'),assert=require('node:assert/strict');
const code=dir=>fs.readFileSync('public/lab/'+dir+'/main.js','utf8');
const original=code('fps'),real=code('fps-real');
for(const [start,end] of [
  ['function resize()', 'const shadows=batch('],
  ['const trails=batch(', 'function draw()'],
  ['let lastMode,last=performance.now()', '\nreset();']
]){
  const section=s=>s.slice(s.indexOf(start),s.indexOf(end,s.indexOf(start)));
  assert(section(original).length>100);
  assert.equal(section(original),section(real));
}
for(const dir of ['fps','fps-real']){
  const world=fs.readFileSync('public/lab/'+dir+'/world.js','utf8');
  if(dir==='fps')globalThis.ground=world.match(/export const ground=.*;/)[0];
  else assert.equal(world.match(/export const ground=.*;/)[0],ground);
}
console.log('Controls, audio, simulation, hit tests, wave logic, ground and frame timing match.');
