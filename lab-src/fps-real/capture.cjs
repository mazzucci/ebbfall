const {chromium}=require('playwright-core');
const fs=require('fs'),path=require('path');
const root=path.resolve('public'),out=path.resolve('target/fps-real',process.env.ROUND||'');
const mobile=process.argv.includes('touch'),classic=process.argv.includes('classic');
fs.mkdirSync(out,{recursive:true});
(async()=>{
const env={...process.env,TMPDIR:path.resolve('target/fps-real/tmp')};
if(fs.existsSync('/tmp/ebbfall-ipc.so'))env.LD_PRELOAD='/tmp/ebbfall-ipc.so';
const browser=await chromium.launch({env,timeout:25000,args:['--no-zygote','--disable-frame-rate-limit','--disable-gpu-vsync','--single-process','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows','--enable-unsafe-swiftshader','--use-angle=swiftshader','--disable-crash-reporter']});
const page=await browser.newPage({viewport:mobile?{width:844,height:390}:{width:1280,height:720},hasTouch:mobile,isMobile:mobile});
page.setDefaultTimeout(180000);
page.on('requestfailed',req=>console.error('request failed',req.url(),req.failure()));
page.on('pageerror',e=>console.error('ERROR',e.message,e.stack));
page.on('console',m=>console.log(m.text().slice(0,2000)));
page.on('crash',()=>{console.error('page crash');process.exit(1)});
let bytes=0;
const mime={'.gltf':'model/gltf+json','.glb':'model/gltf-binary','.jpg':'image/jpeg','.png':'image/png','.js':'text/javascript','.css':'text/css','.html':'text/html'};
await page.route('**/*',route=>{
 const pathname=new URL(route.request().url()).pathname;
 const file=path.resolve(root,'.'+pathname+(pathname.endsWith('/')?'index.html':''));
 if(!file.startsWith(root+'/')||!fs.existsSync(file)){console.log('missing',file);return route.abort()}
 let data=fs.readFileSync(file);
 bytes+=data.length;
 if(process.env.DRAFT&&file.endsWith('/world.js'))data=data.toString()
   .replace('4096','1024').replace('i<3200','i<950').replace('i<150','i<46')
   .replace('mesh.castShadow=mesh.receiveShadow=true;\n    scene.add(mesh);','mesh.receiveShadow=true;\n    scene.add(mesh);');
 if(process.argv.includes('crew')&&file.endsWith('/world.js'))data=data.toString().replace('landscape(scene);','').replace('forest(scene,rand,ground);','');
 if(process.env.DRAFT&&file.endsWith('/horizon.js'))data=data.toString().replace('j<340','j<165');
 if(process.env.DRAFT&&file.endsWith('/assets.js'))data=data.toString().replaceAll(/anisotropy=\d/g,'anisotropy=1');
 if(process.env.DRAFT&&file.endsWith('/rifle.js'))data=data.toString().replace('2048','1024');
 if(file.endsWith('/main.js')){
   if(mobile)data=data.toString().replace('resize();\ndraw();','resize();');
   if(process.env.DRAFT)data=data.toString().replace('resize();\ndraw();','resize();').replace('antialias:true','antialias:false');
   data=data.toString().replaceAll('requestAnimationFrame(frame);','')+'\n'+fs.readFileSync(__dirname+'/controls.js','utf8');
 }
 return route.fulfill({body:data,headers:{'Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self'"},contentType:mime[path.extname(file)]||'application/octet-stream'});
});
await page.addInitScript(()=>{let seed=317;Math.random=()=>((seed=seed*16807%2147483647)/2147483647)});
console.log('launch',new Date());
await page.goto('http://localhost/lab/'+(classic?'fps':'fps-real')+'/');
console.log('loaded',new Date());
await page.evaluate(()=>{import('./main.js').catch(e=>console.error(e.message,e.stack))});
await page.waitForFunction(()=>!!window.lab,null,{polling:250});
console.log('ready',bytes,new Date());
const prefix=(classic?'stylized-':'')+(mobile?'touch':'desktop')+'-';
async function pic(name){
 if(name!=='start'||classic)await page.evaluate(()=>{lab.updateHUD();lab.draw()});
 await page.screenshot({path:out+'/'+prefix+name+'.png'});
 console.log(name,new Date(),await page.evaluate(()=>lab.state));
}
if(!mobile&&!process.env.DRAFT)await pic('start');
await page.evaluate(()=>document.querySelector('#start').click());
await page.evaluate(()=>{lab.next(3);lab.run(2.66)});
if(process.argv.includes('details')||process.argv.includes('crew')){
 if(!process.argv.includes('crew')){
 await page.evaluate(()=>{lab.run(.44);lab.pose(.29,-.064)});
 await pic('rider');
 await page.evaluate(()=>{lab.pose(-.26,-.12);lab.view();lab.player.z=-1.5});
 await pic('chase');
 await page.evaluate(()=>{lab.view();lab.player.x=4.32;lab.player.z=2.13;lab.pose(2.43,-.04)});
 await pic('center');
 }
 await page.evaluate(()=>{lab.reset();document.querySelector('#start').click();lab.next(5);lab.run(3.24);
   const gun=lab.enemies.find(e=>e.type==='cannon');
   Object.assign(lab.player,{x:gun.x+2.83,z:gun.z+4.2,y:gun.y,yaw:.593,pitch:-.141});
 });
 await pic('cannon');
 await page.evaluate(()=>{
   lab.reset();document.querySelector('#start').click();
   const press=code=>window.dispatchEvent(new KeyboardEvent('keydown',{code}));
   press('KeyW');lab.run(.15);
   if(!(lab.player.z<-.8))throw Error('Movement failed');
   press('KeyV');press('KeyE');
   if(!lab.state.third||lab.state.pulseCD!==8)throw Error('View or pulse failed');
   press('Escape');
   if(lab.state.mode!=='paused')throw Error('Pause failed');
   document.querySelector('#start').click();
   lab.player.hp=0;lab.run(.1);
   if(lab.state.mode!=='end'||document.querySelector('#reason').textContent!=='Android offline')throw Error('Loss failed');
   document.querySelector('#again').click();
   if(lab.state.wave!==1||lab.state.hp!==100||lab.state.bp!==100)throw Error('Replay failed');
   console.log('Movement, view, pulse, pause, Android loss and replay passed');
 });
 process.exit(0);
}
await pic('wave3');
if(!mobile){
 await page.evaluate(()=>lab.view());
 await pic('chase');
 await page.evaluate(()=>{lab.view();lab.pose(Math.PI,.058)});
 await pic('base');
 if(process.argv.includes('extra')){
  await page.evaluate(()=>{lab.pose(0,-.072);lab.next(5);lab.run(3.5)});
  await pic('wave5');
  await page.evaluate(()=>{lab.run(90)});
  await pic('end');
  console.log('replay',await page.evaluate(()=>{document.querySelector('#again').click();return lab.state}));
 }
}
process.exit(0);
})().catch(e=>{console.error(e.message.slice(0,1800));process.exit(1)})
