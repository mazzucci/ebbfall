import * as T from '../fps/vendor/three.module.js';
import {HDRLoader} from './vendor/addons/loaders/HDRLoader.js';
import {GLTFLoader} from './vendor/addons/loaders/GLTFLoader.js';

export const models={},maps={},finish={};
const own=['android','rifle','center','castle','guard','archer','knight','banner'];
const scans=['grass_medium_01','grass_medium_02','shrub_02','shrub_03','fern_02','flower_gazania',
  'rock_moss_set_01','rock_moss_set_02','kite_shield','cannon_01','barrel_03','wooden_crate_01','dead_tree_trunk'];
const sets=['sparse_grass','coast_sand_01','aerial_grass_rock','medieval_blocks_02','castle_wall_slates',
  'brown_planks_05','metal_plate','brown_leather','fabric_pattern_07','white_rough_plaster'];
export let env,skyMap;

// Use one texture set across all instances, including the two rifle passes.
function materials(){
  function surface(type,name,metalness,roughness,strength,tint=1){
    const {map,normalMap,arm}=maps[name];
    const m=finish[type]=new T.MeshStandardMaterial({
      vertexColors:true,side:T.DoubleSide,metalness,roughness,normalMap,
      normalScale:new T.Vector2(strength,strength),aoMap:arm,roughnessMap:arm,
      aoMapIntensity:.68,map:map||null
    });
    m.color.setScalar(tint);
    // Preserve the enamel and metal tint under a fine layer of scanned wear.
    if(['metal','paint','carbon','steel','hide'].includes(type)){
      m.onBeforeCompile=shader=>{
        shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
          vec3 stain=texture2D(map,vMapUv).rgb;
          float luma=dot(stain,vec3(.24,.65,.11));
          diffuseColor.rgb*=mix(vec3(.78),stain,.08)+.36*luma;
        `);
      };
    }
    return m;
  }
  surface('metal','metal_plate',.72,.88,.26,1.13);
  surface('steel','metal_plate',.81,.71,.255,.91);
  surface('paint','white_rough_plaster',.21,.77,.078,.87);
  surface('carbon','metal_plate',.33,.97,.24,1);
  surface('wood','brown_planks_05',.03,1,.8,1.54);
  surface('hide','brown_leather',.025,.93,.64,1.2);
  surface('cloth','fabric_pattern_07',0,1,.65);
  surface('blocks','medieval_blocks_02',0,1,.91,1.56);
  surface('slate','castle_wall_slates',.08,1,.9,1.22);
  for(const [key,opacity] of [['lens',.23],['glass',.58]]){
    finish[key]=new T.MeshPhysicalMaterial({vertexColors:true,roughness:.09,metalness:.33,
      clearcoat:1,transparent:true,opacity,depthWrite:false,side:T.DoubleSide});
  }
  for(const key of ['light','core'])finish[key]=new T.MeshStandardMaterial({
    vertexColors:true,color:0x4ab3c8,roughness:.23,metalness:.14,emissive:0x00bdff,emissiveIntensity:key==='core'?1.36:1.52
  });
  for(const name of own)models[name].traverse(node=>{
    if(!node.isMesh)return;
    node.material=finish[node.material.name];
    node.castShadow=!node.material.transparent;
    node.receiveShadow=true;
  });
}

export async function load(renderer){
  const loader=new GLTFLoader(),textures=new T.TextureLoader(),tasks=[];
  const progress=document.querySelector('progress'),status=document.querySelector('#loading span');
  for(const name of [...own,...scans])tasks.push(async()=>{
    const file=own.includes(name)?'models/'+name+'.glb':'assets/'+name+'/'+name+'_2k.gltf';
    const {scene}=await loader.loadAsync(file);
    models[name]=scene;
    scene.traverse(node=>{
      if(!node.isMesh)return;
      const m=node.material;
      if(m.transparent||m.alphaTest){m.transparent=false;m.depthWrite=true;m.alphaTest=.44;m.side=T.DoubleSide}
      for(const map of [m.map,m.normalMap,m.roughnessMap])if(map)map.anisotropy=4;
      if(m.roughnessMap&&!m.aoMap)m.aoMap=m.roughnessMap;
      node.castShadow=node.receiveShadow=true;
    });
  });
  for(const name of sets){
    const set=maps[name]={};
    for(const [key,id] of [['map','Diffuse'],['arm','arm'],['normalMap','nor_gl']]){
      if(key==='map'&&name==='fabric_pattern_07')continue;
      tasks.push(async()=>{
        const t=set[key]=await textures.loadAsync('assets/tex/'+name+'/'+name+'_'+id+'_2k.jpg');
        t.wrapS=t.wrapT=T.RepeatWrapping;
        t.anisotropy=8;
        if(key==='map')t.colorSpace=T.SRGBColorSpace;
      });
    }
  }
  tasks.push(async()=>{
    skyMap=await new HDRLoader().loadAsync('assets/hdri/belfast_open_field_2k.hdr');
    skyMap.mapping=T.EquirectangularReflectionMapping;
    const pmrem=new T.PMREMGenerator(renderer);
    env=pmrem.fromEquirectangular(skyMap).texture;
    pmrem.dispose();
  });
  const total=tasks.length;
  let done=0;
  try{
    await Promise.all(Array.from({length:6},async()=>{
      while(tasks.length){
        await tasks.pop()();
        progress.value=96*(++done/total);
        status.textContent='Loading field  ·  '+Math.round(progress.value)+'%';
      }
    }));
    materials();
    status.textContent='Preparing lighting…';
    progress.value=98;
    await new Promise(resolve=>setTimeout(resolve,20));
  }catch(error){
    tasks.length=0;
    status.textContent='Field failed to load. Reload to retry.';
    throw error;
  }
}
