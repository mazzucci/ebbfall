import * as T from './vendor/three.module.js';

export const V = (x=0,y=0,z=0) => new T.Vector3(x,y,z);
export const flat = new T.MeshStandardMaterial({vertexColors:true, flatShading:true, roughness:.84});
const palette = new Map(), primitives = new Map();
export function group(parent,x=0,y=0,z=0) {
  const o = new T.Group();
  o.position.set(x,y,z);
  parent?.add(o);
  return o;
}
export function mesh(parent,geo,color,x=0,y=0,z=0) {
  if (!palette.has(color)) palette.set(color,new T.MeshStandardMaterial({color,flatShading:true}));
  const o = new T.Mesh(geo, color?.isMaterial ? color : palette.get(color));
  o.position.set(x,y,z);
  parent?.add(o);
  return o;
}
export function geometry(points,colors) {
  const geo = new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(points,3));
  if(colors) geo.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  geo.computeVertexNormals();
  return geo;
}
// A clipped cuboid with broad planar faces and narrow edge highlights.
function chamfer(w,h,d,b) {
  const dims=[w/2,h/2,d/2], pts=[];
  b=Math.min(b,...dims.map(v=>v*.98));
  function face(...p) {
    const n=p[1].clone().sub(p[0]).cross(p[2].clone().sub(p[0]));
    if(n.dot(p[0])<0) p.reverse();
    for(let i=2;i<p.length;i++) pts.push(...p[0],...p[i-1],...p[i]);
  }
  function point(sign,axis) {
    return V(...dims.map((v,i)=>sign[i]*(v-(axis===i?0:b))));
  }
  for(let i=0;i<3;i++) for(const a of [-1,1]) {
    const q=(u,v)=>{const s=[];s[i]=a;s[(i+1)%3]=u;s[(i+2)%3]=v;return s};
    face(...[[-1,-1],[1,-1],[1,1],[-1,1]].map(([u,v])=>point(q(u,v),i)));
    for(const c of [-1,1]) {
      const j=(i+1)%3;
      face(point(q(c,1),i),point(q(c,-1),i),point(q(c,-1),j),point(q(c,1),j));
      if(!i) for(const e of [-1,1]) face(...[0,1,2].map(k=>point(q(c,e),k)));
    }
  }
  return geometry(pts);
}
function cached(id,fn) {
  if(!primitives.has(id)) primitives.set(id,fn());
  return primitives.get(id);
}
export function box(p,c,x,y,z,w,h,d,b=0) {
  if (b) return mesh(p,cached([w,h,d,b].join(),()=>chamfer(w,h,d,b)),c,x,y,z);
  const o=mesh(p,cached('cube',()=>new T.BoxGeometry()),c,x,y,z);
  o.scale.set(w,h,d);
  return o;
}
export function ball(p,c,x,y,z,w,h=w,d=w,detail=0) {
  const o=mesh(p,cached('ball'+detail,()=>new T.DodecahedronGeometry(1,detail)),c,x,y,z);
  o.scale.set(w,h,d);
  return o;
}
export function cyl(p,c,x,y,z,t,b,h,n=8) {
  return mesh(p,cached('c'+[t,b,h,n].join(),()=>new T.CylinderGeometry(t,b,h,n)),c,x,y,z);
}
export function rod(p,c,a,b,r,s=r,n=7) {
  const u=V(...a),v=V(...b),m=u.clone().lerp(v,.5);
  const o=cyl(p,c,...m,s,r,u.distanceTo(v),n);
  o.quaternion.setFromUnitVectors(V(0,1,0),v.sub(u).normalize());
  return o;
}
export function panel(p,c,points) {
  const pos=[];
  for(let i=2;i<points.length;i++) pos.push(...points[0],...points[i-1],...points[i]);
  return mesh(p,geometry(pos),c);
}
// Bake a hierarchy into one vertex-colored draw. Animated joints are baked separately.
export function bake(root,material=flat,cast=true) {
  root.updateWorldMatrix(true,true);
  const inv=root.matrixWorld.clone().invert(), m=new T.Matrix4(), v=V(),pos=[],rgb=[];
  root.traverse(o=>{
    if(!o.isMesh) return;
    m.multiplyMatrices(inv,o.matrixWorld);
    const g=o.geometry, a=g.attributes.position, col=g.attributes.color;
    for(let i=0;i<(g.index?.count??a.count);i++) {
      const k=g.index?g.index.getX(i):i;
      v.fromBufferAttribute(a,k).applyMatrix4(m);
      pos.push(v.x,v.y,v.z);
      if(col) rgb.push(col.getX(k),col.getY(k),col.getZ(k));
      else {const c=o.material.color;rgb.push(c.r,c.g,c.b)}
    }
  });
  root.clear();
  const o=new T.Mesh(geometry(pos,rgb),material);
  o.castShadow=cast;
  o.receiveShadow=true;
  root.add(o);
  return o;
}
export function batch(scene,geo,material=flat,capacity=64,cast=true) {
  const o=new T.InstancedMesh(geo,material,capacity);
  o.count=0;
  o.frustumCulled=false;
  o.castShadow=cast;
  o.receiveShadow=true;
  o.instanceMatrix.setUsage(T.DynamicDrawUsage);
  scene.add(o);
  return o;
}
