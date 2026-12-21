import * as T from './vendor/three.module.js';
import {group,mesh,box,cyl,ball,rod,panel,bake,geometry,flat} from './shapes.js';

export const ground=(x,z)=>-.0032*(x*x+z*z)+.075*Math.sin(.63*x+.3*z)*Math.sin(.49*z);
const path=z=>-1.45+1.95*Math.sin(-.285*z-1.1)+.046*z;
const width=z=>1.73+.29*Math.sin(z*.73)+.17*Math.cos(z*2.6);
let seed=17823;
function rand(){seed=seed*16807%2147483647;return seed/2147483647}
const pick=arr=>arr[Math.floor(rand()*arr.length)];
const grass=[0x96c456,0x98c558,0x9bc855,0x93c257,0x90bf53,0x9ac457];
const sand=[0xeabe79,0xeac17f,0xefd08e,0xe8c17f];
const rockColors=[0x82939a,0x97a3a4,0x77868c,0xa6aaa0];
const wood=0x925337, gold=0xffbe42, red=0xd92837;
function terrain(root) {
  const points=[],rgb=[];
  const tri=(a,b,c,color)=>{
    points.push(...a,...b,...c);
    const col=new T.Color(color);
    for(let i=0;i<3;i++)rgb.push(...col);
  };
  let prev;
  for(let i=-36;i<=30;i++) {
    const row=[];
    for(let j=-35;j<=35;j++) {
      const x=j+rand()*.68,z=i+rand()*.68;
      row.push([x,ground(x,z),z]);
      const k=row.length-1;
      if(prev&&k) {
        tri(prev[k-1],row[k-1],row[k],pick(grass));
        tri(prev[k-1],row[k],prev[k],pick(grass));
      }
    }
    prev=row;
  }
  prev=null;
  for(let i=-68;i<=39;i++) {
    const row=[],z=i*.5;
    for(let j=-2;j<=2;j++) {
      const x=path(z)+j*width(z)/2+rand()*.26, zz=z+rand()*.22;
      row.push([x,ground(x,zz)+.027,zz]);
      const k=row.length-1;
      if(prev&&k) {
        tri(prev[k-1],row[k-1],row[k],pick(sand));
        tri(prev[k-1],row[k],prev[k],pick(sand));
      }
    }
    prev=row;
  }
  for(let i=0;i<160;i++) {
    const z=rand()*35-23,x=rand()<.62?path(z)+(rand()-.5)*5:rand()*32-16;
    const r=.12+rand()**3*.93, c=pick(sand);
    const pts=[];
    for(let j=0;j<8;j++){
      const u=x+Math.cos(j*.7854)*r*(.7+rand()*.6),v=z+Math.sin(j*.7854)*r*.67;
      pts.push([u,ground(u,v)+.021,v]);
    }
    for(let j=0;j<8;j++)tri([x,ground(x,z)+.023,z],pts[(j+1)%8],pts[j],c);
  }
  mesh(root,geometry(points,rgb),flat).receiveShadow=true;
}
function pine(p,x,y,z,s) {
  cyl(p,0x754430,x,y+s*.27,z,.034*s,.066*s,s*.54,7);
  const scheme=pick([[0x176861,0x218670,0x46a36c],[0x24585a,0x257569,0x348b71],[0x276a56,0x3c9858,0x72b749]]);
  for(let i=0;i<3;i++) cyl(p,scheme[i],x,y+s*(.43+.212*i),z,.008*s,(.276-.05*i)*s,.47*s,8).rotation.y=i*.4;
}
function tree(p,x,z,s) {
  const y=ground(x,z)-.15;
  rod(p,0x68432f,[x,y,z],[x+.18,y+s*.73,z],s*.084,s*.05);
  const greens=pick([[0x75af37,0x95c63e,0xbfda4b],[0x499546,0x72b637,0x9ccd36],[0xb6b634,0xe2be3b,0xf8cf43]]);
  for(let i=0;i<5;i++) {
    const a=i*1.59,dx=i===4?0:Math.cos(a)*.225*s,dz=i===4?0:Math.sin(a)*.196*s,h=s*(i===4 ? .97:.65+rand()*.16);
    rod(p,0x76432e,[x,y+s*.32,z],[x+dx,y+h,z+dz],s*.045,s*.024);
    ball(p,greens[i===4?2:i%2],x+dx,y+h,z+dz,s*.305,s*.3,s*.32).rotation.y=a;
  }
}
function flag(p,x,y,z,s) {
  const pole=group(p,x,y,z);
  pole.scale.setScalar(s);
  cyl(pole,wood,0,1.95,0,.046,.069,4.1);
  cyl(pole,gold,0,4.16,0,0,.105,.37);
  rod(pole,wood,[-.8,3.86,0],[.8,3.86,0],.05);
  for(const k of [-1,1]) ball(pole,gold,k*.81,3.86,0,.083);
  for(const k of [-1,1]) {
    const a=group(pole);
    a.rotation.y=k===1?0:Math.PI;
    panel(a,red,[[-.61,3.85,.068],[-.61,1.94,.068],[0,2.34,.068],[.61,1.94,.068],[.61,3.85,.068]]);
    for(const j of [-1,1])box(a,gold,j*.54,2.973,.077,.034,1.74,.018);
    crest(a,0,3.04,.087,.81);
  }
  pole.rotation.y=x<0 ? .32:-.4;
}
export function crest(p,x,y,z,s) {
  const g=group(p,x,y,z);
  g.scale.setScalar(s);
  panel(g,gold,[[-.26,-.1,0],[.26,-.1,0],[.3,.09,0],[-.3,.09,0]]);
  panel(g,gold,[[-.31,.08,0],[-.14,.08,0],[-.35,.245,0]]);
  panel(g,gold,[[.14,.08,0],[.31,.08,0],[.35,.245,0]]);
  panel(g,gold,[[-.15,.08,0],[.15,.08,0],[0,.34,0]]);
  box(g,gold,0,-.18,0,.48,.066,.012);
  box(g,gold,0,-.33,0,.103,.103,.016).rotation.z=.785;
}
function castle(p) {
  const wall=0xffdb9e,shade=0xc69e80,roof=0xbf3341,slate=0x45475a;
  const fort=group(p,-3.1,1.42,-52);
  fort.scale.setScalar(.83);
  for(let i=-6;i<=6;i++) {
    const x=i*3.2,h=.75-Math.abs(i)*.65+rand()*.6;
    cyl(fort,pick([0x71808b,0x889193,0x677685]),x,h-8,0,3.3,5,16,7);
    cyl(fort,0x82ac56,x,h-.35,0,3.45,3.6,.87,7);
  }
  function tower(x,z,h,r,spire=true) {
    cyl(fort,wall,x,h/2,z,r*.89,r,h,10);
    for(const [dy,t,b,d,c] of [[-.82,1.07,.89,.52,shade],[-.36,1.07,1.07,.57,wall],[.025,1.12,1.12,.24,shade]]) {
      cyl(fort,c,x,h+dy,z,r*t,r*b,d,10);
    }
    for(let i=0;i<10;i++) {
      const a=(i+.5)*Math.PI/5;
      if(!(i%2)) box(fort,slate,x+Math.sin(a)*r*.87,h-1.94,z+Math.cos(a)*r*.87,.28,1,.18).rotation.y=a;
      if(!spire) box(fort,wall,x+Math.sin(a)*r*.94,h+.35,z+Math.cos(a)*r*.94,.55,.65,.53).rotation.y=a;
    }
    if(!spire)return;
    cyl(fort,roof,x,h+r*1.29,z,.04,r*1.32,r*2.6,10);
    cyl(fort,0x862c37,x,h+.23,z,r*1.18,r*1.38,.5,10);
    const tip=h+r*2.6;
    cyl(fort,gold,x,tip+.59,z,.047,.09,1.8);
    panel(fort,red,[[x,tip+1.48,z],[x,tip+.41,z],[x+2.54,tip+.72,z],[x+1.4,tip+1.37,z]]);
  }
  box(fort,wall,0,3,0,25,5,3);
  for(let x=-12;x<13;x+=1.2)box(fort,wall,x,5.8,1,.69,.87,.75);
  box(fort,wall,-1,6,-2,9,9,4);
  tower(-2,-3,14,2.45);
  tower(2,-1,10,1.62);
  tower(-6,0,9,1.53);
  tower(-11,1,6,1.65,false);
  tower(11,1,7,1.64);
  tower(6,2,5.8,1.36,false);
  box(fort,slate,0,2.28,1.6,2.8,4,.25);
  cyl(fort,slate,0,4,1.6,1.41,1.41,.25,12).rotation.x=Math.PI/2;
  for(const x of [-2.48,2.48])tower(x,2,6.34,1.27,false);
  for(const x of [-8.51,4.36,8.4]) {
    box(fort,roof,x,4.12,1.57,1.12,2.84,.11);
    crest(fort,x,4.19,1.644,1.32);
  }
  for(let i=-2;i<=2;i++)box(fort,shade,i*.5,4.296,1.795,.106,1.378,.124);
  // Causeway descending from the gate into the valley.
  const road=group(fort,0,.75,1.9);
  road.rotation.x=.161;
  box(road,shade,0,-1.07,17,3.2,2.11,34);
  box(road,wall,0,0,17,3.19,.16,34);
  for(const k of [-1,1]) {
    box(road,wall,k*1.56,.352,17,.28,.641,34);
    for(let i=0;i<17;i++)box(road,shade,k*1.56,.666,2*i,.32,.37,.81);
  }
}
function horizon(scene) {
  const sky=mesh(scene,new T.SphereGeometry(135,40,32),new T.ShaderMaterial({
    side:T.BackSide,depthWrite:false,
    vertexShader:`varying vec3 dir;
      void main(){dir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec3 dir;
      void main(){
        vec3 n=normalize(dir);
        vec3 color=mix(vec3(.91,.94,.77),vec3(.12,.63,.95),smoothstep(-.08,.38,n.y));
        color=mix(color,vec3(.042,.29,.82),smoothstep(.25,.93,n.y));
        color+=vec3(.48,.33,.12)*pow(max(dot(n,normalize(vec3(-.65,.47,-1.))),0.),12.);
        gl_FragColor=vec4(color,1.);
        #include <colorspace_fragment>
      }`
  }));
  sky.renderOrder=-1;
  const hills=group(scene);
  for(let i=0;i<38;i++) {
    const a=i*2.4,r=65+rand()*23,x=Math.sin(a)*r,z=Math.cos(a)*r,h=rand()*18+9;
    cyl(hills,pick([0x407c96,0x648aab,0x558a9c]),x,h*.5-8,z,1,15+rand()*12,h+14,7).rotation.z=rand()*.42-.21;
  }
  for(let i=0;i<36;i++) {
    const a=i*2.4,r=40+rand()*14,x=Math.sin(a)*r,z=Math.cos(a)*r;
    const height=rand()*7+6;
    ball(hills,pick([0x3d8770,0x508d74,0x669a76]),x,(z<0&&Math.abs(x)<19)?-13:-6,z,15,height,13);
  }
  castle(hills);
  for(let i=0;i<118;i++) {
    const a=i*2.4,r=26+rand()*13;
    const x=Math.sin(a)*r,z=Math.cos(a)*r;
    const h=rand()*4+4.2;
    if(z<0&&Math.abs(x)<4.5)continue;
    pine(hills,x,-4.3,z,h);
  }
  bake(hills,flat,false);
  const clouds=group(scene);
  for(let i=1;i<21;i++){
    const a=i*2.4,x=Math.sin(a)*76,z=Math.cos(a)*76,y=14+rand()*25;
    for(let j=-3;j<=3;j++) {
      const r=(4-Math.abs(j))*(1+rand()*.64)+Math.sin(15*i+j)*.92;
      ball(clouds,0xfff9e9,x+j*3.94,y+r*.64+Math.sin(i)*3,z,5.93,r,4.8,1);
    }
  }
  bake(clouds,new T.MeshLambertMaterial({vertexColors:true,fog:false,emissive:0x999eae}),false);
  return sky;
}
export function world(scene,mobile) {
  scene.background=new T.Color(0xfff1ca);
  scene.fog=new T.FogExp2(0xb9e2ef,.0144);
  const sky=horizon(scene);
  const hemi=new T.HemisphereLight(0xe4f4ff,0xe4d9ff,1.46);
  const sun=new T.DirectionalLight(0xffedc2,2.52);
  sun.position.set(-21,24,8);
  sun.castShadow=true;
  sun.shadow.mapSize.setScalar(mobile?1024:2048);
  Object.assign(sun.shadow.camera,{left:-22,right:22,bottom:-22,top:22,near:.2,far:66});
  sun.shadow.normalBias=.028;
  sun.shadow.bias=-.00028;
  sun.shadow.radius=2.75;
  scene.add(sun,hemi);
  terrain(scene);
  const props=group(scene);
  for(let i=0;i<75;i++){
    const a=i*2.399,r=18+rand()*9,x=Math.sin(a)*r,z=Math.cos(a)*r;
    if(z<0&&Math.abs(x)<10)continue;
    pine(props,x,ground(x,z)-.33,z,3.1+rand()*5.7);
  }
  for(const [x,z,s] of [[-10,-12,6],[10.7,-14,5.4],[-14,-6,4],[9,2,5.5],[-8,8,5],[6,13,4],[15,-4,6.2]])tree(props,x,z,s);
  for(const [x,z,s] of [[-6.4,-10,1.13],[7.4,-12,1.07],[-8,-20,.91],[7,-21,.9]])flag(props,x,ground(x,z),z,s);
  for(const k of [-1,1]) {
    for(let i=0;i<6;i++) {
      const x=k*(6.73+i*.97),z=-9.1+i*1.26,y=ground(x,z);
      box(props,wood,x,y+.5,z,.155,1.12,.155,.016).rotation.z=rand()*.16-.08;
      for(const h of [.4,.81]) if(i!==5) box(props,h===.4?0x84452d:0xac6a3a,x+k*.48,y+h,z+.63,.107,.17,1.68).rotation.y=k*.656;
    }
  }
  for(const [x,z,s] of [[-4.7,-5.5,.84],[4.9,-6.2,.89],[-8,-9,1.35],[8.6,-11,1.32],[6.6,-17,.77],[-6.9,-15,.7],[-7,2,1.27],[5,5,.9],[9,-3,.65],[-10,-18,2]]) {
    for(let i=0;i<6;i++) {
      const u=x+rand()*2.4-1.2,v=z+rand()-.5,r=i===0?s:rand()*.57*s;
      ball(props,pick(rockColors),u,ground(u,v)+r*.21,v,r,r*.85,r*.88).rotation.y=rand()*6;
    }
  }
  bake(props);
  // A soft skirt ties the large stones and trees into the grass.
  const shade=group(scene);
  for(const [x,z,r] of [[-4.7,-5.5,1.7],[4.9,-6.2,1.57],[-8,-9,2.15],[8.6,-11,2.1],[-10,-12,3],[10.7,-14,2.86],[-7,2,2],[5,5,1.5]]) {
    for(const size of [1,.78,.52]) {
      for(let i=0;i<16;i++) {
        const pt=j=>{
          const u=x+Math.sin(j*Math.PI/8)*r*size,v=z+Math.cos(j*Math.PI/8)*r*.65*size;
          return [u,ground(u,v)+.036,v];
        };
        panel(shade,0x2c4735,[[x,ground(x,z)+.04,z],pt(i),pt(i+1)]);
      }
    }
  }
  bake(shade,new T.MeshBasicMaterial({vertexColors:true,transparent:true,depthWrite:false,opacity:.125}),false);
  const plants=group(scene);
  const octa=new T.OctahedronGeometry(1);
  function pebble(c,x,y,z,w,h,d) {
    mesh(plants,octa,c,x,y,z).scale.set(w,h,d);
  }
  function stem(x,y,z) {
    panel(plants,0x629737,[[x-.017,y-.32,z],[x+.017,y-.32,z],[x+.012,y,z],[x-.012,y,z]]);
  }
  for(let i=0;i<3800;i++) {
    const x=rand()*32-16,z=rand()*34-22,y=ground(x,z);
    if(Math.abs(x-path(z))<width(z)+.1) {
      if(rand()<.33) {
        const r=.026+rand()*.09;
        pebble(pick([0xb7885d,0xffe3a6,0xc4935f]),x,y+.028,z,r,r*.36,r*.79);
      }
      continue;
    }
    const s=.055+rand()**2*.24, c=pick([0x558f3d,0x79ac34,0xc3d942,0xe0e963,0x529839]);
    for(let j=-1;j<=1;j++){
      const u=x+j*s*.33;
      panel(plants,c,[[u-s*.19,y-.021,z],[u+s*.19,y-.021,z],[u+j*s*.44,y+s*(1-.3*Math.abs(j)),z+s*.12]]);
    }
    if(rand()<.09) {
      const color=pick([0xfff6da,0xfff6da,0xffc329,0xea6444,0x9984ff]);
      for(let j=0;j<3;j++){
        const u=x+rand()*.46,v=z+rand()*.42,h=ground(u,v)+.15+rand()*.15;
        stem(u,h,v);
        pebble(color,u,h,v,.073,.054,.073);
        pebble(0xffac24,u,h+.035,v,.039,.039,.039);
      }
    }
  }
  for(const [x,z] of [[-3.78,-4.08],[-3.43,-3.83],[-3.52,-3.61],[.43,-3.19],[.91,-3.34],[-3.56,-4.87]]) {
    for(let i=0;i<7;i++){
      const u=x+rand()*.55,v=z+rand()*.54,y=ground(u,v)+.08+rand()*.18;
      if(Math.abs(u-path(v))<width(v)+.09)continue;
      for(const k of [-1,1])panel(plants,0x65a133,[[u-.044,y-.23,v],[u+.044,y-.23,v],[u+k*.12,y-.045,v]]);
      stem(u,y,v);
      const c=pick([0xfff5e3,0xffcc25,0xfffaff]);
      for(let j=0;j<5;j++)pebble(c,u+.048*Math.cos(1.257*j),y,v+.048*Math.sin(1.257*j),.044,.033,.044);
      pebble(0xffa611,u,y+.023,v,.042,.042,.042);
    }
  }
  const foliage=bake(plants,new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide}),false);
  foliage.receiveShadow=true;
  return sky;
}
