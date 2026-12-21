// Original winter tune in D minor. Each row is one bar, each slot an eighth note.
// A dash ties the previous pitch. The pulse and the input windows use this clock.
// Optional music.mp3 must loop over whole bars starting on the downbeat. Set its tempo here.
export const MUSIC_BPM = 96
const synthBPM = 96
export let beat = 60 / synthBPM
const verse = [
  'D - F G A - G F', 'E - D E F - - -', 'G - A B A G F E', 'F - E - D - - -',
  'A - A G F - G A', 'B - A G F - E D', 'E F G F E - C -', 'D - - - - - A, C'
]
const refrain = [
  'A - d - c B A G', 'A - G F E - - -', 'F - G A B - A G', 'A - - - F G A -',
  'd - c B A - F -', 'G - F E D - E F', 'E - G F E D C -', 'D - - - - - - -'
]
const notes = { 'A,':57, C:61, D:62, E:64, F:65, G:67, A:69, B:70, c:72, d:74 }
const chords = {
  d:[50,53,57], g:[43,50,58], a:[45,52,61], f:[41,48,57], b:[46,53,62]
}
const verses = ['ddgd bgad','fagd bgad'].map(s => s.replace(' ',''))

export class Music {
  muted = false
  async prepare() {
    if (!window.AudioContext || !window.OfflineAudioContext) return
    try {
      const file = await fetch(new URL('music.mp3', import.meta.url), {mode:'same-origin'})
      if (!file.ok || file.headers.get('content-type')?.includes('text/html')) return
      const decoder = new OfflineAudioContext(2, 1, 44100)
      this.track = await decoder.decodeAudioData(await file.arrayBuffer())
      beat = 60 / MUSIC_BPM
    } catch {
      // Missing, inaccessible or undecodable local audio leaves the synth active.
    }
  }
  start() {
    if (!this.ctx && window.AudioContext) {
      this.ctx = new AudioContext()
      this.out = this.ctx.createGain()
      this.out.connect(this.ctx.destination)
      this.out.gain.value = this.muted ? 0 : .62
      this.reed = this.ctx.createPeriodicWave(new Float32Array(7),
        new Float32Array([0,1,.14,.29,.06,.08,.02]))
      this.noise = this.ctx.createBuffer(1, this.ctx.sampleRate * .09, this.ctx.sampleRate)
      const samples = this.noise.getChannelData(0)
      for (let i=0; i<samples.length; i++) samples[i] = Math.random()*2-1
    }
    this.ctx?.resume()
    this.origin = this.now()
    if (this.track) {
      const player = this.player = this.ctx.createBufferSource()
      player.buffer = this.track
      player.loop = true
      const gain = this.trackGain = this.ctx.createGain()
      gain.gain.setValueAtTime(.75,this.origin)
      player.connect(gain).connect(this.out)
      player.start(this.origin)
      return
    }
    this.next = 0
    this.schedule()
  }
  stop() {
    // Synth voices decay on their own once the game stops scheduling notes.
    if (!this.player) return
    const end=this.now()+.35
    this.trackGain.gain.linearRampToValueAtTime(0,end)
    this.player.stop(end)
    this.player=null
  }
  now() { return this.ctx?.currentTime ?? performance.now()/1000 }
  time() { return this.now() - this.origin }
  pause() {
    this.stopped = this.now()
    this.ctx?.suspend()
  }
  resume() {
    this.origin += this.now() - this.stopped
    this.ctx?.resume()
  }
  setMuted(muted) {
    this.muted = muted
    if (this.out) this.out.gain.setTargetAtTime(muted ? 0 : .62, this.now(), .012)
  }
  tone(time, pitch, volume, length, type='sine', attack=.009, ratio=1) {
    const ctx = this.ctx
    if (!ctx) return
    const osc = ctx.createOscillator(), env = ctx.createGain()
    if (type === 'reed') osc.setPeriodicWave(this.reed)
    else osc.type = type
    const freq = 440 * 2 ** ((pitch-69)/12) * ratio
    osc.frequency.value = freq
    if (type === 'reed') {
      osc.frequency.setValueAtTime(freq*.989,time)
      osc.frequency.linearRampToValueAtTime(freq,time+.055)
      env.gain.setValueAtTime(volume*.72,time+length*.72)
    }
    env.gain.setValueAtTime(0,time)
    env.gain.linearRampToValueAtTime(volume, time+attack)
    env.gain.exponentialRampToValueAtTime(.0001, time+length)
    osc.connect(env).connect(this.out)
    osc.start(time)
    osc.stop(time+length+.01)
  }
  bell(time,pitch,volume) {
    this.tone(time,pitch,volume,1.25)
    this.tone(time,pitch,volume*.24,.56,'sine',.004,2.01)
    this.tone(time,pitch,volume*.08,.23,'sine',.003,3.03)
  }
  schedule(singUntil=0) {
    if (!this.ctx || this.track) return
    // Repeat eight complete sections without resetting the beat clock.
    while (this.next*beat/2 < this.time()+.16) {
      const i = this.next++, at = this.origin + i*beat/2
      if (at < this.now()-.07) continue
      const section = Math.floor(i/64)%8, bar = Math.floor(i/8)%8, slot = i%8
      const chorus = section%2
      const phrase = (chorus ? refrain : verse)[bar].split(' ')
      const chord = chords[verses[chorus][bar]]
      if (phrase[slot] !== '-') {
        let n = slot+1
        while (phrase[n] === '-') n++
        const pitch = notes[phrase[slot]]
        // A soft pair of voices joins the melody at the window.
        if (at-this.origin < singUntil) {
          for(const ratio of [.995,1.005]) {
            this.tone(at,pitch,.095,beat*n*.63,'triangle',.09,ratio)
            this.tone(at,pitch-12,.06,beat*n*.66,'sine',.11,ratio)
          }
        }
        if (section !== 3) this.tone(at,pitch,.105,(n-slot)*beat*.51,'reed',.036)
        if (section === 3 || (section !== 0 && slot%4 === 0)) {
          this.bell(at,pitch+12,section===3 ? .08 : .038)
        }
      }
      // Sustained open fifth under the flute, like a hurdy-gurdy wheel.
      if (slot === 0 && section !== 3) {
        for (const p of [38,45]) {
          this.tone(at,p,.029,beat*4.24,'reed',.13)
          this.tone(at,p,.012,beat*4.24,'reed',.14,1.004)
        }
      }
      if (slot%2 === 0) {
        // Frame drum skin drops in pitch just after the strike.
        const drum=this.ctx.createOscillator(), decay=this.ctx.createGain()
        drum.frequency.setValueAtTime(slot%4 ? 196 : 144,at)
        drum.frequency.exponentialRampToValueAtTime(slot%4 ? 135 : 78,at+.06)
        decay.gain.setValueAtTime(slot%4 ? .065 : .15,at)
        decay.gain.exponentialRampToValueAtTime(.0001,at+.28)
        drum.connect(decay).connect(this.out)
        drum.start(at)
        drum.stop(at+.3)
        // Low plucked bass, offbeat chord and a brushed pulse.
        if (slot%4===0) this.tone(at,chord[slot===4 ? 2 : 0]-12,.135,.69,'triangle')
        else chord.forEach((p,j)=>this.tone(at+j*.014,p,.043,.49,'triangle'))
        const brush = this.ctx.createBufferSource(), env = this.ctx.createGain()
        brush.buffer = this.noise
        env.gain.setValueAtTime(slot%4 ? .035 : .02,at)
        env.gain.exponentialRampToValueAtTime(.0001,at+.078)
        brush.connect(env).connect(this.out)
        brush.start(at)
        this.tone(at,slot%4 ? 76 : 64,.042,.11,'sine',.002)
      } else if (section >= 2 && section <= 5) {
        this.tone(at,chord[(slot>>1)%3]+12,.025,.26,'triangle')
      }
    }
  }
  effect(kind) {
    const t = this.now()
    if (kind === 'land') {
      this.tone(t,51,.18,.11,'triangle',.002)
      this.tone(t+.035,76,.10,.14,'sine',.003)
    } else if (kind === 'snip') {
      this.tone(t,93,.04,.075,'triangle',.002)
      this.tone(t+.04,48,.15,.12,'triangle',.002)
    } else if (kind === 'burst' || kind === 'flat') {
      ;[62,57,50].forEach((p,i)=>this.tone(t+i*.085,p,.14,.27,'reed'))
    } else if (kind === 'perfect' || kind === 'end') {
      const pitches = kind === 'end' ? [62,65,69,74] : [81,86]
      pitches.forEach((p,i)=>this.bell(t+i*.11,p,.07))
    } else {
      this.tone(t,kind === 'plop' ? 49 : 69,.13,.15,'triangle')
      this.tone(t+.04,kind === 'plop' ? 57 : 74,.085,.12)
    }
  }
}
