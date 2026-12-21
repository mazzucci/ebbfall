import * as T from '../fps/vendor/three.module.js';
import {group,V} from '../fps/shapes.js';
import {halo} from './lights.js';
import {models} from './assets.js';

export function rifle(field){
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(55,1,.015,5);
  scene.environment=field.environment;
  scene.environmentIntensity=field.environmentIntensity;
  const sun=new T.DirectionalLight(0xffe3bd,3.05);
  sun.castShadow=true;
  sun.shadow.mapSize.setScalar(2048);
  Object.assign(sun.shadow.camera,{left:-1.08,right:1.08,bottom:-1.08,top:1.08,near:.1,far:9});
  sun.shadow.bias=-.00029;
  sun.shadow.normalBias=.0014;
  sun.shadow.radius=3;
  scene.add(sun,sun.target);
  const rig=group(scene),muzzle=group(rig,0,0,-.794);
  rig.add(models.rifle.clone());
  halo(rig,0,.255,.089,.085,.085,.45);
  halo(rig,-.014,.219,.251,.205,.133,.26);
  halo(rig,-.125,.027,-.317,.079,.137,.27);
  halo(muzzle,0,0,0,.73,.73,.98);
  const flare=new T.MeshBasicMaterial({color:0xc7ffff});
  for(let j=0;j<4;j++){
    const ray=new T.Mesh(new T.OctahedronGeometry(),flare);
    ray.scale.set(.02,.184,.078);
    ray.rotation.z=j*.785;
    muzzle.add(ray);
  }
  const light=new T.PointLight(0x49dfff,.21,.84);
  muzzle.add(light);
  const inverse=new T.Quaternion(),environment=new T.Quaternion().setFromEuler(field.environmentRotation);
  return {scene,camera,
    muzzlePosition(target,worldCamera){
      muzzle.getWorldPosition(target).project(camera);
      target.z=.925;
      worldCamera.updateMatrixWorld();
      return target.unproject(worldCamera);
    },
    pose(worldCamera,t,step,move,recoil,flash){
      inverse.copy(worldCamera.quaternion).invert();
      scene.environmentRotation.setFromQuaternion(inverse.clone().multiply(environment));
      sun.target.position.set(.35,-.3,-.88);
      sun.position.copy(field.getObjectByName('sun').position).normalize().multiplyScalar(4)
        .applyQuaternion(inverse).add(sun.target.position);
      camera.aspect=worldCamera.aspect;
      camera.updateProjectionMatrix();
      rig.position.set(.392+Math.sin(step)*move*.024,-.371+Math.cos(step*2)*move*.015+Math.sin(t*2.8)*.004,-.864+recoil*.098);
      rig.rotation.set(.095+recoil*.106,.227,-.069+Math.sin(step)*move*.025);
      muzzle.visible=flash>0;
      muzzle.rotation.z=t*45;
    }
  };
}
