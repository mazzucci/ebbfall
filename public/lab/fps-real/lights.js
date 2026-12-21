import * as T from '../fps/vendor/three.module.js';

// Small depth-tested halos around the emitters. Keep the HUD and sky out of the glow.
let map;
export function halo(parent,x,y,z,w,h,strength){
  if(!map){
    const c=document.createElement('canvas');
    c.width=c.height=128;
    const ctx=c.getContext('2d'),g=ctx.createRadialGradient(64,64,0,64,64,64);
    for(const [d,a] of [[0,1],[.16,.66],[.42,.26],[.7,.063],[1,0]])g.addColorStop(d,'rgba(255,255,255,'+a+')');
    ctx.fillStyle=g;
    ctx.fillRect(0,0,128,128);
    map=new T.CanvasTexture(c);
  }
  const sprite=new T.Sprite(new T.SpriteMaterial({map,color:0x12eaff,depthWrite:false,transparent:true,
    blending:T.AdditiveBlending,opacity:strength,toneMapped:false}));
  sprite.position.set(x,y,z);
  sprite.scale.set(w,h,1);
  parent.add(sprite);
}
