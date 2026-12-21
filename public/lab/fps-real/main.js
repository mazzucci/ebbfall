import * as T from '../fps/vendor/three.module.js';
import {V,group,batch} from '../fps/shapes.js';
import {load} from './assets.js';
import {world,ground} from './world.js';
import {army,android,dataCenter} from './units.js';
import {rifle} from './rifle.js';

const $=s=>document.querySelector(s), field=$('#field');
const touch=matchMedia('(pointer:coarse)').matches||navigator.maxTouchPoints>0;
document.body.classList.toggle('touch',touch);
const renderer=new T.WebGLRenderer({canvas:field,antialias:true,alpha:false});
renderer.setPixelRatio(Math.min(devicePixelRatio,touch?1.5:2));
renderer.shadowMap.enabled=true;
renderer.shadowMap.type=T.PCFShadowMap;
renderer.autoClear=false;
renderer.toneMapping=T.ACESFilmicToneMapping;
renderer.toneMappingExposure=1.04;
renderer.outputColorSpace=T.SRGBColorSpace;
await load(renderer);
const scene=new T.Scene(),camera=new T.PerspectiveCamera(60,1,.045,320);
const sky=world(scene),units=army(scene),hero=android(scene),chip=dataCenter(scene),weapon=rifle(scene);
function resize(){
  renderer.setSize(innerWidth,innerHeight,false);
  camera.aspect=innerWidth/innerHeight;
  camera.updateProjectionMatrix();
  if(touch&&innerHeight>innerWidth)pause();
  lastMode=null;
}
addEventListener('resize',resize);

const clamp=T.MathUtils.clamp,TAU=Math.PI*2;
const base={x:0,z:7},player={},keys=new Set(),joy=V();
const enemies=[],shots=[],sparks=[];
const direction=V(),right=V(),aim=V(),v=V(),up=V(0,1,0);
const stats={
  guard:{health:95,speed:1.61,reach:1.55,damage:8,period:1.44},
  archer:{health:66,speed:1.49,reach:12,damage:7,period:3.24},
  knight:{health:169,speed:5.1,reach:2.82,damage:15,period:1.88},
  cannon:{health:310,speed:1.22,reach:18,damage:20,period:4.48}
};
let mode='ready',wave,elapsed,worldTime=0,kills,waveTime,breather,queue=[],third=false;
let firing=false,cooldown,pulseCD,recoil,flash,hit,injury,messageTime,stickId,lookId,fireId,lx,ly;
const centerBounds=new T.Box3(V(-2.36,-.5,5.08),V(2.36,2.9,8.92));
const distance=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);
const clock=t=>Math.floor(t/60)+':'+String(Math.floor(t%60)).padStart(2,'0');
const viewBtn=$('#camera'),intro=$('#intro'),start=$('#start'),pulseBtn=$('#pulse');
const health=$('#hp'),integrity=$('#integrity'),hpText=$('#hpText'),baseText=$('#baseText'),
  hitIcon=$('#hit'),hurt=$('#damage'),notice=$('#notice'),timer=$('#time'),score=$('#kills');
