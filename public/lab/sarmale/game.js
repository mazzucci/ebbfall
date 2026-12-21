import { beat, duration, Music } from './music.js'
import { load, arrange, draw } from './scene.js'
import { lines } from './lines.js'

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
  if(state.view==='end') {
    text('#end h2',tr('Ai rulat ','You rolled ')+sarmale(state.count)+'!')
    text('#total',state.score+tr(' puncte',' points')+'  ·  '+state.perfect+tr(state.perfect===1?' perfectă':' perfecte',' perfect'))
    label('textarea',tr('Copiază rezultatul','Copy your result'))
  }
}
function subtitle() {
  const root=state.view==='end' ? 'blockquote' : '.bubble'
  text(root+' strong',state.line[+english])
  text(root+' em',state.line[+!english])
  $(root+' em').lang = tr('en','ro')
}
function speak(group,face) {
  if(state.drone && group!=='drone') {
    state.afterDrone={group,face}
    return
  }
  const i = phraseIndex[group] ?? 0
  state.line=lines[group][i%lines[group].length]
  phraseIndex[group]=i+1
  $('#face').src='art/'+face+'.webp'
  subtitle()
}
function guide() {
  const step=state.phase
  const folding = state.left===null ? tr('Din stânga spre centru','From the left toward the middle') : tr('Din dreapta spre centru','From the right toward the middle')
  const results={
    burst:tr('Poc!','Pop!'), thin:tr('Cam subțire!','A bit thin!'),
    good:tr('Bună!','Tasty!'), perfect:'Perfect!', undone:tr('S-a desfăcut!','It unraveled!')
  }
  state.result=results[state.kind]
  const instructions=[
    [tr('Pune umplutura','Add filling'),tr('Atinge foaia sau ține apăsat până la verde','Tap the leaf or hold until green')],
    [tr('Îndoaie marginile','Fold the sides'),state.left===null && state.right===null ? tr('Glisează din ambele părți spre centru','Swipe both sides toward the middle') : folding],
    [tr('Rulează sarmaua','Roll it up'),tr('Glisează în sus pe ritm','Swipe up on the beat')],
    [tr('Taie cotorul','Trim the rib'),tr('Atinge ca să tai, apoi îndeasă pe ritm','Tap to cut, then tuck on the beat')],
    [tr('Îndeasă capătul','Tuck the end'),tr('Atinge ca să îndeși. Pe verde primești bonus!','Tap to tuck. On green for a bonus!')],
    [state.result,state.award ? '+'+state.award+tr(' puncte',' points') : state.kind==='burst' ? tr('Mai puțină umplutură!','A little less filling!') : tr('Nu uita să îndeși!','Don\'t forget to tuck!')]
  ]
  text('#instruction',instructions[step][0])
  text('#hint',instructions[step][1])
  $('.steps i:last-child use').setAttribute('href',step===4?'#poke':'#knife')
  document.querySelectorAll('.steps i').forEach((el,i)=>el.className=i===(step===4?3:step) ? 'current' : i<step ? 'done':'')
}
function screen(view) {
  state.view=document.body.dataset.view=view
  arrange(view==='game')
  translate()
}
function resetLeaf(now) {
  Object.assign(state,{phase:0,amount:0,left:null,right:null,hold:null,since:now,hits:0,flash:-10,kind:null,trimHint:false,reacted:false})
  fingers.clear()
  guide()
}
function start() {
  if(!ready) return
  music.start()
  Object.assign(state,{paused:false,count:0,score:0,perfect:0,pot:[],drone:false,afterDrone:null})
  resetLeaf(0)
  screen('game')
  speak('hello','happy')
  $('textarea').hidden=true
  $('time').textContent='2:20'
  text('#points',0)
  text('#count',0)
  document.activeElement.blur()
}
function finish() {
  state.drone=false
  fingers.clear()
  music.effect('end')
  state.line=lines.end[state.count===0 ? 0 : state.score<1200 ? 1 : state.score<2700 ? 2 : 3]
  screen('end')
}
function pause() {
  if(state.view!=='game' || state.paused) return
  state.paused=true
  music.pause()
  fingers.clear()
  if(state.hold!==null) { state.hold=null; state.amount=0 }
  translate()
  $('#manual').showModal()
}
function active() { return state.view==='game' && !state.paused && music.time()<duration }
// Taps are heard late on phones (audio and touch latency), so the timing window is generous.
function timing(t) {
  return Math.abs(t/beat-Math.round(t/beat))*beat <= .17
}
// Four prompts. The last one has two beats, knife then fingertip.
function advance(t,hit) {
  if(hit) {
    state.hits++
    state.flash=t
  }
  state.phase++
  state.since=t
  if(state.phase===3) {
    state.rolled=t
    if(state.amount>.68) return resolveRoll(t,'burst')
  }
  if(state.phase===4) {
    state.tuckAt=Math.ceil(t/beat+.61)*beat
    state.window=beat*.35
  }
  music.effect(state.phase===1 ? 'plop' : state.phase===4 ? 'snip' : hit ? 'perfect' : 'fold')
  guide()
}
// Any tuck after the cut seals the sarma; tucking on the green ring earns the bonus.
// Only forgetting to tuck (no tap until well after the ring) lets it unroll.
function tuck(t) {
  if(t<state.since+.12) return
  if(Math.abs(t-state.tuckAt)<=state.window) state.hits++
  resolveRoll(t,state.amount<.4 ? 'thin' : state.hits>=4 ? 'perfect' : 'good')
}
function resolveRoll(t,kind) {
  state.phase=5
  state.since=t
  state.kind=kind
  state.show=kind==='burst' ? 1.44 : kind==='undone' ? .32 : .57
  const base={thin:25,good:60,perfect:85}[kind]
  state.award=base ? base+state.hits*10 : 0
  state.pot.push(kind)
  if(state.award) state.count++
  state.score+=state.award
  if(kind==='perfect') state.perfect++
  text('#count',state.count)
  text('#points',state.score)
  if(kind!=='undone') react(kind)
  guide()
}
function react(kind) {
  speak(kind,kind==='burst' || kind==='undone' ? 'shocked' : kind==='thin' ? 'laughing' : kind==='perfect' ? 'proud' : 'happy')
  music.effect(kind)
}
function scoop(t) {
  return Math.min(1,.1+(t-state.hold)*.72)
}
function begin(id,x,y) {
  if(!active()) return
  const t=music.time()
  if(state.phase===5 || state.hold!==null) return
  fingers.set(id,{x,y,phase:state.phase})
  if(state.phase===0) state.hold=t
  else if(state.phase===3) advance(Math.max(t,state.rolled+.25),timing(t))
  else if(state.phase===4) tuck(t)
}
function fold(side,t) {
  if(state.phase!==1 || state[side]!==null) return
  state[side]=t
  if(state.left!==null && state.right!==null) advance(t,timing(t))
  else { music.effect('fold'); guide() }
}
function release(id,x,y) {
  const start=fingers.get(id)
  fingers.delete(id)
  if(!start || !active() || start.phase!==state.phase) return
  const t=music.time(), dx=x-start.x, dy=y-start.y
  const min=Math.min(innerWidth*.075,36)
  if(state.phase===0 && state.hold!==null) {
    state.metered=t-state.hold>=.19
    state.amount=state.metered ? scoop(t) : .54
    state.hold=null
    advance(t,timing(t))
  } else if(state.phase===1 && Math.abs(dx)>min && Math.abs(dx)>Math.abs(dy)*.7) {
    if(dx>0 && start.x<=innerWidth*.56) fold('left',t)
    if(dx<0 && start.x>=innerWidth*.44) fold('right',t)
  } else if(state.phase===2 && dy < -min && -dy>Math.abs(dx)*.75) advance(t,timing(t))
}
const board=$('#scene')
board.addEventListener('pointerdown',event=>{
  if(event.button!==0 || !active()) return
  board.setPointerCapture(event.pointerId)
  begin(event.pointerId,event.clientX,event.clientY)
})
board.addEventListener('pointerup',e=>release(e.pointerId,e.clientX,e.clientY))
board.addEventListener('pointercancel',e=>{
  if(fingers.get(e.pointerId)?.phase===0) {state.hold=null;state.amount=0}
  fingers.delete(e.pointerId)
})
board.addEventListener('contextmenu',event=>event.preventDefault())
document.addEventListener('keydown',event=>{
  if(event.repeat || !active() || event.target.closest('button')) return
  const t=music.time()
  if (event.code==='Escape') pause()
  if (event.code==='Space') { event.preventDefault(); begin('key',0,0) }
  if (event.code==='ArrowRight') fold('left',t)
  if (event.code==='ArrowLeft') fold('right',t)
  if (event.code==='ArrowUp' && state.phase===2) advance(t,timing(t))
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
$('#help').onclick=()=>$('#manual').showModal()
$('#close').onclick=()=>$('#manual').close()
$('#manual').onclose=()=>{
  if(state.paused) {
    music.resume()
    state.paused=false
    document.activeElement.blur()
  }
}
$('#share').onclick=async()=>{
  const url=location.origin+location.pathname.replace(/index\.html$/, '')
  const message=tr('Am rulat ','I rolled ')+sarmale(state.count)+tr(' pentru Bunica. Mă întreci? 🎄',' for Bunica. Can you beat me? 🎄')
  if(navigator.share) {
    try { await navigator.share({text:message,url}); return }
    catch(error) { if(error.name==='AbortError') return }
  }
  try {
    await navigator.clipboard.writeText(message+' '+url)
    text('#share span',tr('Copiat!','Copied!'))
  } catch {
    const area=$('textarea')
    area.hidden=false
    area.focus()
    area.value=message+' '+url
    area.select()
  }
}
function frame() {
  if(!state.paused) {
    let t=performance.now()/1000
    if(state.view==='game') {
      t=music.time()
      music.schedule()
      if(state.hold!==null) state.amount=scoop(t)
      const drone=t>=60 && t<65
      if(drone!==state.drone) {
        state.drone=drone
        if(drone) speak('drone','shocked')
        else speak(state.afterDrone?.group ?? 'hello',state.afterDrone?.face ?? 'laughing')
      }
      if(state.phase===3 && !state.trimHint && t-state.rolled>(state.pot.length%4===0 ? .45 : 1.5)) {
        state.trimHint=true
        speak('trim','happy')
      }
      if(state.phase===4 && t>state.tuckAt+beat*2.5) resolveRoll(t,'undone')
      if(state.phase===5) {
        const landed=t-state.since-state.show-.37
        if(state.kind==='undone' && landed>=0 && !state.reacted) {
          react('undone')
          state.reacted=true
        }
        if(landed>(state.kind==='undone' ? .8 : 0)) {
          resetLeaf(t)
        }
      }
      const remaining=Math.max(0,Math.ceil(duration-t))
      const clock=Math.floor(remaining/60)+':'+String(remaining%60).padStart(2,'0')
      if($('time').textContent!==clock) text('time',clock)
      if(t>=duration) finish()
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
