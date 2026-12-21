import {clouds,forest} from './horizon.js';
import * as T from '../fps/vendor/three.module.js';
import {V} from '../fps/shapes.js';
import {models,env,maps,finish} from './assets.js';

export const ground=(x,z)=>-.0032*(x*x+z*z)+.075*Math.sin(.63*x+.3*z)*Math.sin(.49*z);
const path=z=>-1.45+1.95*Math.sin(-.285*z-1.1)+.046*z;
const width=z=>1.73+.29*Math.sin(z*.73)+.17*Math.cos(z*2.6);
let seed=17823;
function rand(){seed=seed*16807%2147483647;return seed/2147483647}
const smooth=T.MathUtils.smoothstep;
const distanceToTrack=(x,z)=>Math.abs(x-path(z))-width(z);

function turf(){
  const geo=new T.PlaneGeometry(78,78,384,384).rotateX(-Math.PI/2);
  const {position,uv}=geo.attributes,mask=[];
  for(let i=0;i<position.count;i++){
    const x=position.getX(i),z=position.getZ(i);
    position.setY(i,ground(x,z)+.018*(rand()-.5));
    uv.setXY(i,x*.266,-z*.266);
    const d=distanceToTrack(x,z)+.19*Math.sin(x*7+z*3)+.113*Math.sin(z*12)+rand()*.42-.21;
    mask.push(1-smooth(d,-.71,.48),.63+.19*Math.sin(.73*x+.39*z)+.1*Math.sin(x*1.42-z*.97),0);
  }
  geo.setAttribute('color',new T.Float32BufferAttribute(mask,3));
  geo.computeVertexNormals();
  const {map,normalMap,arm}=maps.sparse_grass,dirt=maps.coast_sand_01;
  const material=new T.MeshStandardMaterial({map,normalMap,roughnessMap:arm,aoMap:arm,vertexColors:true});
  material.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,{sand:{value:dirt.map},sandN:{value:dirt.normalMap},sandARM:{value:dirt.arm}});
    shader.fragmentShader='uniform sampler2D sand, sandN, sandARM;\n'+shader.fragmentShader
      .replace('#include <color_fragment>','')
      .replace('#include <map_fragment>',`
        vec2 trackUV=vMapUv*.76;
        vec3 grass=texture2D(map,vMapUv).rgb;
        vec3 grit=texture2D(sand,trackUV).rgb;
        float track=smoothstep(.06,.93,vColor.r+(grass.r-.18)*.66);
        vec3 packedARM=mix(texture2D(aoMap,vAoMapUv).rgb,texture2D(sandARM,trackUV).rgb,track);
        diffuseColor.rgb*=mix(grass*vec3(.62,1.35,.94)*(.64+vColor.g),grit*vec3(.95,.787,.59),track);
      `)
      .replace('#include <normal_fragment_maps>',T.ShaderChunk.normal_fragment_maps.replace(
        'texture2D( normalMap, vNormalMapUv ).xyz','mix(texture2D(normalMap,vNormalMapUv).xyz,texture2D(sandN,trackUV).xyz,track)'))
      .replace('#include <roughnessmap_fragment>','float roughnessFactor=packedARM.g;')
      .replace('#include <aomap_fragment>',T.ShaderChunk.aomap_fragment.replace('texture2D( aoMap, vAoMapUv ).r','packedARM.r'));
  };
  const m=new T.Mesh(geo,material);
  m.receiveShadow=true;
  return m;
}