function updateHUD(){
  const hp=Math.max(0,Math.ceil(player.hp)),bp=Math.max(0,Math.ceil(base.hp));
  health.style.width=hp+'%';
  integrity.style.width=bp+'%';
  hpText.textContent=hp;
  baseText.textContent=bp;
  timer.textContent=clock(elapsed);
  score.textContent=kills;
  pulseBtn.classList.toggle('cool',pulseCD>0);
  pulseBtn.querySelector('b').textContent=Math.ceil(pulseCD)+'s';
  hitIcon.style.opacity=clamp(hit*10,0,1);
  hurt.style.opacity=clamp(injury*3,0,1);
  notice.style.opacity=clamp(messageTime*2,0,1);
}
function announce(s,duration=2) {
  notice.textContent=s;
  messageTime=duration;
}
function spawn(type,x,z,target) {
  const e={type,x,z,y:ground(x,z),target,phase:Math.random()*TAU,flash:0,
    hp:stats[type].health, vx:0,vz:0,stun:0,fall:0,swing:0,dying:0,
    moving:1,yaw:Math.atan2(target.x-x,target.z-z),timer:.65+Math.random()*.7,wind:0};
  enemies.push(e);
}
function newWave(){
  wave++;
  waveTime=0;
  breather=-1;
  $('#wave').textContent=String(wave).padStart(2,'0');
  if(wave===1) {
    for(const [type,x,z,b] of [['guard',-2.04,-8.5],['guard',2.85,-11.1,1],['archer',-5.17,-13.62],
      ['archer',5.32,-15.4,1],['guard',.32,-16.8]])spawn(type,x,z,b?base:player);
    return;
  }
  announce(wave===3?'Knights charging!':wave===5?'Cannon approaching!':'Wave '+wave);
  player.hp=Math.min(100,player.hp+15);
  base.hp=Math.min(100,base.hp+6);
  const count=Math.min(24,4+wave*2);
  for(let i=0;i<count;i++) {
    let type=i%3===1?'archer':'guard';
    if(wave>=3&&(i===0||i===2||i>5&&i%5===1&&wave>=4))type='knight';
    if(wave>=5&&(i===3||wave>=8&&i===8))type='cannon';
    const x=i===0?-4.6:i===2?4.7:((i*3.77+wave)%15)-7.5;
    queue.push({type,x,z:-20.7-(i%3)*1.17,time:i<5?i*.12:1+(i-5)*.93,
      target:type==='cannon'||i%4===2||i%4===3?base:player});
  }
}
function clearInputs(){
  keys.clear();
  firing=false;
  joy.set(0,0,0);
  stickId=lookId=fireId=null;
  $('#stick i').style.transform='';
}
function reset(){
  clearInputs();
  Object.assign(player,{x:0,z:0,y:0,yaw:0,pitch:-.072,hp:100,step:0,move:0});
  base.hp=100;
  elapsed=wave=kills=cooldown=pulseCD=recoil=flash=hit=injury=messageTime=0;
  shots.length=enemies.length=sparks.length=queue.length=0;
  ring.visible=tracer.visible=false;
  third=false;
  $('#over').hidden=true;
  $('#hud').hidden=false;
  $('#start strong').textContent=touch?'Tap to play':'Click to play';
  mode='ready';
  newWave();
  updateHUD();
}
function end(){
  mode='end';
  clearInputs();
  document.exitPointerLock?.();
  $('#hud').hidden=true;
  $('#over').hidden=false;
  $('#reason').textContent=base.hp<=0?'Data center destroyed':'Android offline';
  $('#survived').textContent='Survived '+clock(elapsed)+', wave '+wave;
}
function play(){
  if(mode==='end')reset();
  if(!touch&&!document.pointerLockElement) {
    field.requestPointerLock?.()?.catch(()=>announce('Click to capture mouse'));
  }
  soundOn();
  mode='play';
  intro.hidden=true;
}
function pause(){
  if(mode!=='play')return;
  mode='paused';
  clearInputs();
  intro.hidden=false;
  $('#start strong').textContent=touch?'Tap to resume':'Resume';
}
function view(){
  third=!third;
  lastMode=null;
  player.pitch=clamp(player.pitch+(third?-.078:.078),-1.14,1.11);
}
function look(dx,dy) {
  const sensitivity=touch ? .0043:.00234;
  player.yaw-=dx*sensitivity;
  player.pitch=clamp(player.pitch-dy*sensitivity,-1.14,1.11);
}
function trigger(){
  firing=true;
  if(cooldown<=0&&mode==='play'){
    cameraPose();
    fire();
  }
}
function input(){
  start.onclick=play;
  $('#again').onclick=play;
  viewBtn.onclick=view;
  pulseBtn.onpointerdown=e=>{
    e.preventDefault();
    if(mode!=='play'&&mode!=='end')play();
    pulse();
  };
  document.addEventListener('pointerlockchange',()=>{if(!document.pointerLockElement&&!touch)pause()});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()});
  window.addEventListener('blur',pause);
  window.addEventListener('keydown',e=>{
    if(e.repeat||mode==='end')return;
    keys.add(e.code);
    if(e.code==='KeyV')view();
    if(e.code==='Space'||e.code==='KeyE'){e.preventDefault();pulse()}
    if(e.code==='Escape')pause();
  });
  window.addEventListener('keyup',e=>keys.delete(e.code));
  field.onpointerdown=e=>{
    if(mode==='end'||e.button!==0)return;
    const active=mode==='play';
    if(!active)play();
    if(e.pointerType==='touch') {
      if(e.clientX>innerWidth*.45&&lookId==null){
        lookId=e.pointerId;lx=e.clientX;ly=e.clientY;
      }
    } else if(active){
      if(!document.pointerLockElement)field.requestPointerLock?.()?.catch(()=>{});
      trigger();
    }
  };
  $('#fire').onpointerdown=e=>{
    if(mode!=='play')play();
    fireId=e.pointerId;trigger();
  };
  const stick=$('#stick'),knob=$('#stick i');
  function moveStick(e) {
    const r=stick.getBoundingClientRect();
    joy.set(e.clientX-r.x-r.width/2,0,e.clientY-r.y-r.height/2).divideScalar(r.width*.38).clampLength(0,1);
    knob.style.transform='translate('+joy.x*32+'px,'+joy.z*32+'px)';
  }
  stick.onpointerdown=e=>{
    if(mode!=='play')play();
    stickId=e.pointerId;
    moveStick(e);
  };
  window.addEventListener('pointermove',e=>{
    if(mode!=='play')return;
    if(e.pointerId===stickId)moveStick(e);
    else if(e.pointerId===lookId) {
      look(e.clientX-lx,e.clientY-ly);
      lx=e.clientX;ly=e.clientY;
    } else if(e.pointerType==='mouse'&&(document.pointerLockElement||e.buttons))look(e.movementX,e.movementY);
  });
  function release(e){
    if(e.pointerId===fireId||e.pointerType==='mouse'){firing=false;fireId=null}
    if(e.pointerId===stickId){stickId=null;joy.set(0,0,0);knob.style.transform=''}
    if(e.pointerId===lookId)lookId=null;
  }
  window.addEventListener('pointerup',release);
  window.addEventListener('pointercancel',release);
  document.oncontextmenu=e=>e.preventDefault();
}
let audio;
function soundOn(){
  if(!window.AudioContext)return;
  audio??=new AudioContext();
  audio.resume();
}
function tone(freq,to,len,level,type='triangle') {
  if(!audio)return;
  const osc=audio.createOscillator(),gain=audio.createGain(),now=audio.currentTime;
  osc.type=type;
  osc.frequency.setValueAtTime(freq,now);
  osc.frequency.exponentialRampToValueAtTime(to,now+len);
  gain.gain.setValueAtTime(level,now);
  gain.gain.exponentialRampToValueAtTime(.0001,now+len);
  osc.connect(gain).connect(audio.destination);
  osc.start(now);
  osc.stop(now+len);
}

