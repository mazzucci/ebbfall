import { beat, Music } from './music.js'
import { load, arrange, draw, endAt, cookingStage } from './scene.js'
import { batch, minimum, meatUsed, nextLeaf, leafSequence, roll, tuck, sizeOf, sizeMark, timing, zone, uniformity, rank } from './recipe.js'
import { lines, tips } from './lines.js'

// Set to null to omit the entire results link.
const ENDING_LINK = {
  href:'https://ebbfall.com/',
  ro:['Stelian a făcut și Ebbfall, un joc gratuit de strategie în care un regat medieval înfruntă călători în timp din 2047.', 'Joacă Ebbfall →'],
  en:['Stelian also made Ebbfall, a free strategy game where a medieval Kingdom fights time travelers from 2047.', 'Play Ebbfall →']
}

const $ = selector => document.querySelector(selector)
const music = new Music()
const fingers = new Map()
const state = { view:'home', paused:false, line:lines.hello[0] }
let english = false
let ready = false
const phraseIndex = {}
const tr = (ro,en) => english ? en : ro
const text = (selector,value) => { $(selector).textContent=value }
const label = (selector,value) => $(selector).setAttribute('aria-label',value)
const sarmale = n => n===1 ? tr('o sarma','1 sarma') : n+tr(n%100>=20 || n%100===0 && n ? ' de sarmale':' sarmale',' sarmale')

const ending=$('#ending-link')
if(ENDING_LINK) {
  ending.href=ENDING_LINK.href
  for(const lang of ['ro','en']) {
    ending.querySelector('span').dataset[lang]=ENDING_LINK[lang][0]
    ending.querySelector('b').dataset[lang]=ENDING_LINK[lang][1]
  }
} else ending.remove()

// Show these three cooking tips in the manual.
for(const i of [1,0,2]) {
  const li=document.createElement('li')
  li.dataset.ro=tips[i][0]
  li.dataset.en=tips[i][1]
  $('#tips').append(li)
}
let tipIndex=0
try {
  const saved=Number(localStorage.getItem('sarmale.tip'))
  if(Number.isInteger(saved) && tips[saved]) tipIndex=saved
} catch { /* Cycle in memory when storage is unavailable. */ }