function valley(scene){
  const geo=new T.PlaneGeometry(330,330,280,280).rotateX(-Math.PI/2);
  const {position,uv}=geo.attributes;
  for(let i=0;i<position.count;i++){
    const x=position.getX(i),z=position.getZ(i),r=Math.hypot(x,z);
    const hills=13+7*Math.sin(x*.081-z*.042)+5*Math.cos(z*.16+x*.084)+3*Math.sin(x*.27-z*.11)
      +Math.sin(x*.63+z*.22)+rand()*.92;
    const height=-6+smooth(r,27,93)*hills;
    const plateau=.36-.51*Math.max(0,Math.hypot((x+3)*.7,(z+53))-10);
    position.setY(i,Math.max(height,plateau+rand()*.38));
    uv.setXY(i,x*.042,-z*.042);
  }
  geo.computeVertexNormals();
  const {map,normalMap,arm}=maps.aerial_grass_rock;
  scene.add(new T.Mesh(geo,new T.MeshStandardMaterial({map,normalMap,aoMap:arm,roughnessMap:arm,color:0x849a82})));
  const fort=models.castle.clone();
  fort.position.set(-3,.29,-53);
  fort.scale.setScalar(.94);
  scene.add(fort);
}

function landscape(scene){
  const instances=new Map(),dummy=new T.Object3D(),variants={};
  function scatter(name,x,z,h,sink=.06,y=ground(x,z),index){
    if(!variants[name]){
      variants[name]=[];
      models[name].traverse(o=>{
        if(!o.isMesh)return;
        const g=o.geometry;
        g.computeBoundingBox();
        const bb=g.boundingBox,dim=bb.getSize(V());
        variants[name].push({g,m:o.material,min:bb.min.y,height:dim.y,center:bb.getCenter(V())});
      });
    }
    const list=variants[name],obj=list[index??Math.floor(rand()*list.length)];
    // Keep distant clusters out of the frustum without decimating nearby scans.
    if(!instances.has(obj))instances.set(obj,new Map());
    const cells=instances.get(obj);
    const cell=Math.floor(x/12)+','+Math.floor(z/12);
    if(!cells.has(cell))cells.set(cell,[]);
    const scale=h/obj.height;
    dummy.scale.setScalar(scale);
    dummy.rotation.set(0,rand()*Math.PI*2,0);
    dummy.position.set(-obj.center.x*scale,0,-obj.center.z*scale).applyQuaternion(dummy.quaternion)
      .add(V(x,y-obj.min*scale-h*sink,z));
    dummy.updateMatrix();
    cells.get(cell).push(dummy.matrix.clone());
  }
  for(const [x,z,s] of [[-4.7,-5.5,.84],[4.9,-6.2,.89],[-8,-9,1.35],[8.6,-11,1.32],[6.6,-17,.77],[-6.9,-15,.7],[-7,2,1.27],[5,5,.9],[9,-3,.65],[-10,-18,2]]){
    for(let i=0;i<5;i++){
      const u=x+rand()*2.4-1.2,v=z+rand()-.5;
      scatter(i%2?'rock_moss_set_02':'rock_moss_set_01',u,v,i===0?s:s*(rand()*.49+.09),.24);
      scatter('fern_02',u+.34,v+.41,.33+rand()*.37,.13);
      scatter('shrub_03',u-.41,v-.51,.24+rand()*.48,.15);
    }
  }
  for(let i=0;i<150;i++){
    const a=i*2.399,r=17+rand()*10,x=Math.sin(a)*r,z=Math.cos(a)*r;
    if(z<0&&Math.abs(x)<9)continue;
    scatter(i%3?'shrub_02':'shrub_03',x,z,1.4+rand()*3.32,.21);
  }
  for(const [x,z,h] of [[-10,-12,5.1],[11,-14,4.7],[-14,-6,4.2],[10,3,4],[-8,8,3],[6,13,4],[15,-4,4.5]]){
    scatter('dead_tree_trunk',x,z,.34,.18);
    for(let j=0;j<6;j++)scatter('shrub_02',x+rand()*2-1,z+rand()*2-1,h*(.54+rand()*.55),.14);
  }
  for(let i=0;i<3200;i++){
    const x=rand()*30-15,z=rand()*34-21,d=distanceToTrack(x,z);
    if(d<-.36||Math.abs(x)<2.5&&Math.abs(z-7)<2.52)continue;
    const h=(.095+rand()**2*.31)*(.84+.25*Math.sin(2*x+z));
    scatter('grass_medium_01',x,z,h,.063,ground(x,z),[0,2,4,6][i%4]);
    if(i%6===0)scatter('grass_medium_02',x+.095,z-.064,h*.93,.076);
    if(i%17===0)scatter('flower_gazania',x,z,.16+rand()*.18,.05);
  }
  for(const [x,z] of [[-3.6,-3.8],[.98,-3.4],[-4.4,-6.1],[1.61,-5.2],[2.65,-10.2],[-5.4,3],[3.6,5.3]]){
    for(let j=0;j<7;j++){
      const u=x+rand()*.9-.45,v=z+rand()*.91-.45;
      if(distanceToTrack(u,v)>.02)scatter('flower_gazania',u,v,.22+rand()*.21,.064);
    }
  }
  for(const [x,z,s] of [[-6.4,-10,1.13],[7.4,-12,1.07],[-8,-20,.91],[7,-21,.9]]){
    const flag=models.banner.clone();
    flag.position.set(x,ground(x,z),z);
    flag.scale.setScalar(s);
    flag.rotation.y=x<0?.32:-.4;
    scene.add(flag);
  }
  for(const k of [-1,1]){
    for(let i=0;i<6;i++){
      const x=k*(6.73+i*.97),z=-9.1+i*1.26,y=ground(x,z);
      function timber(x,y,z,w,h,d,angle,tilt){
        const g=new T.BoxGeometry(w,h,d);
        const uv=g.attributes.uv;
        for(let i=0;i<uv.count;i++)uv.setXY(i,uv.getX(i)*.33,uv.getY(i)*1.4);
        const m=finish.wood.clone();
        m.vertexColors=false;
        m.color.setRGB(.42,.29,.2);
        const mesh=new T.Mesh(g,m);
        mesh.position.set(x,y,z);
        mesh.rotation.set(tilt,angle,rand()*.09-.045,'YXZ');
        mesh.castShadow=mesh.receiveShadow=true;
        scene.add(mesh);
      }
      timber(x,y+.49,z,.136,1.17,.154,0,0);
      if(i<5)for(const h of [.389,.825])timber(x+k*.41,y+h,z+.664,.085,.146,1.741,k*.656,0);
    }
  }
  for(const [name,x,z] of [['barrel_03',-5,5],['wooden_crate_01',-4.1,5.2],['barrel_03',-4.9,4.29],['wooden_crate_01',4.3,8]]){
    const prop=models[name].clone();
    const bb=new T.Box3().setFromObject(prop),s=.92/bb.getSize(V()).y;
    prop.scale.setScalar(s);
    prop.position.set(x,ground(x,z)-bb.min.y*s,z);
    scene.add(prop);
  }
  for(const [{g,m},cells] of instances)for(const arr of cells.values()){
    const mesh=new T.InstancedMesh(g,m,arr.length);
    arr.forEach((matrix,i)=>{
      mesh.setMatrixAt(i,matrix);
      mesh.setColorAt(i,new T.Color().setScalar(.72+rand()*.42));
    });
    mesh.castShadow=mesh.receiveShadow=true;
    scene.add(mesh);
  }
}