const fx=new T.MeshBasicMaterial({color:0x81ffff,transparent:true,depthWrite:false});
const tracer=new T.Mesh(new T.CylinderGeometry(.022,.011,1,6),fx);
const ring=new T.Mesh(new T.RingGeometry(.924,1,64),new T.MeshBasicMaterial({color:0x4fefff,side:T.DoubleSide,transparent:true,depthWrite:false}));
ring.rotation.x=-Math.PI/2;
scene.add(tracer,ring);
const bits=batch(scene,new T.OctahedronGeometry(.052),new T.MeshBasicMaterial(),320,false);
const shadows=batch(scene,new T.PlaneGeometry(2,2),new T.ShaderMaterial({
  transparent:true,depthWrite:false,
  vertexShader:`varying vec2 p;
    void main(){p=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);}`,
  fragmentShader:`varying vec2 p;
    void main(){gl_FragColor=vec4(.04,.025,.01,.54*pow(max(1.-dot(p,p),0.),2.));}`
}),128,false);
const trails=batch(scene,new T.ConeGeometry(1,1,5),new T.MeshBasicMaterial({
  color:0xff732e,transparent:true,opacity:.76,depthWrite:false
}),128,false);
const dummy=group();
function burst(x,y,z,color,n=8) {
  for(let i=0;i<n;i++){
    sparks.push({x,y,z,color:new T.Color(color),vx:Math.random()*5-2.5,vy:Math.random()*4,vz:Math.random()*5-2.5,life:.18+Math.random()*.33});
  }
}
function harm(e,amount,kx,kz){
  e.hp-=amount;
  e.flash=.102;
  const f=e.type==='cannon' ? .14:e.type==='knight' ? .63:1;
  e.vx=kx*f;e.vz=kz*f;
  if(e.hp<=0){
    e.dying=.001;
    kills++;
    burst(e.x,e.y+1.2,e.z,0xffc056,12);
    tone(730,1300,.164,.064);
  }
}
function pulse(){
  if(mode!=='play'||pulseCD>0)return;
  pulseCD=8;
  tone(220,38,.63,.38,'sawtooth');
  ring.position.set(player.x,player.y+.28,player.z);
  ring.visible=true;
  for(const e of enemies) {
    const d=distance(e,player);
    if(d>8||e.dying)continue;
    const k=19/Math.max(.1,d);
    harm(e,105,(e.x-player.x)*k,(e.z-player.z)*k);
    e.stun=1.22;
    e.wind=0;
  }
  for(let i=shots.length-1;i>=0;i--)if(distance(shots[i],player)<=8)shots.splice(i,1);
}
function cameraPose() {
  camera.rotation.set(player.pitch+recoil*.009,player.yaw,0,'YXZ');
  camera.getWorldDirection(direction);
  right.set(Math.cos(player.yaw),0,-Math.sin(player.yaw));
  camera.position.set(player.x,player.y+1.764,player.z);
  if(third) {
    camera.position.y+=.62;
    camera.position.addScaledVector(direction,-4.32).addScaledVector(right,1.21);
    camera.position.y=Math.max(camera.position.y,ground(camera.position.x,camera.position.z)+.48);
    // Shorten the boom if the camera would pass through the data center.
    const pivot=v.set(player.x,player.y+2.38,player.z);
    for(let f=.1;f<=1.01;f+=.1){
      const x=T.MathUtils.lerp(pivot.x,camera.position.x,f),z=T.MathUtils.lerp(pivot.z,camera.position.z,f);
      if(Math.abs(x)<2.62&&Math.abs(z-7)<2.28) {
        camera.position.lerp(pivot,1.1-f);
        break;
      }
    }
  } else camera.position.y+=Math.sin(player.step*2)*.033*player.move;
}
function fire(){
  cooldown=.151;
  flash=.087;
  recoil=1;
  tone(470,74,.12,.115,'sawtooth');
  tone(132,36,.177,.186);
  const ray=new T.Ray(camera.position,direction);
  const sphere=new T.Sphere();
  let nearest=55,victim=null;
  if(ray.intersectBox(centerBounds,v))nearest=camera.position.distanceTo(v);
  for(const e of enemies){
    if(e.dying)continue;
    const knight=e.type==='knight',cannon=e.type==='cannon';
    sphere.radius=(cannon ? .96:knight ? .768:.544)+(touch ? .145:0);
    for(const y of knight?[.82,1.61,2.32]:cannon?[.83]:[.51,1.034,1.56]) {
      sphere.center.set(e.x,e.y+y,e.z);
      if(ray.intersectSphere(sphere,v)) {
        const d=camera.position.distanceTo(v);
        if(d<nearest) {nearest=d;victim=e}
      }
    }
  }
  ray.at(nearest,aim);
  if(victim){
    harm(victim,34,direction.x*3,direction.z*3);
    hit=.143;
    hitIcon.style.color=victim.dying?'#ffac54':'white';
    tone(1370,830,.063,.065,'square');
    burst(...aim,0xffec98,6);
  } else if(nearest<55){
    burst(...aim,0x8eddfb,4);
  } else if(aim.y<ground(aim.x,aim.z)){
    for(let d=1;d<nearest;d+=.35){
      ray.at(d,aim);
      if(aim.y<ground(aim.x,aim.z))break;
    }
    burst(...aim,0xeec17e,4);
  }
  if(third)v.set(player.x,player.y+1.37,player.z).addScaledVector(right,-.24).addScaledVector(direction,1.16);
  else weapon.muzzlePosition(v,camera);
  tracer.position.copy(v).lerp(aim,.5);
  tracer.scale.y=v.distanceTo(aim);
  tracer.quaternion.setFromUnitVectors(up,v.copy(aim).sub(v).normalize());
  tracer.visible=true;
}
function hurtTarget(target,n) {
  target.hp-=n;
  if(target===player)injury=.42;
  else announce('Data center hit',1.1);
  tone(102,40,.259,.19);
}
function launch(e,d) {
  const ball=e.type==='cannon',target=e.target;
  const speed=ball?6.5:9.25, t=d/speed;
  const y=e.y+(ball?1.32:1.46),g=ball?2.7:3.75;
  const vx=(target.x-e.x)/t,vz=(target.z-e.z)/t;
  shots.push({type:ball?'ball':'arrow',x:e.x,y,z:e.z,vx,vz,
    vy:((target===player?player.y+1.14:1.51)-y)/t+g*t/2,
    yaw:Math.atan2(vx,vz),damage:stats[e.type].damage,g,age:0});
  if(ball){burst(e.x,y,e.z+1.35,0xffb632,18);tone(85,21,.52,.36,'sawtooth')}
  else tone(530,211,.11,.036);
}
function projectiles(dt) {
  for(let i=shots.length-1;i>=0;i--){
    const s=shots[i],ball=s.type==='ball';
    s.x+=s.vx*dt;s.y+=s.vy*dt;s.z+=s.vz*dt;
    s.vy-=s.g*dt;
    s.age+=dt;
    s.pitch=-Math.atan2(s.vy,Math.hypot(s.vx,s.vz));
    if(distance(s,player)<(ball ? .8:.55)&&Math.abs(s.y-player.y-1)<1.12)hurtTarget(player,s.damage);
    else if(Math.abs(s.x)<2.41&&Math.abs(s.z-7)<2&&s.y<3.56)hurtTarget(base,s.damage);
    else if(s.y>ground(s.x,s.z)&&s.age<5)continue;
    burst(s.x,s.y,s.z,ball?0xff9f50:0xeaca97,ball?22:5);
    shots.splice(i,1);
  }
}
function simulateEnemy(e,dt) {
  e.flash-=dt;
  if(e.dying){
    e.dying+=dt;
    e.fall=Math.min(1.53,4.2*e.dying)*(e.x<0?1:-1);
    e.y-=dt*Math.max(0,e.dying-.41)*6;
    return;
  }
  e.x+=e.vx*dt;e.z+=e.vz*dt;
  e.vx*=Math.exp(-dt*7);e.vz*=Math.exp(-dt*7);
  const s=stats[e.type],target=e.target,dist=Math.max(.01,distance(e,target));
  const reach=s.reach+(target===base?1.84:0);
  const speed=s.speed*Math.min(1.65,1+(wave-1)*.035);
  e.yaw=Math.atan2(target.x-e.x,target.z-e.z);
  e.timer-=dt;e.stun-=dt;
  e.moving=0;
  e.swing=Math.max(0,e.swing-dt*3.9);
  if(e.stun<=0) {
    if(e.wind>0) {
      e.wind-=dt;
      e.swing=-.39;
      if(e.wind<=0){
        e.swing=1;
        if(e.type==='archer'||e.type==='cannon')launch(e,dist);
        else if(dist<reach+.54)hurtTarget(target,s.damage);
        e.timer=s.period;
      }
    } else if(dist>reach) {
      const step=Math.min(dist-reach,speed*dt);
      e.x+=Math.sin(e.yaw)*step;e.z+=Math.cos(e.yaw)*step;
      e.moving=1;
      e.phase+=step*(e.type==='knight'?2.24:4.91);
    } else if(e.timer<=0)e.wind=e.type==='cannon' ? .64:.286;
  }
  for(const o of enemies){
    if(o===e||o.dying)continue;
    const d=distance(e,o),min=e.type==='knight'||o.type==='knight'?1.5:1.02;
    if(d<min&&d>.001) {
      const push=.5*(min-d)/d;
      e.x+=(e.x-o.x)*push;e.z+=(e.z-o.z)*push;
    }
  }
  // A mounted charge settles into a standing pose as the rider reaches melee range.
  e.y=ground(e.x,e.z)+Math.abs(Math.cos(e.phase))*(e.type==='knight' ? .15:.061)*e.moving;
}
function step(dt) {
  elapsed+=dt;waveTime+=dt;
  cooldown-=dt;pulseCD-=dt;flash-=dt;hit-=dt;injury-=dt;messageTime-=dt;
  recoil*=Math.exp(-dt*20);
  if(flash<=0)tracer.visible=false;
  if(ring.visible) {
    const t=(8-pulseCD)/.54;
    ring.visible=t<1;
    ring.scale.setScalar(8*Math.sqrt(t));
    ring.material.opacity=1-t;
    ring.position.y=player.y+.34-t*.171;
  }
  while(queue.length&&queue[0].time<=waveTime){
    const e=queue.shift();
    spawn(e.type,e.x,e.z,e.target);
  }
  v.set(joy.x+keys.has('KeyD')-keys.has('KeyA'),0,joy.z+keys.has('KeyS')-keys.has('KeyW')).clampLength(0,1);
  player.move=v.length();
  player.step+=dt*8*player.move;
  v.applyAxisAngle(up,player.yaw);
  player.x=clamp(player.x+v.x*dt*6.5,-12,12);
  player.z=clamp(player.z+v.z*dt*6.5,-16,12);
  if(Math.abs(player.x)<2.85&&Math.abs(player.z-7)<2.42){
    if(2.85-Math.abs(player.x)<2.42-Math.abs(player.z-7))player.x=2.85*Math.sign(player.x);
    else player.z=7+2.42*Math.sign(player.z-7);
  }
  player.y=ground(player.x,player.z);
  cameraPose();
  if(firing&&cooldown<=0)fire();
  for(let i=enemies.length-1;i>=0;i--){
    simulateEnemy(enemies[i],dt);
    if(enemies[i].dying>.92)enemies.splice(i,1);
  }
  projectiles(dt);
  for(let i=sparks.length-1;i>=0;i--){
    const p=sparks[i];
    p.life-=dt;
    p.x+=p.vx*dt;p.y+=p.vy*dt;p.z+=p.vz*dt;p.vy-=10*dt;
    if(p.life<=0)sparks.splice(i,1);
  }
  if(!enemies.length&&!queue.length){
    if(breather<0){breather=3.5;announce('Wave clear',2)}
    if((breather-=dt)<=0)newWave();
  }
  if(player.hp<=0||base.hp<=0)end();
}
function draw(){
  cameraPose();
  sky.position.copy(camera.position);
  chip.material.color.setRGB(.14,.89+Math.sin(worldTime*3)*.105,1);
  hero.root.visible=third;
  hero.root.position.set(player.x,player.y,player.z);
  hero.root.rotation.y=player.yaw+Math.PI;
  hero.body.position.y=.94+.042*player.move*Math.cos(player.step*2);
  hero.body.rotation.x=-player.pitch*.29-recoil*.067;
  hero.body.rotation.y=-.18;
  hero.legs.forEach((l,i)=>{
    const sign=i?1:-1;
    l.rotation.set(sign*(.14*(1-player.move)+player.move*Math.sin(player.step)*.67),-sign*.093,sign*.109);
  });
  shadows.count=0;
  units.begin();
  for(const e of enemies) {
    units.add(e);
    dummy.position.set(e.x,ground(e.x,e.z)+.049,e.z);
    dummy.rotation.set(-Math.PI/2,0,e.yaw);
    dummy.scale.set(.64,.43,1).multiplyScalar(e.type==='knight'||e.type==='cannon'?1.6:1);
    dummy.updateMatrix();
    shadows.setMatrixAt(shadows.count++,dummy.matrix);
  }
  trails.count=0;
  for(const s of shots){
    units.add(s);
    const ball=s.type==='ball',r=ball ? .137:.043, length=ball?1.73:1.28;
    v.set(-s.vx,-s.vy,-s.vz).normalize();
    dummy.position.set(s.x,s.y,s.z).addScaledVector(v,length/2+(ball ? .16:.34));
    dummy.quaternion.setFromUnitVectors(up,v);
    dummy.scale.set(r,length,r);
    dummy.updateMatrix();
    trails.setMatrixAt(trails.count++,dummy.matrix);
  }
  trails.instanceMatrix.needsUpdate=true;
  units.end();
  shadows.instanceMatrix.needsUpdate=true;
  bits.count=0;
  for(const p of sparks) {
    if(bits.count>=320)break;
    dummy.position.set(p.x,p.y,p.z);
    dummy.scale.setScalar(p.life*2.84);
    dummy.updateMatrix();
    bits.setMatrixAt(bits.count,dummy.matrix);
    bits.setColorAt(bits.count++,p.color);
  }
  if(bits.count){bits.instanceMatrix.needsUpdate=true;bits.instanceColor.needsUpdate=true}
  fx.opacity=Math.max(0,flash*11);
  renderer.clear();
  renderer.render(scene,camera);
  if(!third){
    weapon.pose(camera,worldTime,player.step,player.move,recoil,flash);
    renderer.clearDepth();
    renderer.render(weapon.scene,weapon.camera);
  }
}
let lastMode,last=performance.now();
function frame(now){
  const dt=Math.min(.1,(now-last)/1000);
  last=now;
  if(mode==='play'){
    let remaining=dt;
    while(remaining>0&&mode==='play'){
      const h=Math.min(remaining,1/60);
      step(h);
      remaining-=h;
    }
    updateHUD();
  }
  if(mode==='play'||mode==='ready')worldTime+=dt;
  if(mode==='play'||mode==='ready'||mode!==lastMode)draw();
  lastMode=mode;
  requestAnimationFrame(frame);
}
reset();
resize();
draw();
$('#loading').hidden=true;
input();
requestAnimationFrame(frame);