function translate() {
  document.documentElement.lang = tr('ro','en')
  document.title = tr('Sarmale pentru Bunica','Sarmale for Bunica')
  $('h1 img').alt = document.title
  document.querySelectorAll('[data-ro]').forEach(el=>el.textContent=english ? el.dataset.en : el.dataset.ro)
  label('#language',tr('Switch to English','Schimbă în română'))
  label('#stop',tr('Pauză','Pause'))
  label('#audio',music.muted ? tr('Pornește sunetul','Unmute') : tr('Oprește sunetul','Mute'))
  text('#close span',state.paused ? tr('Continuă','Resume') : tr('Am înțeles','Got it'))
  subtitle()
  if(state.view==='game') guide()
  text('#challenge',challenge
    ? tr('Poți face peste ','Can you make more than ')+sarmale(challenge)+tr(' din ½ kg de carne?', ' from ½ kg of meat?')
    : tr('Câte sarmale faci din ½ kg de carne?', 'How many sarmale can you make from ½ kg of meat?'))
  if(state.view==='reveal') {
    text('#pot-count',sarmale(state.pot.length)+tr(' în oală',' in the pot'))
    cookingCaption()
  }
  if(state.view==='end') {
    text('#end h2',title())
    text('#total',tr('Din jumătate de kil ai făcut ','From half a kilo you made ')+sarmale(state.count)+'!')
    text('#kilo',tr('Dintr-un kil ți-ar fi ieșit ~','A whole kilo would make ~')+2*state.count+'!')
    text('#score',state.score+tr(' puncte',' points'))
    text('time',Math.floor(state.elapsed/60)+':'+String(state.elapsed%60).padStart(2,'0'))
    label('time',tr('Timp de joc','Time played'))
    text('#quality',matchText()+' · '+state.perfect+tr(state.perfect===1?' perfectă':' perfecte',' perfect'))
    text('#best',(state.score>state.best ? tr('Record nou! ','New best! ') : tr('Record personal: ','Personal best: '))+Math.max(state.best,state.score))
    text('#versus',!challenge ? '' : state.count>challenge ? tr('Ai câștigat provocarea!','You won the challenge!') :
      (state.count===challenge ? tr('Încă una și câștigai!','One more and you’d have won!') :
        tr('Mai trebuiau ','Still needed ')+sarmale(challenge+1-state.count)+'!'))
    label('textarea',tr('Copiază rezultatul','Copy your result'))
    if(!$('textarea').hidden) $('textarea').value=shareText()+'\n'+shareURL()
  }
}
function subtitle() {
  const root=state.view==='end' ? 'blockquote' : '.bubble'
  text(root+' strong',state.line[+english])
  text(root+' em',state.line[+!english])
  $(root+' em').lang = tr('en','ro')
}
function speak(group,face) {
  const i = phraseIndex[group] ?? 0
  state.line=lines[group][i%lines[group].length]
  phraseIndex[group]=i+1
  $('#face').src='art/'+face+'.webp'
  subtitle()
}
function teach(group,face='happy') {
  if(state.taught.has(group)) return
  state.taught.add(group)
  speak(group,face)
}
function status() {
  text('#serie',state.streak>1 ? tr('Serie ','Streak ')+state.streak+' · ×'+(state.multiplier/100).toFixed(2) : '')
  const double=state.rush ? ' ×2' : ''
  text('#event',state.carolBonus ? tr('♪ Colindă +','♪ Carol +')+state.carolBonus :
    state.seconds ? tr('♪ Rulează pe colindă! ','♪ Roll to the carol! ')+state.seconds+' s'+double :
    state.rush ? tr('Ultimele sarmale! Puncte duble!', 'Last rolls! Double points!') : '')
  state.meatLabel=tr('Mai ai '+state.remaining+' g de carne',state.remaining+' g of meat left')
  text('#meat',state.remaining+' g')
  label('#meat',state.meatLabel)
  $('#meat').classList.toggle('rush',state.rush)
}
// Visits start on a fresh leaf and use the same pausable clock as the beat.
const carolDuration=15
function updateCarol(t) {
  const seconds=Math.min(carolDuration,Math.max(0,Math.ceil(state.singUntil-t)))
  if(seconds===state.seconds) return
  state.seconds=seconds
  if(!seconds && state.phase!==5) speak('thanks','happy')
  status()
}
function moments(t) {
  const arrival=state.visit<3 && batch-state.remaining>=(state.visit+1)*125
  if(!state.rush && state.remaining<=100) {
    state.rush=true
    speak('rush','proud')
  }
  if(arrival) {
    state.visit++
    state.arrival=t
    state.singUntil=t+carolDuration
    state.seconds=carolDuration
    speak('carolers','happy')
  }
}
const reduced=matchMedia('(prefers-reduced-motion: reduce)')
function vibrate(ms) {
  if(!reduced.matches && navigator.vibrate) {
    try { navigator.vibrate(ms) } catch { /* Optional on touch devices. */ }
  }
}
function land() {
  state.landed=true
  music.effect(state.carolBonus ? 'perfect' : 'land')
  vibrate(14)
  if(!reduced.matches) $('#points').animate([{scale:'1.35',color:'#ffe078'},{scale:'1'}],{duration:240})
}
function guide() {
  status()
  state.matchLabel=state.matched ? tr('La fel ca celelalte!','Same size!')+' +'+state.matchBonus : ''
  state.beatLabel=tr('Pe ritm!','On beat!')
  state.sizeLabel=tr('Măsura','Size')
  const step=state.phase
  const results={
    burst:tr('Poc!','Pop!'), thin:tr('Numai varză!', 'Just cabbage!'),
    good:tr('Bună!','Nice!'), perfect:'Perfect!', flat:tr('Sarma turtită','Squashed sarma')
  }
  state.result=results[state.kind]
  const feedback={
    burst:tr('Mai puțină umplutură!', 'A little less filling!'),
    thin:tr('Ține apăsat mai mult!', 'Hold a little longer!'),
    loose:tr('Prea lejeră','Too loose'), pancake:tr('Prea strânsă','Too tight'),
    open:tr('S-a desfăcut','It opened up'), squeeze:tr('A ieșit orezul','Rice squeezed out')
  }
  const hold=tr('Ține apăsat și dă drumul pe verde','Hold and release in the green')
  const aim=state.target ? tr('Ține apăsat până la semnul auriu','Hold to the gold mark in the green') : hold
  const folding=state.left!==null ? tr('Acum dreapta!','Now the right!') :
    state.right!==null ? tr('Acum stânga!','Now the left!') :
    tr('Atinge marginile sau glisează spre centru','Tap the sides or swipe inward')
  const tuckHint=state.hold===null && state.touch ? tr('Ține ambele capete. Dă drumul pe verde!','Hold both ends. Release in the green!') :
    state.hold!==null && !state.both ? tr('Un deget · Dă drumul pe verde!','One finger · Release in the green!') : hold
  const points='+'+state.award+tr(' puncte',' points')
  const half=tr('Jumătate de punctaj','Half points')
  const instructions=[
    [tr('Pune umplutura','Add filling'),aim],
    [tr('Îndoaie marginile','Fold the sides'),folding],
    [tr('Rulează sarmaua','Roll it up'),aim],
    [tr('Taie cotorul','Trim the rib'),tr('Atinge o dată ca să tai cu cuțitul', 'Tap once to cut with the knife')],
    [tr('Îndeasă capetele','Tuck both ends'),tuckHint],
    [state.result,feedback[state.kind] ?? (state.fault ? feedback[state.fault]+' · '+half+' · ' : '')+points]
  ]
  text('#instruction',instructions[step][0])
  text('#hint',instructions[step][1])
  const completed=state.kind==='burst' || state.kind==='thin' ? 1 : step
  document.querySelectorAll('.steps i').forEach((el,i)=>el.className=i===step ? 'current' : i<completed ? 'done':'')
}
function screen(view) {
  state.view=document.body.dataset.view=view
  arrange(view==='game')
  translate()
}
function setMeter(meter) {
  state.meter=meter
  state.mark=meter && sizeMark(meter,state.leaf,state.fill,state.target)
  cancelHold()
}
function cancelHold() {
  fingers.clear()
  state.hold=null
  state.amount=0
  state.both=false
  state.side=null
}
function resetLeaf(now) {
  const leaf=nextLeaf(state.leaves,state.remaining)
  Object.assign(state,{leaf,phase:0,carolBonus:0,matched:false,fill:0,tension:roll.center,left:null,right:null,
    since:now,hits:0,precise:0,flash:-10,kind:null,award:0,fault:null,cutAt:null})
  setMeter(leaf)
  if(leaf.name!=='normal') speak(leaf.name,'happy')
  else if(!now) teach('fill')
  else if(state.target && !state.taught.has('match')) teach('match')
  else if(state.target && state.streak>1) teach('rhythm')
  else speak('hello','happy')
  moments(now)
  guide()
}
function start() {
  if(!ready) return
  music.start()
  Object.assign(state,{paused:false,remaining:batch,count:0,score:0,perfect:0,pot:[],history:[],target:null,
    streak:0,multiplier:100,visit:0,seconds:0,singUntil:0,rush:false,leaves:leafSequence(),offsets:[],taught:new Set(),touch:matchMedia('(pointer: coarse)').matches})
  resetLeaf(0)
  screen('game')
  $('textarea').hidden=true
  text('#points',0)
  text('#count',0)
  document.activeElement.blur()
}
const symbols={perfect:'🟩',good:'🟨',flat:'🟫',burst:'💥',thin:'🥬'}
const clampCount=n=>Math.max(1,Math.min(99,n))
const query=new URLSearchParams(location.search).get('r')
const challenge=query!==null && /^-?\d+$/.test(query) ? clampCount(Number(query)) : null
function title() { return lines.titles[state.rank][+english] }
function matchText() { return tr('Toate la fel: ','Same size: ')+state.uniformity+'%' }
function shareText() {
  const icons=state.history.map(item=>symbols[item.kind])
  const rows=[]
  for(let i=0;i<icons.length;i+=10) rows.push(icons.slice(i,i+10).join(''))
  const summary=tr('Din ½ kg de carne am făcut ', 'From ½ kg of meat I made ')+sarmale(state.count)+
    tr(', toate la fel (', ', all the same size (')+state.uniformity+'%)!'
  return [summary,...rows,tr('Tu câte faci?','How many can you make?')].join('\n')
}
function reveal(t) {
  cancelHold()
  state.revealAt=t
  state.uniformity=uniformity(state.history,state.target)
  state.rank=rank(state.history,state.uniformity)
  state.elapsed=Math.floor(state.since)
  state.quick=reduced.matches
  state.stage=cookingStage(0,state)
  state.best=0
  try {
    const best=Number(localStorage.getItem('sarmale.best'))
    if(Number.isSafeInteger(best) && best>0) state.best=best
    if(state.score>state.best) localStorage.setItem('sarmale.best',String(state.score))
  } catch { /* Private browsing may disable storage. */ }
  music.stop()
  music.effect('end')
  screen('reveal')
}
function cookingCaption() {
  const stage=state.stage
  $('#reveal').dataset.stage=stage
  const serving=stage==='smell' || stage==='taste'
  text('#reveal h2',stage==='hearth' || (serving && state.quick) ?
    tr('3 ore mai târziu…','3 hours later…') : serving ? tr('Poftă bună!', 'Enjoy!') : tr('S-a terminat carnea!', 'That’s all the meat!'))
  const line=serving ? lines[stage][0] : lines.end[state.rank]
  text('#verdict',stage==='hearth' ? '' : line[+english])
  $('#cook').src='art/'+(stage==='taste' ? 'taste' : state.rank>=4 ? 'proud' : 'happy')+'.webp'
}
function finish() {
  if(state.view!=='reveal') return
  state.line=tips[tipIndex]
  tipIndex=(tipIndex+1)%tips.length
  try { localStorage.setItem('sarmale.tip',String(tipIndex)) } catch { /* In memory only. */ }
  $('#end img').src='art/'+(state.rank>=4 ? 'proud' : state.rank ? 'happy' : 'laughing')+'.webp'
  screen('end')
  $('.result').scrollTop=0
}
function pause() {
  if(!active()) return
  state.paused=true
  music.pause()
  cancelHold()
  translate()
  showHelp()
}
function active() { return state.view==='game' && !state.paused }
function grade(t) {
  state.grade=timing(state.offsets,t,beat)
  if(state.grade) {
    state.hits++
    state.flash=t
    if(state.grade===2) state.precise++
  }
}
function advance(t) {
  state.phase++
  state.since=t
  setMeter([null,null,roll,null,tuck][state.phase])
  if(state.phase===1) { vibrate(10); teach('fold') }
  if(state.phase===2) teach('roll')
  if(state.phase===3) {
    state.rolled=t
    teach('trim')
  }
  if(state.phase===4) {
    vibrate(9)
    state.cutAt=t
    teach(state.touch ? 'tuck' : 'mouse')
  }
  music.effect(state.phase===1 ? 'plop' : state.phase===4 ? 'snip' : state.grade===2 ? 'perfect' : 'fold')
  guide()
}
function resolveRoll(t,kind) {
  setMeter(null)
  state.phase=5
  state.since=t
  state.kind=kind
  const good=kind==='perfect' || kind==='good'
  const size=sizeOf(state.leaf,state.fill,state.tension)
  state.size=size
  state.matched=good && state.target!==null && Math.abs(size-state.target)<=.085
  const first=good && state.target===null
  if(first) state.target=size
  state.streak=good ? state.streak+1 : 0
  state.multiplier=100+Math.min(5,Math.max(0,state.streak-1))*5
  const base=100+state.hits*6+(kind==='perfect' ? 20 : 0)
  const rate=state.rush ? 2 : 1
  state.matchBonus=state.matched ? 25*rate : 0
  state.carolBonus=good && t<state.singUntil ? 50*rate : 0
  const earned=good ? Math.round(base*state.multiplier/100) :
    kind==='flat' ? base/2 : 0
  state.award=earned*rate+state.matchBonus+state.carolBonus
  state.show=good ? 1.05 : 1.36
  const item={kind,size,fault:state.fault}
  state.history.push(item)
  if(state.award) {
    state.count++
    state.score+=state.award
    if(kind==='perfect') state.perfect++
    state.pot.push(item)
    state.landed=false
    const box=$('#points').getBoundingClientRect()
    state.counter={x:box.x+box.width/2,y:box.y+box.height/2}
  }
  text('#count',state.count)
  text('#points',state.score)
  let reaction=kind
  if(state.fault) reaction=state.fault
  else if(first) reaction='first'
  else if(good && !state.matched) reaction=size>state.target ? 'big' : 'tiny'
  else if([3,5,10].includes(state.streak)) reaction='streak'+state.streak
  else if(state.streak===2 && !state.taught.has('serie')) {
    reaction='serie'
    state.taught.add('serie')
  }
  speak(reaction,kind==='burst' ? 'shocked' : !good ? 'laughing' : kind==='perfect' ? 'proud' : 'happy')
  if((reaction==='big' || reaction==='tiny') && [3,5,10].includes(state.streak)) {
    state.line=state.line.map((line,i)=>lines['streak'+state.streak][0][i].split('!')[0]+'! '+line)
    subtitle()
  }
  if(kind==='burst') {
    vibrate(40)
    if(!reduced.matches) board.animate([0,-5,4,-3,2,0].map(dx=>({transform:'translateX('+dx+'px)'})),{duration:190})
  }
  music.effect(kind)
  guide()
}
function amountAt(t) {
  const speed=state.meter.center/(state.meter.beats*beat)
  return Math.min(1,(t-state.hold)*speed*(state.phase===4 && !state.both ? .5 : 1))
}
function begin(id,x,y,touch=false) {
  if(!active() || state.phase===5) return
  const t=music.time()
  if(state.phase===3) {
    grade(t)
    return advance(t)
  }
  const side=touch && state.phase===4 ? endAt(x,y) : null
  if(state.phase===4 && touch && !side) return
  if(state.hold!==null) {
    if(!side || state.both || side==='middle' || state.side==='middle' || side===state.side) return
    // Preserve the pressure already applied before the second thumb joined.
    state.hold=t-(t-state.hold)/2
    state.both=true
  } else if(state.meter) {
    state.hold=t
    state.side=side
    state.both=!touch
  }
  fingers.set(id,{x,y,phase:state.phase})
  if(state.phase===4) guide()
}
function fold(side,t) {
  if(state.phase!==1 || state[side]!==null) return
  grade(t)
  state[side]=t
  if(state.left!==null && state.right!==null) advance(t)
  else { music.effect('fold'); guide() }
}
function release(id,x,y) {
  const start=fingers.get(id)
  fingers.delete(id)
  if(!start || !active() || start.phase!==state.phase) return
  const t=music.time(), dx=x-start.x, dy=y-start.y
  const min=Math.min(innerWidth*.075,36)
  if(state.phase===1) {
    if(Math.hypot(dx,dy)<=min) fold(start.x<innerWidth/2 ? 'left' : 'right',t)
    else if(Math.abs(dx)>Math.abs(dy)*.7) {
      if(dx>0 && start.x<=innerWidth*.56) fold('left',t)
      if(dx<0 && start.x>=innerWidth*.44) fold('right',t)
    }
    return
  }
  if(state.hold===null) return
  const value=amountAt(t), miss=zone(state.meter,value)
  grade(t)
  if(state.phase===0) {
    state.fill=value
    state.remaining=Math.max(0,state.remaining-meatUsed(state.leaf,value))
    if(miss) return resolveRoll(t,miss<0 ? 'thin' : 'burst')
  } else if(state.phase===2) {
    state.tension=value
    state.size=sizeOf(state.leaf,state.fill,value)
    if(miss) state.fault=miss<0 ? 'loose' : 'pancake'
  } else if(state.phase===4) {
    if(miss) state.fault=miss<0 ? 'open' : 'squeeze'
    return resolveRoll(t,state.fault ? 'flat' : state.precise>=4 ? 'perfect' : 'good')
  }
  advance(t)
}
const board=$('#scene')
board.addEventListener('pointerdown',event=>{
  if(event.button!==0 || !active()) return
  board.setPointerCapture(event.pointerId)
  begin(event.pointerId,event.clientX,event.clientY,event.pointerType==='touch')
})
board.addEventListener('pointerup',e=>release(e.pointerId,e.clientX,e.clientY))
board.addEventListener('pointercancel',e=>{
  if(fingers.has(e.pointerId)) {
    cancelHold()
    guide()
  }
})
board.addEventListener('contextmenu',event=>event.preventDefault())
document.addEventListener('keydown',event=>{
  if(!event.repeat && state.view==='reveal' && ['Space','Enter','Escape'].includes(event.code)) {
    event.preventDefault()
    return finish()
  }
  if(event.repeat || !active() || event.target.closest('button')) return
  const t=music.time()
  if(event.code==='Escape') pause()
  if(event.code==='Space') { event.preventDefault(); begin('key',0,0) }
  if(event.code==='ArrowRight') fold('left',t)
  if(event.code==='ArrowLeft') fold('right',t)
})
document.addEventListener('keyup',e=>{if(e.code==='Space')release('key',0,0)})
document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()})
window.addEventListener('resize',()=>{if(ready)arrange(state.view==='game')})
$('#start').onclick=$('#again').onclick=start
$('#language').onclick=()=>{english=!english; $('#language').blur(); translate()}
$('#audio').onclick=()=>{
  music.setMuted(!music.muted)
  $('#audio use').setAttribute('href',music.muted?'#silent':'#sound')
  $('#audio').blur()
  translate()
}
$('#stop').onclick=pause
$('#skip').onclick=finish
function showHelp() {
  $('#manual').showModal()
  $('.instructions').scrollTop=0
}
$('#help').onclick=showHelp
$('#close').onclick=()=>$('#manual').close()
$('#manual').onclose=()=>{
  if(state.paused) {
    music.resume()
    state.paused=false
    document.activeElement.blur()
  }
}
function shareURL() { return 'https://sarmalerulez.ro/?r='+clampCount(state.count) }
$('#share').onclick=async()=>{
  const url=shareURL(), message=shareText()
  if(navigator.share) {
    try { await navigator.share({text:message,url}); return }
    catch(error) { if(error.name==='AbortError') return }
  }
  try {
    await navigator.clipboard.writeText(message+'\n'+url)
    text('#share span',tr('Copiat!','Copied!'))
  } catch {
    const area=$('textarea')
    area.hidden=false
    area.focus()
    area.value=message+'\n'+url
    area.select()
  }
}
function frame() {
  if(!state.paused) {
    let t=performance.now()/1000
    if(state.view==='game') {
      t=music.time()
      updateCarol(t)
      music.schedule(state.singUntil)
      if(state.hold!==null) {
        state.amount=amountAt(t)
        if(state.phase===4 && !state.both && t-state.hold>.24) teach('fallback')
      }
      if(state.phase===5) {
        if(state.award && !state.landed && t-state.since>=state.show+.34) land()
        if(t-state.since>state.show+.37) {
          if(state.remaining<minimum) reveal(t)
          else resetLeaf(t)
        }
      }
    } else if(state.view==='reveal') {
      t=music.time()
      const stage=cookingStage(t-state.revealAt,state)
      if(stage==='end') finish()
      else if(stage!==state.stage) {
        state.stage=stage
        cookingCaption()
      }
    }
    draw(t,state)
  }
  requestAnimationFrame(frame)
}
translate()
await Promise.all([load(), music.prepare()])
ready=true
screen('home')
$('#start').disabled=false
frame()
