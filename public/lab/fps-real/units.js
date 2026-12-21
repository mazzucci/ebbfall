import * as T from '../fps/vendor/three.module.js';
import {halo} from './lights.js';
import {group,rod,box,ball} from '../fps/shapes.js';
import {models,finish} from './assets.js';

const sides=[-1,1];
function actor(type){
  if(type==='arrow'||type==='ball'){
    const root=group();
    if(type==='ball')ball(root,new T.MeshStandardMaterial({color:0x252122,metalness:.8}),0,0,0,.274,.274,.274,3);
    else{
      rod(root,new T.MeshStandardMaterial({color:0x8c6035}),[0,0,-.54],[0,0,.47],.014);
      rod(root,new T.MeshStandardMaterial({color:0x444951,metalness:.8}),[0,0,.392],[0,0,.611],.052,0);
      const feather=new T.MeshStandardMaterial({color:0xac291d});
      for(const k of sides)box(root,feather,0,0,-.423,.012,.1,.218).rotation.z=k*.785;
    }
    return {root};
  }
  if(type==='cannon'){
    const root=group(),wheels=[],crew=[];
    const frame=group(root);
    frame.scale.setScalar(1.48);
    frame.position.z=-.83;
    models.cannon_01.traverse(node=>{
      if(!node.isMesh||node.name.includes('ball'))return;
      const m=new T.Mesh(node.geometry,node.material);
      m.castShadow=m.receiveShadow=true;
      frame.add(m);
      if(node.name.includes('wheel')){
        m.geometry=node.geometry.clone();
        m.geometry.computeBoundingBox();
        m.geometry.boundingBox.getCenter(m.position);
        m.geometry.center();
        wheels.push(m);
      }
    });
    for(const k of sides){
      const unit=actor('guard');
      unit.root.position.set(k*.97,0,1.39);
      unit.root.scale.setScalar(.72);
      unit.root.getObjectByName('weapon').visible=unit.shield.visible=false;
      root.add(unit.root);
      rod(root,new T.MeshStandardMaterial({color:0x6d4829}),[k*.32,.57,.63],[k*.77,.82,1.534],.03);
      crew.push(unit);
    }
    return {root,animate(e){
      wheels.forEach(w=>w.rotation.x=e.phase*.97);
      crew.forEach(unit=>unit.animate(e));
    }};
  }
  const root=models[type].clone(),joint=name=>root.getObjectByName(name);
  const swing=joint('swing'),body=joint('body'),knight=type==='knight';
  let shield;
  if(swing){
    swing.attach(joint('weapon'));
    shield=models.kite_shield.clone();
    shield.position.set(-.319,.147,.419);
    shield.rotation.set(-.135,-.24,0);
    shield.scale.set(.99,.782,.82).multiplyScalar(knight ? .83 : 1);
    body.add(shield);
  }
  const legs=[];
  if(knight){
    for(const k of sides)for(const j of sides){
      const key=k+'_'+j,hip=joint('stride'+key),knee=joint('shin'+key);
      hip.attach(knee);
      legs.push({hip,knee,phase:k*.785+j*1.43,j});
    }
  }else for(const k of sides)legs.push({hip:joint('leg'+k),k});
  const neck=joint('neck');
  return {root,swing,shield,animate(e){
    const {phase:f,moving:m,swing:a}=e;
    if(swing)swing.rotation.x=a*1.83-.16+Math.cos(f)*.064;
    if(knight){
      for(const {hip,knee,phase,j} of legs){
        hip.rotation.x=Math.sin(f+phase)*.58*m;
        knee.rotation.x=Math.max(0,Math.cos(f+phase))*.83*m*j;
      }
      neck.rotation.x=.064*Math.cos(f*2)*m;
      neck.rotation.y=.094*Math.sin(f)*m;
      body.rotation.z=.033*Math.cos(f)*m;
      body.rotation.x=-.09+.04*Math.sin(f*2)*m;
    }else{
      for(const {hip,k} of legs)hip.rotation.x=k*Math.sin(f)*.578*m;
      body.rotation.y=Math.cos(f)*.074*m;
    }
  }};
}

// Pool articulated scene graphs. All copies share the geometry and PBR maps.
export function army(scene){
  const pools={},counts={};
  return {
    begin(){for(const name in pools)counts[name]=0},
    add(e){
      const list=pools[e.type]??=[];
      const i=counts[e.type]??0;
      counts[e.type]=i+1;
      if(!list[i]){
        const unit=list[i]=actor(e.type);
        scene.add(unit.root);
      }
      const unit=list[i],root=unit.root;
      root.visible=true;
      root.position.set(e.x,e.y,e.z);
      root.rotation.set(e.pitch||0,e.yaw,e.fall||0,'YXZ');
      unit.animate?.(e);
      if(unit.hit!==!!(e.flash>0)){
        unit.hit=e.flash>0;
        root.traverse(o=>{
          if(!o.isMesh)return;
          if(unit.hit){
            o.rest=o.material;
            o.pulse??=o.material.clone();
            o.pulse.emissive.setRGB(.98,.51,.21);
            o.material=o.pulse;
          }else if(o.rest)o.material=o.rest;
        });
      }
    },
    end(){
      for(const name in pools)for(let i=counts[name];i<pools[name].length;i++)pools[name][i].root.visible=false;
    }
  };
}
export function android(scene){
  const root=models.android.clone(),body=root.getObjectByName('body');
  const rifle=models.rifle.clone();
  rifle.getObjectByName("supportHand").visible=false;
  rifle.rotation.y=Math.PI;
  rifle.scale.setScalar(.681);
  rifle.position.set(.269,.492,.594);
  body.add(rifle);
  halo(body,0,.483,-.438,.36,.36,.46);
  for(const k of sides)halo(body,k*.19,.389,-.388,.152,.267,.31);
  scene.add(root);
  return {root,body,legs:sides.map(k=>root.getObjectByName('leg'+k))};
}
export function dataCenter(scene){
  const root=models.center.clone();
  root.position.set(0,-.155,7);
  for(const k of sides){
    halo(root,0,3.349,k*.964,3,.827,.54);
    halo(root,0,2.436,k*2.109,2.4,.348,.32);
    for(const j of sides)halo(root,j*1.974,2.323,k*2.051,.804,.359,.55);
  }
  scene.add(root);
  return {material:finish.core};
}