export function world(scene){
  scene.environment=env;
  scene.background=new T.Color(0xc8d7e1);
  scene.environmentRotation.y=-1.74;
  scene.environmentIntensity=.64;
  scene.fog=new T.FogExp2(0xb9cbd8,.0132);
  const sun=new T.DirectionalLight(0xffe3bd,3.05);
  sun.name='sun';
  sun.position.set(-27,31,12);
  sun.castShadow=true;
  sun.shadow.mapSize.setScalar(4096);
  Object.assign(sun.shadow.camera,{left:-24,right:24,bottom:-24,top:24,near:.2,far:89});
  sun.shadow.normalBias=.013;
  sun.shadow.bias=-.00011;
  sun.shadow.radius=3;
  scene.add(sun,turf());
  valley(scene);
  landscape(scene);
  meadow(scene);
  forest(scene,rand,ground);
  gravel(scene);
  return clouds(scene);
}

// Fill the spaces between the individually scanned plants with curved grass blades.
function meadow(scene){
  const pos=[],uv=[],normal=[],color=[],index=[];
  for(let i=0;i<18;i++){
    const a=rand()*Math.PI*2,x=(rand()-.5)*.255,z=(rand()-.5)*.255,
      h=.09+rand()*.162,w=.004+rand()*.009,dx=Math.cos(a),dz=Math.sin(a),bend=rand()*.137;
    const n=pos.length/3;
    for(const t of [0,.55,1]){
      const span=w*(1-t*t);
      for(const k of [-1,1]){
        pos.push(x+span*k*dx+dz*bend*t*t,h*t-.023,z+span*k*dz-dx*bend*t*t);
        uv.push((k+1)*.5,t);
        normal.push(dz*.32,.94,-dx*.32);
        const lum=.04+t*.81;
        color.push(lum*(.81+t*.34),lum,lum*.86);
      }
    }
    index.push(n,n+1,n+2,n+1,n+3,n+2,n+2,n+3,n+4);
  }
  const geo=new T.BufferGeometry();
  for(const [key,arr,size] of [['position',pos,3],['normal',normal,3],['uv',uv,2],['color',color,3]])
    geo.setAttribute(key,new T.Float32BufferAttribute(arr,size));
  geo.setIndex(index);
  const mat=new T.MeshStandardMaterial({vertexColors:true,roughness:.87,side:T.DoubleSide});
  mat.onBeforeCompile=s=>{
    s.fragmentShader=s.fragmentShader.replace('#include <normal_fragment_begin>',
      T.ShaderChunk.normal_fragment_begin+'\n normal *= faceDirection;');
  };
  const grass=new T.InstancedMesh(geo,mat,16000),o=new T.Object3D();
  const green=new T.Color(0x476629),straw=new T.Color(0xb3954b);
  let count=0;
  for(let j=0;j<16000;j++){
    const x=rand()*29-14.5,z=rand()*33-20,d=distanceToTrack(x,z);
    if(d<-.19+rand()*.58||Math.abs(x)<2.5&&Math.abs(z-7)<2.52)continue;
    const cluster=.34*Math.sin(x*3+z*.94)+.35*Math.sin(z*1.46-x*.84)+.22*Math.sin(z*4.2+x);
    const s=(.72+rand()*.64)*(1+.54*cluster)*(.56+.44*smooth(d,-.1,1));
    o.position.set(x,ground(x,z)-.008,z);
    o.rotation.y=rand()*6.28;
    o.scale.set(1.23,s,1.23);
    o.updateMatrix();
    grass.setMatrixAt(count,o.matrix);
    grass.setColorAt(count++,green.clone().lerp(straw,Math.max(0,.16+rand()*.25-cluster*.46)).multiplyScalar(.66+rand()*.68));
  }
  grass.count=count;
  grass.receiveShadow=true;
  scene.add(grass);
}

function gravel(scene){
  const {map,arm,normalMap}=maps.medieval_blocks_02;
  const stone=new T.MeshStandardMaterial({map,normalMap,aoMap:arm,roughnessMap:arm,roughness:1});
  const gravel=new T.InstancedMesh(new T.DodecahedronGeometry(1,0),stone,1260),o=new T.Object3D();
  for(let i=0;i<gravel.count;i++){
    const z=rand()*36-22,x=path(z)+(rand()<.5?-1:1)*width(z)*(1.23-rand()**2*1.21);
    const s=.012+.061*rand()**3;
    o.position.set(x,ground(x,z)+.002,z);
    o.scale.set(s*(.64+.48*rand()),s*.39,s*.78);
    o.rotation.set(rand()*.3,rand()*6.28,rand()*.21);
    o.updateMatrix();
    gravel.setMatrixAt(i,o.matrix);
    gravel.setColorAt(i,new T.Color().setScalar(.28+rand()*.63));
  }
  gravel.castShadow=gravel.receiveShadow=true;
  scene.add(gravel);
}
