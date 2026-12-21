import { beat } from './music.js'
import { batch } from './recipe.js'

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
  const files = 'kitchen table board knife pot stack bowl leaf roll burst filling happy proud laughing shocked carolers bunica title basket hearth supper hand lid cooked taste'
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
  backdrop=null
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
  if(playing && s.seconds) {
    const enter=reduced.matches ? 1 : ease((t-s.arrival)/.5)
    const width=Math.min(roomWidth*.195,roomHeight*.59)*(.78+.22*enter)
    const cx=roomWidth*.834
    const cy=roomHeight*(wide ? .80 : .64)-width*.36
    ctx.save()
    ctx.globalAlpha=enter
    photo('carolers',cx,cy,width,width*.727,.02*Math.sin(motion*pi/beat))
    const give=reduced.matches ? 1 : ease((t-s.arrival-.42)/.72)
    ctx.globalAlpha=give
    photo('basket',cx-width*(.8-.34*give),cy+width*(wide ? .20 : .055),width*.39,width*.46,0,3)
    ctx.restore()
  }
  ctx.restore()
}
// Preserve the painted rim. Reveal the glazed interior around a shrinking
// patch of the original filling, with area proportional to the grams left.
function bowl(cx,cy,r,s) {
  ctx.save()
  ctx.translate(cx,cy)
  ctx.rotate(.13)
  photo('bowl',0,0,r,r,0,11)
  const bx=-.015*r, by=-.006*r, radius=r*.36
  const glaze=ctx.createRadialGradient(bx,by+.09*r,.05*r,bx,by,radius)
  for(const [at,color] of [[0,'#fff8df'],[.7,'#e4ccb0'],[.94,'#c09a72'],[1,'#916338']]) glaze.addColorStop(at,color)
  ctx.fillStyle=glaze
  ctx.beginPath()
  ctx.arc(bx,by,radius,0,2*pi)
  ctx.fill()
  if(s.remaining) {
    const portion=radius*Math.sqrt(s.remaining/batch)
    ctx.beginPath()
    for(let i=0;i<96;i++) {
      const a=i*pi/48
      const edge=portion*(.98+.018*Math.sin(7*a)+.014*Math.cos(19*a))
      ctx.lineTo(bx+Math.cos(a)*edge,by+Math.sin(a)*edge)
    }
    ctx.closePath()
    ctx.shadowColor='#522006b0';ctx.shadowBlur=4;ctx.shadowOffsetY=2
    ctx.fillStyle='#862d15';ctx.fill()
    ctx.shadowColor='transparent'
    ctx.clip()
    photo('bowl',0,0,r)
  }
  ctx.restore()
  ctx.save()
  ctx.font='bold '+(wide ? 15 : w<360 ? 11 : 12)+'px Georgia,serif'
  const width=ctx.measureText(s.meatLabel).width+18
  const labelX=Math.max(width/2+5,Math.min(w-width/2-5,cx))
  ctx.translate(labelX,cy+r*.47)
  ctx.fillStyle=s.rush ? '#871c16' : '#381c0f'
  ctx.strokeStyle='#ffd587';ctx.lineWidth=1.5
  ctx.beginPath();ctx.roundRect(-width/2,-12,width,24,12);ctx.fill();ctx.stroke()
  ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle='#fff3d5'
  ctx.fillText(s.meatLabel,0,1)
  ctx.restore()
  return labelX-width/2
}
function ingredients(t,s) {
  const aside = wide ? Math.min(w*.265,h*.46) : w*.322
  const sy = wide ? h*.57 : h*.39
  const r = wide ? Math.min(dish*.79,w*.178) : Math.min(w*.263,dish*.84)
  photo('stack',x-aside,sy,r,r,-.19,10)
  const bowlLabelLeft=bowl(wide ? x-aside*1.43 : x+aside,wide ? h*.767 : sy,r,s)
  const land = s.phase===5 ? clamp((t-s.since-s.show)/.37) : 1
  const toPot=s.award && !reduced.matches
  const d = dish*(1+(toPot ? .06*Math.sin(land*pi) : 0))
  photo('pot',px,py,d,d,0,13)
  ctx.save()
  ctx.beginPath()
  ctx.arc(px,py-.01*d,d*.317,0,2*pi)
  ctx.clip()
  const n=s.pot.length-(s.award && land<.94 ? 1 : 0)
  for(let i=Math.max(0,n-24);i<n;i++) {
    const a=Math.floor(i/8)*1.42-.29
    const [u,v]=slots[i%slots.length]
    const cx=px+d*(u*Math.cos(a)-v*Math.sin(a))
    const cy=py+d*(u*Math.sin(a)+v*Math.cos(a))
    const item=s.pot[i]
    photo('roll',cx,cy,d*.313*item.size,d*(item.fault ? .08 : .127)*item.size,a+.045*Math.sin(i*5),2)
  }
  ctx.restore()
  if(s.target) {
    const cx=wide ? px : Math.min(px,bowlLabelLeft-63), cy=py+d*.41
    ctx.save()
    ctx.fillStyle='#381c0f';ctx.strokeStyle='#ffd587';ctx.lineWidth=1.5
    ctx.beginPath();ctx.roundRect(cx-58,cy-13,116,26,13);ctx.fill();ctx.stroke()
    ctx.font='bold 13px Georgia,serif';ctx.textBaseline='middle';ctx.fillStyle='#ffdc85'
    ctx.fillText(s.sizeLabel,cx-48,cy+1)
    photo('roll',cx+26,cy,40*s.target,16*s.target)
    ctx.restore()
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
function meter(s) {
  const {center,margin}=s.meter
  const width = Math.min(w*.68,Math.max(158,size*1.15),286)
  ctx.save()
  ctx.translate(x-width/2,y-size*.49-7)
  ctx.shadowColor='#210700bb';ctx.shadowBlur=9
  ctx.beginPath();ctx.roundRect(-5,-5,width+10,26,13)
  ctx.fillStyle='#381c0f';ctx.fill()
  ctx.shadowBlur=0
  ctx.save()
  ctx.beginPath();ctx.roundRect(0,0,width,16,8);ctx.clip()
  for(const [start,color] of [[0,'#ffc659'],[center-margin,'#65d66b'],[center+margin,'#f4472d']]) {
    ctx.fillStyle=color;ctx.fillRect(start*width,0,width,16)
  }
  ctx.fillStyle='#244622'
  for(const edge of [center-margin,center+margin]) ctx.fillRect(edge*width-1,0,2,16)
  ctx.restore()
  const mark=s.mark*width
  ctx.beginPath()
  ctx.moveTo(mark,-7);ctx.lineTo(mark+7,1);ctx.lineTo(mark,9);ctx.lineTo(mark-7,1);ctx.closePath()
  ctx.strokeStyle='#64300d';ctx.lineWidth=3;ctx.stroke()
  ctx.fillStyle='#ffdc58';ctx.fill()
  ctx.beginPath();ctx.roundRect(s.amount*width-4,-7,8,30,4)
  ctx.strokeStyle='#52220e';ctx.lineWidth=3;ctx.stroke()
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
  const sz=size*s.leaf.scale*(.68+.32*place)
  const left=s.left===null ? 0 : ease((t-s.left)/.235)
  const right=s.right===null ? 0 : ease((t-s.right)/.235)
  ctx.save()
  ctx.translate(x-(1-place)*size*.53,y-(1-place)*size*.7)
  ctx.rotate(-.16*(1-place))
  ctx.save()
  ctx.beginPath()
  ctx.rect((left ? -.235 : -.5)*sz,-sz/2,sz*(1-(left? .265:0)-(right? .265:0)),sz*(1-rolling))
  ctx.clip()
  if(s.leaf.name==='torn') {
    ctx.beginPath()
    ctx.moveTo(-sz/2,-sz/2);ctx.lineTo(sz/2,-sz/2)
    ctx.lineTo(.5*sz,-.02*sz);ctx.lineTo(.26*sz,-.05*sz)
    ctx.lineTo(.31*sz,-.105*sz);ctx.lineTo(.12*sz,-.18*sz)
    ctx.lineTo(.5*sz,.15*sz);ctx.lineTo(sz/2,sz/2);ctx.lineTo(-sz/2,sz/2)
    ctx.closePath();ctx.clip()
  }
  photo('leaf',0,0,sz,sz)
  if (s.phase>=1 || s.hold!==null) {
    const width=sz*(.19+(s.phase===0 ? s.amount : s.fill)*.47)
    photo('filling',0,sz*.238,width,width*.47,0,6)
  }
  flap(-1,left,sz)
  flap(1,right,sz)
  ctx.restore()
  if (rolling) {
    const height = sz*(.155+.12*s.fill)
    photo('roll',0,sz*(.43-rolling*.72),sz*.51,height*(.6+.5*rolling),0,6)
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
// Share these centers between touch hit testing and the drawn targets.
const endOffset=.31
export function endAt(tx,ty) {
  if(Math.abs(ty-y)>Math.max(36,size*.23) || Math.abs(tx-x)>size*.53+12) return
  return Math.abs(tx-x)<size*.105 ? 'middle' : tx<x ? 'left' : 'right'
}

function target(cx,cy,held) {
  const r=Math.max(19,size*.098)
  ctx.save()
  ctx.translate(cx,cy)
  ctx.lineWidth=3
  ctx.strokeStyle='#fff4bf'
  ctx.fillStyle=held ? '#238447' : '#6c2e16'
  ctx.beginPath();ctx.arc(0,0,r,0,pi*2);ctx.fill();ctx.stroke()
  ctx.scale(r/16,r/16)
  ctx.translate(-12,-12)
  ctx.lineWidth=2.2
  ctx.strokeStyle='#fff9da'
  ctx.lineJoin=ctx.lineCap='round'
  ctx.stroke(finger)
  ctx.restore()
}
// The index finger approaches from outside the roll and presses toward its center.
function press(cx,cy,side,age) {
  const reach=Math.sin(pi*clamp(age/.36))
  if(!reach) return
  ctx.save()
  ctx.translate(cx+side*size*(.17-.23*reach),cy+size*(1-reach)*.13)
  ctx.scale(side*size/220,size/220)
  ctx.rotate(.62)
  ctx.globalAlpha=clamp(reach*3)
  const skin=ctx.createLinearGradient(0,-12,0,26)
  skin.addColorStop(0,'#ffdfad');skin.addColorStop(.55,'#efa877');skin.addColorStop(1,'#bb633f')
  ctx.shadowColor='#431800aa';ctx.shadowBlur=6;ctx.shadowOffsetY=4
  ctx.fillStyle=skin;ctx.strokeStyle='#783c24';ctx.lineWidth=1.6
  ctx.beginPath()
  ctx.moveTo(62,-13);ctx.quadraticCurveTo(50,-18,36,-12)
  ctx.lineTo(11,-11);ctx.bezierCurveTo(-5,-11,-4,9,9,10)
  ctx.lineTo(32,11);ctx.bezierCurveTo(23,15,26,26,35,26)
  ctx.bezierCurveTo(31,35,42,40,49,37);ctx.quadraticCurveTo(62,45,76,30)
  ctx.lineTo(84,-5);ctx.closePath();ctx.fill();ctx.stroke()
  ctx.shadowBlur=ctx.shadowOffsetY=0
  ctx.fillStyle='#ffdfc3';ctx.strokeStyle='#cd805e';ctx.lineWidth=1
  ctx.beginPath();ctx.roundRect(4,-8,14,11,5);ctx.fill();ctx.stroke()
  ctx.beginPath();ctx.moveTo(32,11);ctx.lineTo(46,12);ctx.moveTo(35,26);ctx.lineTo(46,25);ctx.stroke()
  ctx.restore()
}

function rollEnd(t,s,side,cx,cy) {
  const age=t-s.since
  const sealed=s.phase===5 && s.fault!=='open'
  const open=sealed ? 1-ease(age/.24) : 1
  if(open>0) {
    ctx.save()
    ctx.translate(cx+side*size*(.05*open-.025),cy)
    ctx.beginPath()
    ctx.ellipse(0,0,size*.051*open,size*.102*Math.sqrt(open),0,0,2*pi)
    ctx.fillStyle='#6a330e';ctx.fill()
    ctx.strokeStyle='#d8ac49';ctx.lineWidth=3;ctx.stroke()
    ctx.clip()
    photo('filling',0,0,size*.22,size*.091*open,pi/2)
    ctx.restore()
  }
  if(s.phase===4) {
    const held=s.hold!==null && (s.both || s.side===(side<0?'left':'right'))
    target(x+side*size*endOffset,cy,held)
  } else if(sealed && age<.36) press(cx,cy,side,age)
  if(s.phase===5 && s.fault==='squeeze') {
    const k=ease(age/.36)
    photo('filling',cx+side*size*k*.19,cy+size*k*.12,size*.23*k,size*.13*k,side*.42)
  }
}

function trim(t,s,bounce) {
  const k=ease((t-s.rolled)/.2)
  const cy=y-.23*size*(1-k)
  const width=size*(.51+(.71*s.size-.51)*k)
  const edge=x+width*.48
  const age=s.cutAt===null ? -1 : t-s.cutAt
  const fall=clamp((age-.1)/.48)
  if(fall<1) {
    ctx.save()
    ctx.globalAlpha=clamp((1-fall)*3)
    ctx.translate(edge+size*(.09+.135*fall),cy+size*.5*fall*fall)
    ctx.rotate(1.54+fall*2.6)
    // Cut a strip through the thick central rib of the leaf.
    ctx.scale(size,size)
    ctx.beginPath()
    ctx.moveTo(-.052,.126);ctx.lineTo(-.041,-.065)
    ctx.quadraticCurveTo(-.03,-.14,.038,-.097)
    ctx.lineTo(.067,.126);ctx.closePath();ctx.clip()
    photo('leaf',0,-.153,.58,.58)
    ctx.restore()
  }
  const rocking=s.award ? clamp((t-s.since-s.show+.36)/.36) : 0
  const rock=Math.sin(rocking*2*pi)*Math.sin(rocking*pi)
  if(s.fault==='loose' || s.fault==='open') {
    const open=ease((t-(s.fault==='open' ? s.since : s.rolled))/.46)
    photo('leaf',x,cy+size*.11*open,width,width*(.33+.37*open),.08,4)
    photo('filling',x,cy+size*.18*open,width*.62,width*.17,.04,3)
  }
  photo('roll',x,cy+size*.045*rock,width,width*(s.fault==='pancake' ? .22 : .42),.045*rock,7)
  if(k===1 && age>=.1) {
    rollEnd(t,s,-1,x-width*.43,cy)
    rollEnd(t,s,1,x+width*.43,cy)
  }
  if(age<.24) {
    const cut=clamp(age/.24)
    ctx.save()
    ctx.globalAlpha=clamp((1-cut)*3)
    photo('knife',edge+size*(.032-.043*Math.sin(pi*cut)),cy+size*(.045+.22*cut+.022*bounce),size*.14,size*.74,-.16+cut*.26,7)
    ctx.restore()
  }
}

function sidePlate(cx,cy,r) {
  ctx.save()
  ctx.translate(cx,cy)
  const glaze=ctx.createRadialGradient(0,r*.12,0,0,0,r)
  for(const [pos,color] of [[0,'#fff9e3'],[.62,'#e5d4b6'],[.72,'#bda582'],[.84,'#fff8e6'],[.96,'#e9d5af'],[1,'#957458']]) glaze.addColorStop(pos,color)
  ctx.shadowColor='#3e1805aa';ctx.shadowOffsetY=5;ctx.shadowBlur=9
  ctx.fillStyle=glaze
  ctx.beginPath();ctx.arc(0,0,r,0,2*pi);ctx.fill()
  ctx.shadowBlur=ctx.shadowOffsetY=0
  ctx.strokeStyle='#32507a'
  for(const radius of [.74,.93]) {
    ctx.beginPath();ctx.arc(0,0,r*radius,0,2*pi);ctx.stroke()
  }
  ctx.fillStyle='#365888'
  for(let i=0;i<32;i++) {
    ctx.rotate(pi/16)
    ctx.beginPath();ctx.ellipse(0,r*.835,r*.024,r*.061,.55,0,2*pi);ctx.fill()
  }
  ctx.restore()
}

function result(t,s,land) {
  const dt=t-s.since
  const burst=s.kind==='burst'
  const thin=s.kind==='thin'
  if(s.award && land===0) {
    trim(t,s,0)
  } else {
    const destX=thin ? x+size*.36 : px
    const destY=thin ? y+size*.31 : py
    if(thin && land>0) sidePlate(destX,destY,size*.29*ease(land*2))
    const width=size*(burst ? .87 : thin ? .62 : .71*s.size)*(1-land)+(thin ? size*.43 : dish*.22)*land
    const height=width*(burst ? .63 : thin ? .235 : s.fault ? .26 : .42)
    const cx=x+(destX-x)*land
    const cy=y+(destY-y)*land-size*.26*Math.sin(pi*land)
    if((land<1 || thin) && (!burst || !land)) photo(burst?'burst':'roll',cx,cy,width,height,land*(thin ? -.35 : 2.1),9)
    if(burst && dt<.82) for(let i=0;i<16;i++) {
      const a=i*2.4,k=dt/.82
      photo('filling',x+Math.cos(a)*size*k*.74,y+size*(Math.sin(a)*k*.64+.34*k*k),size*.07*(1-k),size*.05*(1-k),a+k*7)
    }
  }
  if(s.award && !reduced.matches) {
    const p=clamp((dt-s.show+.25)/.6)
    if(p>0 && p<1) textBadge('+'+s.award,x+(s.counter.x-x)*p+size*.35*Math.sin(pi*p),y+(s.counter.y-y)*p)
  }
  textBadge(s.result,x,y-size*.39)
  if(s.matched) textBadge(s.matchLabel,x,y+size*.39,'#bdff98')
}
// The landing animation takes up to 1.73 s. Keep the whole finale under 7 s.
export function cookingStage(age,s) {
  if(!s.pot.length) return age<(s.quick ? .55 : 1.6) ? 'empty' : 'end'
  if(s.quick) return age<.65 ? 'taste' : 'end'
  if(age<1.3) return 'pack'
  if(age<2.7) return 'hearth'
  if(age<3.9) return 'smell'
  return age<5.15 ? 'taste' : 'end'
}

// Blend each still onto the table or dark hearth surround just once per shot.
let backdrop
function cookingBackground(key,d,cy,cx=x) {
  if(backdrop===key) return
  backdrop=key
  const g=background.getContext('2d')
  g.save()
  g.clearRect(0,0,w,h)
  if(key!=='table') {
    const img=art[key]
    const height=d*img.height/img.width
    g.drawImage(img,cx-d/2,cy-height/2,d,height)
    g.globalCompositeOperation='destination-in'
    for(const [dx,dy] of [[d/2,0],[0,height/2]]) {
      const fade=g.createLinearGradient(cx-dx,cy-dy,cx+dx,cy+dy)
      const edge=key==='hearth' ? .13 : .042
      fade.addColorStop(0,'transparent')
      fade.addColorStop(edge,'black')
      fade.addColorStop(1-edge,'black')
      fade.addColorStop(1,'transparent')
      g.fillStyle=fade
      g.fillRect(0,0,w,h)
    }
  }
  g.globalCompositeOperation='destination-over'
  if(key==='hearth') {
    g.fillStyle='#260d06'
    g.fillRect(0,0,w,h)
  } else {
    // Use only bare wood behind the serving shot, which has its own linen.
    const width=Math.max(key==='supper' ? w*1.55 : w,h*art.table.width/art.table.height)
    g.drawImage(art.table,x-width/2,0,width,h)
  }
  g.globalCompositeOperation='source-over'
  const shade=g.createLinearGradient(0,0,0,h)
  for(const [p,c] of [[0,'#180500eb'],[.23,'#18050000'],[.68,'#18050000'],[1,'#180500eb']]) shade.addColorStop(p,c)
  g.fillStyle=shade
  g.fillRect(0,0,w,h)
  g.restore()
}

function steam(t,cx,cy,d) {
  ctx.save()
  ctx.globalCompositeOperation='screen'
  for(let i=0;i<10;i++) {
    const k=(t*.72+i*.3)%1
    const r=d*(.024+.06*k)
    const u=cx+d*(Math.cos(i*4)*.125+.035*Math.sin(k*6+i))
    const v=cy-d*k*.28
    const mist=ctx.createRadialGradient(u,v,0,u,v,r)
    mist.addColorStop(0,'rgba(255,242,219,'+.24*Math.sin(pi*k)+')')
    mist.addColorStop(1,'#ffecd600')
    ctx.fillStyle=mist
    ctx.fillRect(u-r,v-r,2*r,2*r)
  }
  ctx.restore()
}

// Three rolls across the middle, then two rings. Rotate successive layers.
function packPot(items,cx,cy,d,age,cooked) {
  let lastX,lastY
  const n=items.length
  const scale=.81+.19*Math.min(1,n/27)
  for(let i=0;i<n;i++) {
    const slot=i%24
    const layer=Math.floor(i/24)
    const angle=layer*1.47-.31+(slot<3 ? 0 : slot<11 ? (slot-3)*pi/4 : (slot-11)*2*pi/13)
    const radius=d*scale*(slot<3 ? [0,-.062,.062][slot] : slot<11 ? .126 : .202)
    const settle=cooked ? 1 : ease((age-.38*i/n)/.21)
    if(!settle) break
    const u=cx-Math.sin(angle)*radius
    const v=cy+Math.cos(angle)*radius
    const length=d*scale*(slot<3 ? .145 : .115)*(.55+.45*items[i].size)
    const thickness=length*(items[i].fault ? .35 : slot<3 ? .49 : .61)
    const dx=!cooked && i===n-1 ? d*.22*(1-settle) : 0
    lastX=u+dx
    lastY=v-d*.055*(1-settle)
    ctx.globalAlpha=settle
    photo(cooked?'cooked':'roll',lastX,lastY,length,thickness,angle+.12*Math.sin(i*5),d*.009)
    ctx.globalAlpha=1
  }
  if(!cooked && lastX!==undefined && age<.88 && age>.38*(n-1)/n) {
    const leave=clamp((age-.55)/.33)
    const width=d*1.52
    ctx.globalAlpha=Math.min(1, (age-.38*(n-1)/n)*15, (1-leave)*3)
    photo('hand',lastX+width*.426+d*.47*leave,lastY-width*.043-d*.07*leave,width,width/3,0,8)
    ctx.globalAlpha=1
  }
}
function revealPot(t,s) {
  const age=t-s.revealAt
  const cy=h*.475
  if(s.stage==='hearth') {
    const d=Math.min(w*1.32,h*1.12)
    cookingBackground('hearth',d,h*.5)
    const fire=ctx.createRadialGradient(x,h*.5+d*.28,0,x,h*.5+d*.28,d*.48)
    fire.addColorStop(0,'#ff912a')
    fire.addColorStop(1,'#ff510000')
    ctx.save()
    ctx.globalCompositeOperation='screen'
    ctx.globalAlpha=.23+.07*Math.sin(age*19)+.04*Math.sin(age*33)
    ctx.fillStyle=fire
    ctx.fillRect(0,0,w,h)
    ctx.restore()
    steam(age,x,h*.5-d*.175,d)
    return
  }
  const serving=s.stage==='smell'||s.stage==='taste'
  const d=Math.min(w*.93,h*.76)
  const center=x+(wide ? 0 : .04*d)
  if(serving) {
    cookingBackground('supper',d*2,cy+.076*d,center)
    packPot(s.pot,center,cy,d,age,true)
  } else {
    cookingBackground('table',d,cy)
    photo('pot',center,cy,d*.81,d*.81,0,18)
    packPot(s.pot,center,cy,d,age,false)
  }
  if(s.quick || !s.pot.length) return
  const lift=serving ? ease((age-2.7)/.56) : 1-ease((age-.78)/.42)
  if(lift<1) {
    const width=d*(.63+.12*lift)
    ctx.globalAlpha=clamp((1-lift)*3)
    photo('lid',center+lift*d*.73,cy-lift*d*.41,width,width,lift*.62,10+lift*24)
    ctx.globalAlpha=1
  }
  if(serving) steam(age,center,cy,d)
}
export function draw(t,s) {
  ctx.clearRect(0,0,w,h)
  if(s.view==='reveal') return revealPot(t,s)
  outside(t,s)
  if(s.view!=='game') return
  const land=ingredients(t,s)
  const bounce=reduced.matches ? 0 : Math.sin(2*pi*t/beat)
  if(s.phase<3) {
    leaf(t,s,s.phase===2 ? Math.min(.92,s.amount*1.5) : 0)
    if(s.phase===1) {
      const dx=size*(.475-.025*bounce)
      if(s.left===null) arrow(x-dx,y,0,size/210)
      if(s.right===null) arrow(x+dx,y,pi,size/210)
    }
  } else if(s.phase<5) trim(t,s,bounce)
  else result(t,s,land)
  if(s.meter) meter(s)
  if(s.phase<5 && t-s.flash<.35) textBadge(s.grade===2 ? 'Perfect!' : s.beatLabel,x,y+size*.41)
  beatTrack(t)
}
