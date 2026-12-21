import * as T from './vendor/three.module.js';
import {group,box,cyl,rod,bake,V} from './shapes.js';

export function rifle() {
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(55,1,.015,5);
  const sun=new T.DirectionalLight(0xfff1d6,2.15);
  sun.position.set(-3,6,2);
  scene.add(new T.HemisphereLight(0xf8fcff,0xafc0ea,1.5),sun);
  const rig=group(scene),gun=group(rig),lights=group(rig),hand=group(rig);
  const porcelain=0xe7f4ff, silver=0x94aabd, navy=0x17263c,rubber=0x0e192b,azure=0x1954d2,edge=0x3a5066,ice=0x6dffff;
  function barrel(color,z,r,l,n=10) {
    cyl(gun,color,0,0,z,r,r,l,n).rotation.x=Math.PI/2;
  }
  barrel(navy,-.538,.063,.416);
  barrel(edge,-.673,.074,.146);
  barrel(rubber,-.755,.064,.04);
  barrel(azure,-.583,.078,.056);
  barrel(silver,-.471,.091,.074);
  box(gun,navy,0,0,-.096,.217,.218,.834,.042);
  box(gun,porcelain,0,.013,-.266,.242,.227,.444,.046);
  box(gun,azure,0,.013,-.381,.25,.233,.082,.034);
  box(gun,edge,0,.112,-.121,.137,.067,.637,.013);
  for(let j=0;j<9;j++)box(gun,navy,0,.15,-.423+j*.041,.123,.02,.027,.005);
  for(const k of [-1,1]){
    box(gun,navy,k*.119,.032,-.223,.021,.08,.188,.01);
    for(let j=0;j<3;j++)box(lights,ice,k*.131,.035,-.276+j*.051,.009,.04,.031,.004).rotation.x=-.31;
    box(gun,silver,k*.124,-.069,-.199,.017,.021,.224);
  }
  box(gun,azure,0,.008,.078,.274,.26,.339,.049);
  box(gun,porcelain,0,.008,.241,.285,.273,.314,.05);
  box(gun,navy,0,.006,.404,.255,.232,.063,.038);
  box(gun,rubber,0,-.124,.197,.207,.118,.472,.024);
  for(const k of [-1,1]) {
    box(gun,navy,k*.138,.012,.258,.021,.095,.218,.008);
    box(lights,ice,k*.15,.031,.255,.004,.012,.152);
    for(const z of [.183,.322])rod(gun,silver,[k*.136,-.015,z],[k*.152,-.015,z],.011);
    box(gun,azure,k*.065,.139,.26,.025,.015,.228,.004);
    box(gun,navy,k*.037,.139,.26,.011,.012,.227,.003);
  }
  box(gun,navy,0,.163,.025,.211,.061,.239,.015);
  // Open reflex sight and a recessed, illuminated rear status strip.
  const sight=group(gun,0,.182,.014);
  for(const k of [-1,1]) {
    box(sight,navy,k*.087,.057,0,.031,.141,.117,.009).rotation.z=k*.104;
    box(sight,porcelain,k*.098,.044,-.01,.036,.113,.109,.01).rotation.z=k*.104;
    box(lights,ice,k*.086,.07,.059,.007,.055,.005);
    box(sight,navy,k*.069,.126,0,.056,.031,.116,.008).rotation.z=-k*.66;
  }
  box(sight,navy,0,.139,0,.121,.027,.112,.008);
  box(sight,azure,0,.151,0,.115,.019,.109,.006);
  box(rig,new T.MeshBasicMaterial({color:0x20eaff,transparent:true,opacity:.22}),0,.245,.014,.15,.124,.006);
  box(lights,ice,0,.246,.019,.011,.011,.004,.001);
  box(gun,rubber,0,.167,.173,.147,.05,.146,.013).rotation.x=.28;
  for(let j=-2;j<=2;j++) box(lights,ice,j*.024,.193,.182,.011,.01,.044,.002).rotation.x=.28;
  // The supporting hand wraps around the forward grip.
  rod(hand,navy,[-.308,-.36,.139],[-.121,-.153,-.239],.147,.101);
  rod(hand,porcelain,[-.308,-.36,.139],[-.174,-.211,-.129],.163,.136,9);
  rod(hand,azure,[-.217,-.26,-.053],[-.181,-.22,-.117],.148,.144,9);
  box(hand,navy,-.076,-.126,-.236,.211,.14,.219,.042);
  for(let j=0;j<4;j++) {
    const z=-.328+j*.051;
    box(hand,rubber,-.134,-.063,z,.069,.134,.048,.013).rotation.z=-.27;
    box(hand,j===3?azure:porcelain,-.15,-.052,z,.057,.085,.046,.012).rotation.z=-.25;
  }
  box(hand,edge,-.118,-.073,-.119,.081,.086,.145,.028).rotation.x=.47;
  bake(gun);
  bake(hand);
  bake(lights,new T.MeshBasicMaterial({vertexColors:true}));
  const muzzle=group(rig,0,0,-.789);
  const flare=new T.MeshBasicMaterial({color:0xc7ffff});
  for(let j=0;j<4;j++)box(muzzle,flare,0,0,0,.032,.334,.09).rotation.z=j*.785;
  cyl(muzzle,flare,0,0,-.101,.086,0,.408).rotation.x=Math.PI/2;
  const offset=V();
  return {
    scene,camera,
    muzzlePosition(target,worldCamera) {
      // Convert the viewmodel muzzle to the same screen location in the world camera.
      muzzle.getWorldPosition(target).project(camera);
      target.z=.925;
      worldCamera.updateMatrixWorld();
      return target.unproject(worldCamera);
    },
    pose(aspect,t,step,move,recoil,flash) {
      camera.aspect=aspect;
      camera.updateProjectionMatrix();
      offset.set(.392+Math.sin(step)*move*.024,-.371+Math.cos(step*2)*move*.015+Math.sin(t*2.8)*.004,-.864+recoil*.098);
      rig.position.copy(offset);
      rig.rotation.set(.095+recoil*.106,.227,-.069+Math.sin(step)*move*.025);
      muzzle.visible=flash>0;
      muzzle.rotation.z=t*45;
    }
  };
}
