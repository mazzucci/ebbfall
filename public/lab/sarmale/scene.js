import { beat } from './music.js'

const art = {}
const background = document.querySelector('#room')
const foreground = document.querySelector('#scene')
const pulse = document.querySelector('#pulse')
const ctx = foreground.getContext('2d')
const pi = Math.PI
const finger = new Path2D(document.querySelector('#poke path').getAttribute('d'))
const clamp = n => Math.max(0,Math.min(1,n))
const ease = n => 1-(1-clamp(n))**3
let w,h,wide,roomHeight,roomWidth,roomLeft,dish,px,py,x,y,size
// Pack eight rolls per layer with the next layer turned across it.
const slots = [[0,.222],[-.137,.108],[.137,.108],[-.143,0],[.143,0],[-.137,-.115],[.137,-.115],[0,-.227]]
const flakes = Array.from({length:95},()=>[Math.random(),Math.random(),Math.random()])
const reduced = matchMedia('(prefers-reduced-motion: reduce)')

export async function load() {
  const files = 'kitchen table board knife drone pot stack bowl leaf roll burst filling happy proud laughing shocked carolers bunica title'
  await Promise.all(files.split(' ').map(async name=>{
    const img = new Image()
    img.src = 'art/'+name+'.webp'
    await img.decode()
    art[name] = img
  }))
}
function fit(canvas) {
  const dpr = Math.min(devicePixelRatio,2)
  canvas.width = Math.round(canvas.clientWidth*dpr)
  canvas.height = Math.round(canvas.clientHeight*dpr)
  const g = canvas.getContext('2d')
  g.setTransform(dpr,0,0,dpr,0,0)
  return g
}
export function arrange(game) {
  const bg = fit(background)
  fit(foreground)
  fit(pulse)
  w = foreground.clientWidth
  h = foreground.clientHeight
  wide = w/h >= 1.1
  roomHeight = h*(game ? (wide ? .432 : .267) : (wide ? .75 : .428))
  roomWidth = wide ? w : Math.max(w,roomHeight*1.16)
  roomLeft = (w-roomWidth)/2
  const kitchen = art.kitchen
  bg.drawImage(kitchen,roomLeft,0,roomWidth,roomHeight+1)
  bg.drawImage(art.table,0,roomHeight,w,h-roomHeight)
  const shade = bg.createRadialGradient(w*.5,h*.51,h*.12,w*.5,h*.5,Math.hypot(w,h)*.52)
  shade.addColorStop(0,'#21070000')
  shade.addColorStop(.76,'#1d050225')
  shade.addColorStop(1,'#19030099')
  bg.fillStyle=shade
  bg.fillRect(0,0,w,h)
  dish = Math.min(w*.35,h*.149)
  px = w*.5
  py = h*.384
  size = Math.min(w*.62,h*.26)
  x = w/2
  y = h*.619
  if (wide) {
    px = w*.772
    py = h*.605
    size = Math.min(h*.324,w*.236)
    dish = Math.min(h*.295,w*.222)
    y = h*.579
  }
  if(game) {
    // Keep the board above the controls on short screens and safe-area insets.
    const bottom=document.querySelector('#guide').getBoundingClientRect().top-5
    if(wide) y=Math.min(y,bottom-size*.65)
    else size=Math.min(size,(bottom-y)/.65)
    bg.save()
    bg.shadowColor='#260902ce'
    bg.shadowBlur=17
    bg.shadowOffsetY=9
    bg.drawImage(art.board,x-size*.717,y-size*.675,size*1.434,size*1.35)
    bg.restore()
  }
}
function photo(key,cx,cy,width,height=width,angle=0,shadow=0) {
  ctx.save()
  ctx.translate(cx,cy)
  ctx.rotate(angle)
  if (shadow) {
    ctx.shadowColor='#260902a8'
    ctx.shadowBlur=shadow
    ctx.shadowOffsetY=shadow*.6
    ctx.shadowOffsetX=shadow*.24
  }
  ctx.drawImage(art[key],-width/2,-height/2,width,height)
  ctx.restore()
}
function outside(t,s) {
  const playing=s.view==='game'
  const motion=reduced.matches ? 0 : t
  ctx.save()
  ctx.translate(roomLeft,0)
  // The arch and doorway are measured in the source photograph.
  ctx.save()
  ctx.scale(roomWidth/930,roomHeight/423)
  ctx.beginPath()
  ctx.moveTo(689,333);ctx.lineTo(689,141)
  ctx.quadraticCurveTo(692,55,773,26)
  ctx.quadraticCurveTo(860,58,865,142)
  ctx.lineTo(865,333);ctx.closePath()
  ctx.moveTo(398,423);ctx.lineTo(398,157)
  ctx.quadraticCurveTo(415,121,466,108)
  ctx.quadraticCurveTo(520,122,533,157)
  ctx.lineTo(533,423);ctx.closePath()
  ctx.restore()
  ctx.save()
  ctx.clip()
  if(playing && wide) {
    ctx.beginPath()
    ctx.rect(0,0,roomWidth,y-.64*size)
    ctx.clip()
  }
  ctx.fillStyle='#f9fcff'
  for(const [a,b,c] of flakes) {
    ctx.globalAlpha=.45+c*.5
    ctx.beginPath()
    const start=a<.5 ? .42 : .73
    ctx.arc((start+(a%.5)*.42)*roomWidth+Math.sin(motion+b*10)*4, ((b+motion*(.08+c*.13))%1)*roomHeight, .5+1.2*c,0,2*pi)
    ctx.fill()
  }
  ctx.restore()
  if(playing) {
    const visit=(t+28)%46
    if(visit<9) {
      const enter=ease(Math.min(visit,9-visit)/1.2)
      const width=Math.min(roomWidth*.213,roomHeight*.57)*(.72+.28*enter)
      ctx.save()
      ctx.globalAlpha=enter
      photo('carolers',roomWidth*.5,roomHeight*(wide ? .82 : .69)-width*.36,width,width*.727,.02*Math.sin(motion*pi/beat))
      ctx.restore()
    }
    if(s.drone) {
      const flight=ease(Math.min(t-60,65-t)/.85)
      const width=Math.min(roomWidth*.246,roomHeight*.66)*(.32+.68*flight)
      const dx=roomWidth*(.84-.04*flight),dy=roomHeight*(.33+.25*flight)+Math.sin(motion*5)*3
      photo('drone',dx,dy,width,width*.47,.075*Math.sin(motion*3),5)
    }
  }
  ctx.restore()
}
function ingredients(t,s) {
  const aside = wide ? Math.min(w*.265,h*.46) : w*.322
  const sy = wide ? h*.57 : h*.39
  const r = wide ? Math.min(dish*.79,w*.178) : Math.min(w*.263,dish*.84)
  photo('stack',x-aside,sy,r,r,-.19,10)
  photo('bowl',wide ? x-aside*1.43 : x+aside,wide ? h*.767 : sy,r,r,.13,11)
  const land = s.phase===5 ? clamp((t-s.since-s.show)/.37) : 1
  const d = dish*(1+.06*Math.sin(land*pi))
  photo('pot',px,py,d,d,0,13)
  ctx.save()
  ctx.beginPath()
  ctx.arc(px,py-.01*d,d*.317,0,2*pi)
  ctx.clip()
  const n=s.pot.length-(land<.94 ? 1 : 0)
  for(let i=Math.max(0,n-24);i<n;i++) {
    const a=Math.floor(i/8)*1.42-.29
    const [u,v]=slots[i%slots.length]
    const cx=px+d*(u*Math.cos(a)-v*Math.sin(a))
    const cy=py+d*(u*Math.sin(a)+v*Math.cos(a))
    const kind=s.pot[i]
    if(kind==='undone') continue
    const height=kind==='thin' ? .078 : kind==='burst' ? .18 : .127
    photo(kind==='burst'?'burst':'roll',cx,cy,d*.313,d*height,a+.045*Math.sin(i*5),2)
  }
  if(s.kind==='undone' && land===1) {
    const open=ease((t-s.since-s.show-.37)/.5)
    photo('leaf',px,py,d*.48,d*.54*open,.5)
    photo('filling',px,py,d*.34,d*.17,.5)
    if(open<.9) photo('roll',px,py+d*.19*open,d*.45,d*.2*(1-open),.5)
  }
  ctx.restore()
  if(n>0) for (let i=0;i<5;i++) {
    const k = (t*.48+i/5)%1
    const cx=px+Math.sin(k*6+i*2)*d*.18, cy=py-d*k*.7
    const mist=ctx.createRadialGradient(cx,cy,0,cx,cy,d*.105)
    mist.addColorStop(0,'rgba(255,245,220,'+.46*Math.sin(pi*k)+')')
    mist.addColorStop(1,'#ffecd600')
    ctx.fillStyle=mist
    ctx.fillRect(cx-d*.11,cy-d*.11,d*.22,d*.22)
  }
  return land
}
function arrow(cx,cy,angle,scale) {
  ctx.save()
  ctx.translate(cx,cy)
  ctx.rotate(angle)
  ctx.scale(scale,scale)
  ctx.shadowBlur=5
  ctx.shadowColor='#3a1003'
  ctx.lineCap=ctx.lineJoin='round'
  ctx.beginPath()
  ctx.moveTo(-18,0);ctx.lineTo(16,0)
  ctx.moveTo(4,-12);ctx.lineTo(16,0);ctx.lineTo(4,12)
  ctx.lineWidth=9; ctx.strokeStyle='#6a2a11'; ctx.stroke()
  ctx.lineWidth=5; ctx.strokeStyle='#fff5bb'; ctx.stroke()
  ctx.restore()
}
function meter(amount) {
  const width = Math.min(w*.63,size*1.11,270), top=y+size*.47
  ctx.save()
  ctx.translate(x-width/2,top)
  ctx.shadowColor='#210700bb';ctx.shadowBlur=9
  ctx.beginPath();ctx.roundRect(-5,-5,width+10,25,12)
  ctx.fillStyle='#381c0f';ctx.fill()
  ctx.shadowBlur=0
  ctx.save()
  ctx.beginPath();ctx.roundRect(0,0,width,15,8);ctx.clip()
  for (const [start,color] of [[0,'#ffc659'],[.4,'#6bcc5e'],[.68,'#f4472d']]) {
    ctx.fillStyle=color;ctx.fillRect(start*width,0,width,15)
  }
  ctx.restore()
  ctx.beginPath();ctx.roundRect(amount*width-4,-7,8,29,4)
  ctx.strokeStyle='#52220e';ctx.lineWidth=2;ctx.stroke()
  ctx.fillStyle='#fff';ctx.fill()
  ctx.restore()
}
// Project each loose flap around its crease, revealing the shaded underside.
function flap(side,progress,sz) {
  if (progress<=0) return
  ctx.save()
  ctx.scale(side,1)
  const fold = .235*sz
  const angle = progress*pi*.94
  const span = Math.cos(angle)
  ctx.translate(fold,0)
  ctx.scale(span,1+.065*Math.sin(angle))
  ctx.beginPath()
  ctx.rect(-1,-sz/2,.27*sz,sz)
  ctx.clip()
  // Leave a soft highlight on the rounded crease.
  ctx.filter = span < 0 ? 'brightness(0.86)' : 'none'
  ctx.drawImage(art.leaf,-sz/2-fold,-sz/2,sz,sz)
  if(span<0) {
    const light=ctx.createLinearGradient(0,0,.092*sz,0)
    light.addColorStop(0,'#612c094d')
    light.addColorStop(.34,'#fff4b34d')
    light.addColorStop(1,'#fff4b300')
    ctx.fillStyle=light
    ctx.fillRect(0,-sz*.383,sz*.092,sz*.748)
  }
  ctx.restore()
}
function leaf(t,s,rolling) {
  const dt=t-s.since
  const place=s.phase===0 ? ease(dt/.24) : 1
  const sz=size*(.68+.32*place)
  const left=s.left===null ? 0 : ease((t-s.left)/.235)
  const right=s.right===null ? 0 : ease((t-s.right)/.235)
  ctx.save()
  ctx.translate(x-(1-place)*size*.53,y-(1-place)*size*.7)
  ctx.rotate(-.16*(1-place))
  ctx.save()
  ctx.beginPath()
  ctx.rect((left ? -.235 : -.5)*sz,-sz/2,sz*(1-(left? .265:0)-(right? .265:0)),sz*(1-rolling))
  ctx.clip()
  photo('leaf',0,0,sz,sz)
  if (s.phase>=1 || s.hold!==null) {
    const k = s.phase===1 && !s.metered ? clamp(dt/.24) : 1
    const width=sz*(.19+s.amount*.47)*(1+.2*Math.sin(pi*k))
    photo('filling',sz*.36*(1-k),sz*(.238-.75*(1-k)),width,width*.47,0,6)
  }
  flap(-1,left,sz)
  flap(1,right,sz)
  ctx.restore()
  if (rolling) {
    const height = sz*(.155+.12*s.amount-.009*s.hits)
    photo('roll',0,sz*(.43-rolling*.84),sz*.51,height*(.6+.5*rolling),0,6)
  }
  ctx.restore()
}
function textBadge(str,cx,cy,color='#ffdd7e') {
  ctx.save()
  ctx.translate(cx,cy)
  ctx.font='bold '+Math.min(26,Math.max(18,size*.1))+'px Georgia,serif'
  ctx.textAlign='center';ctx.textBaseline='middle'
  ctx.lineJoin='round';ctx.strokeStyle='#562011';ctx.lineWidth=6
  ctx.strokeText(str,0,0);ctx.fillStyle=color;ctx.fillText(str,0,0)
  ctx.restore()
}
function beatTrack(t) {
  const g = pulse.getContext('2d'), width = pulse.clientWidth, height = pulse.clientHeight
  const phase = t/beat%1
  g.clearRect(0,0,width,height)
  g.save()
  g.translate(width/2,height/2)
  g.fillStyle='#ecd79466';g.fillRect(-width*.46,-.5,width*.92,1)
  for (let j=-3;j<=3;j++) {
    const q = Math.abs(j)-phase
    if(q<0) continue
    g.save()
    g.translate(Math.sign(j)*q*width*.17,0)
    g.rotate(pi/4)
    g.fillStyle=q<1 ? '#ffe596' : '#c89c62'
    g.globalAlpha=clamp(3-q)
    g.fillRect(-4,-4,8,8)
    g.restore()
  }
  const hit = Math.abs(phase-.5)>.32
  g.beginPath();g.arc(0,0,height*.44,0,pi*2)
  g.fillStyle=hit ? '#ffd36d' : '#18392e';g.fill()
  g.strokeStyle='#ffcf76';g.lineWidth=2;g.stroke()
  g.fillStyle=hit ? '#762916' : '#ffd36d'
  g.beginPath()
  for(let i=0;i<16;i++){
    const r = height*(i%2 ? .12 : .31)
    g.lineTo(Math.cos(i*pi/8)*r,Math.sin(i*pi/8)*r)
  }
  g.fill();g.restore()
}
// A loose cabbage rib projects past the open end until the knife comes down.
function trim(t,s,bounce) {
  const cutting=s.phase===4
  const cut=cutting ? clamp((t-s.since)/.25) : 0
  const k=ease((t-s.rolled-.25)/.17)
  const cy=y-.4*size*(1-k)
  const width=size*(.51+.2*k)
  const edge=x+width*.43
  const height=width*(s.amount<.4 ? .235 : .456-.016*s.hits)
  ctx.save()
  ctx.globalAlpha=1-cut
  photo('leaf',edge+size*(.025+.17*cut),cy+size*.18*cut,size*.25,size*.16,1.48+cut*2)
  ctx.restore()
  photo('roll',x,cy,width,height,0,7)
  if(cut<1) {
    const lift=cutting ? Math.sin(pi*cut)*.14 : bounce*.025
    photo('knife',edge+size*(.1-.065*lift),cy+size*(-.015+lift),size*.14,size*.74,-.13+cut*.19,7)
  }
  if(cutting) {
    const delta=s.tuckAt-t
    const green=Math.abs(delta)<=s.window
    ctx.save()
    ctx.translate(edge,cy)
    const r=size*.092
    ctx.lineWidth=3
    ctx.strokeStyle='#fff4bf'
    ctx.fillStyle=green ? '#238447f5' : '#6c2e16db'
    ctx.beginPath();ctx.arc(0,0,r,0,pi*2);ctx.fill();ctx.stroke()
    ctx.beginPath();ctx.arc(0,0,r*(1.23+1.5*clamp(delta/beat)),0,pi*2)
    ctx.strokeStyle=green ? '#92ff81' : '#fff2b9'
    ctx.stroke()
    ctx.restore()
    // Use the same fingertip glyph as the fourth step in the guide.
    ctx.save()
    ctx.translate(edge,cy)
    ctx.scale(r/16,r/16)
    ctx.translate(-12,-12)
    ctx.lineWidth=2.3
    ctx.strokeStyle='#fff9da'
    ctx.lineJoin=ctx.lineCap='round'
    ctx.stroke(finger)
    ctx.restore()
  }
}
function result(t,s,land) {
  const dt=t-s.since
  const burst=s.kind==='burst'
  const rise=ease((dt-.25)/.16)
  const width=size*(burst ? .51+.36*rise : .71)*(1-land)+dish*.22*land
  const height=width*(burst ? .63 : s.kind==='thin' ? .235 : .456-s.hits*.016)
  const smooth=s.award ? Math.sin(dt*8*pi)*Math.sin(pi*clamp(dt/s.show)) : 0
  if(s.award && dt<.16) {
    const tuck=1-ease(dt/.16)
    photo('leaf',x+width*.42,y,size*.18*tuck,size*.12,1.53)
  }
  const cx=x+(px-x)*land,cy=y+(py-y)*land-size*.26*Math.sin(pi*land)+size*.092*smooth
  const squeeze=s.award ? Math.sin(pi*clamp(dt/.16)) : 0
  if(land<1) photo(burst?'burst':'roll',cx-size*.032*squeeze,cy,width*(1-.1*squeeze),height*(1+.04*smooth),land*2.1+.025*smooth,9)
  if(burst && dt<1) for (let i=0;i<16;i++) {
    const a=i*2.4,k=(dt-.25)/.75
    photo('filling',x+Math.cos(a)*size*k*.74,y+size*(Math.sin(a)*k*.64+.34*k*k),size*.07*(1-k),size*.05*(1-k),a+k*7)
  }
  if(s.kind!=='undone' || land===1) textBadge(s.result,x,y-size*(s.kind==='undone'?0:.37))
}
export function draw(t,s) {
  ctx.clearRect(0,0,w,h)
  outside(t,s)
  if(s.view!=='game') return
  const land=ingredients(t,s)
  const bounce=reduced.matches ? 0 : Math.sin(2*pi*t/beat)
  const dt=t-s.since
  if(s.phase<3) {
    leaf(t,s,0)
    if(s.phase===0) meter(s.amount)
    if(s.phase===1) {
      const dx=size*(.475-.025*bounce)
      if(s.left===null) arrow(x-dx,y,0,size/210)
      if(s.right===null) arrow(x+dx,y,pi,size/210)
    }
    if(s.phase===2) arrow(x,y-size*(.25+.04*bounce),-pi/2,size/205)
  } else if(t-s.rolled<.25) leaf(t,s,(t-s.rolled)/.25)
  else if(s.phase<5) trim(t,s,bounce)
  else result(t,s,land)
  if(s.phase<5 && t-s.flash<.39) textBadge('Perfect!',x,y-size*(.46+.13*dt))
  beatTrack(t)
}
