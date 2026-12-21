import * as T from '../fps/vendor/three.module.js';
import {skyMap} from './assets.js';

// The panorama contains a real field. Keep only the cloud deck above the modeled valley.
export function clouds(scene){
  const sky=new T.Mesh(new T.SphereGeometry(270,64,48),new T.ShaderMaterial({
    uniforms:{panorama:{value:skyMap},rotation:{value:new T.Matrix3().setFromMatrix4(
      new T.Matrix4().makeRotationY(-scene.environmentRotation.y))}},
    depthWrite:false,side:T.BackSide,
    vertexShader:`varying vec3 dir;
      void main(){dir=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`uniform sampler2D panorama;
      uniform mat3 rotation;
      varying vec3 dir;
      #include <common>
      void main(){
        vec3 ray=normalize(rotation*dir);
        float h=max(0.,ray.y);
        ray.y=.22+1.8*h;
        vec3 hdr=texture2D(panorama,equirectUv(normalize(ray))).rgb;
        float light=dot(hdr,vec3(.23,.64,.13));
        vec3 sky=mix(vec3(.30,.54,.83),vec3(.065,.21,.51),smoothstep(0.,.57,h));
        vec3 cloud=mix(sky,hdr*vec3(.96,.96,.98),smoothstep(.81,2.23,light));
        vec3 horizon=vec3(.78,.87,.98);
        gl_FragColor=vec4(mix(horizon,cloud,smoothstep(.015,.33,h)),1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  }));
  sky.renderOrder=-1;
  scene.add(sky);
  return sky;
}

// Build an alpha-tested fir bough from overlapping sprays of needles.
function spruceMap(rand){
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=1024;
  const c=canvas.getContext('2d');
  function stroke(x,y,a,b,w,t){
    c.strokeStyle=t;
    c.lineWidth=w;
    c.beginPath();c.moveTo(x,y);c.lineTo(a,b);c.stroke();
  }
  stroke(512,1024,512,54,14,'#644e31');
  function spray(x,y,dx,dy){
    stroke(x,y,x+dx,y+dy,8,'#33432b');
    for(let j=0;j<56;j++){
      const f=rand(),s=rand()<.5?-1:1;
      const u=x+dx*f,v=y+dy*f;
      const a=Math.atan2(dy,dx)+s*(.25+rand()*.81);
      const l=(32+rand()*64)*(1-.53*f);
      const shade=Math.floor(43+f*34+rand()*54);
      stroke(u,v,u+Math.cos(a)*l,v+Math.sin(a)*l,3+rand()*5,
        'rgb('+(.78*shade)+','+shade+','+(.6*shade)+')');
    }
  }
  for(let i=0;i<29;i++){
    const f=i/29,s=i%2?-1:1;
    const y=995-f*901;
    const length=(.81+rand()*.35)*(1-f*.87);
    const dx=s*354*length,dy=-238*length;
    spray(512,y,dx,dy);
    for(let j=0;j<4;j++)spray(512+dx*j/7,y+dy*j/7,dx*.36,dy*(.22+rand()*.58));
  }
  const map=new T.CanvasTexture(canvas);
  map.colorSpace=T.SRGBColorSpace;
  return map;
}

export function forest(scene,rand,ground){
  const pos=[],uv=[],colors=[],norm=[],index=[];
  for(let i=0;i<184;i++){
    const f=(i+.4)/185,a=i*2.399+rand()*.28;
    const y=.06+.91*f,length=(.133+rand()*.158)*(1-f*.87),w=length*.392,roll=rand()*2.4-1.2;
    const s=Math.sin(a),c=Math.cos(a);
    const base=pos.length/3;
    for(const v of [0,.5,1])for(const k of [-1,1]){
      const r=length*v;
      pos.push(s*r+k*w*c*Math.cos(roll),y+r*(f*.58-1.08+.46*v)+k*w*Math.sin(roll),c*r-k*w*s*Math.cos(roll));
      norm.push(.6*s,.8,.6*c);
      const shade=(.28+f*.42+v*.47)*(.64+rand()*.68);
      colors.push(shade,shade,shade);
      uv.push(k*.5+.5,v);
    }
    index.push(base,base+1,base+2,base+1,base+3,base+2,base+2,base+3,base+4,base+3,base+5,base+4);
  }
  const geo=new T.BufferGeometry();
  for(const [key,arr,n] of [['position',pos,3],['uv',uv,2],['color',colors,3],['normal',norm,3]])
    geo.setAttribute(key,new T.Float32BufferAttribute(arr,n));
  geo.setIndex(index);
  const firs=new T.InstancedMesh(geo,new T.MeshStandardMaterial({map:spruceMap(rand),alphaTest:.42,
    vertexColors:true,side:T.DoubleSide,roughness:.95}),340);
  firs.material.onBeforeCompile=s=>{
    s.fragmentShader=s.fragmentShader.replace('#include <normal_fragment_begin>',T.ShaderChunk.normal_fragment_begin+'\n normal *= faceDirection;');
  };
  const trunks=new T.InstancedMesh(new T.CylinderGeometry(.004,.017,.94,9).translate(0,.47,0),
    new T.MeshStandardMaterial({color:0x483424}),340);
  const tree=new T.Object3D();
  let n=0;
  for(let j=0;j<340;j++){
    const a=j*2.399,r=15.9+rand()**.78*29,x=Math.cos(a)*r,z=Math.sin(a)*r;
    if(z<0&&Math.abs(x)<8+r*.08)continue;
    const h=(4+rand()*8)*(.6+.4*T.MathUtils.smoothstep(r,16,29));
    tree.position.set(x,Math.max(ground(x,z),-6)-.22,z);
    tree.rotation.y=rand()*6.28;
    tree.scale.set(h*1.04,h,h*1.04);
    tree.updateMatrix();
    firs.setMatrixAt(n,tree.matrix);
    firs.setColorAt(n,new T.Color().setRGB(.69+rand()*.28,.78+rand()*.33,.82+rand()*.48));
    trunks.setMatrixAt(n++,tree.matrix);
  }
  firs.count=trunks.count=n;
  scene.add(firs,trunks);
}
