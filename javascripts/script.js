'use strict';

// Lacuna: two independent instruments represented by one evolving volume.
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const midi = note => 440 * 2 ** ((note - 69) / 12);
const defaults = [
  {wave:'triangle', level:.72, pan:-.22, tone:.38, density:.62, warmth:.32, motion:.2, echo:.27, fog:.36, muted:false},
  {wave:'sine', level:.68, pan:.28, tone:.49, density:.55, warmth:.18, motion:.43, echo:.42, fog:.65, muted:false}
];
const state = {
  voices:defaults.map(v=>({...v})), selected:0, drum:'kick', drumsMuted:false, bpm:76, master:.58,
  running:false, pending:false, moving:!matchMedia('(prefers-reduced-motion: reduce)').matches,
  patterns:{kick:[1,0,0,0,0,0,1,0,0,1,0,0,0,0,1,0],snare:[0,0,0,0,1,0,0,0,0,0,0,0,1,0,0,0],hat:[1,0,1,0,1,0,1,1,1,0,1,0,1,0,1,0]}
};

const scale=[0,2,3,5,7,8,10];
const degree=n=>scale[(n%7+7)%7]+12*Math.floor(n/7);
Object.assign(state,{track:0,decay:0,swing:7,lines:[0,1].map(id=>({
  length:16,octave:0,chance:100,direction:1,
  notes:Array.from({length:16},(_,i)=>({
    on:(id?[0,3,11,14]:[0,6,10]).includes(i),
    pitch:id?({0:0,3:8,11:6,14:4}[i]??[2,4,0,6][i%4]):i===10?4:0,
    gate:id?(i===0?20:i===14?6:10):i===0?8:4
  }))
}))});
const keys=['voices','lines','patterns','drum','drumsMuted','bpm','master','swing','decay'];
const snapshot=()=>JSON.stringify(Object.fromEntries(keys.map(k=>[k,state[k]])));
const original=snapshot();
const position=(line,step)=>line.direction===1?step%line.length:line.length-1-step%line.length;
function evolve(){
  for(const l of state.lines){
    if(Math.random()>=state.decay/100)continue;
    const n=l.notes[1+Math.floor(Math.random()*(l.length-1))];
    if(n.on&&Math.random()<.55)n.pitch=clamp(n.pitch+(Math.random()<.5?-1:1),-4,10);
    else n.on=!n.on;
  }
  if(Math.random()<state.decay/100){
    const i=1+Math.floor(Math.random()*15);
    state.patterns.hat[i]=state.patterns.hat[i]?0:.7;
  }
  paint();syncDrums();
}
function softCurve(amount) {
  const curve = new Float32Array(4096), k = 1 + amount * 3.5;
  for(let i=0;i<curve.length;i++){const x=i*2/(curve.length-1)-1;curve[i]=Math.tanh(x*k)/Math.tanh(k);}
  return curve;
}
function impulse(ctx) {
  const length=Math.floor(ctx.sampleRate*4.8), buffer=ctx.createBuffer(2,length,ctx.sampleRate);
  let seed=8127;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)|0;return (seed>>>0)/4294967296*2-1;};
  for(let channel=0;channel<2;channel++){
    const data=buffer.getChannelData(channel);let memory=0;
    for(let i=0;i<length;i++){memory=memory*.58+random()*.42;data[i]=memory*Math.pow(1-i/length,3.8)*.55;}
  }
  return buffer;
}

class VoiceChannel {
  constructor(ctx,destination,buffer,config) {
    this.ctx=ctx;this.config=config;
    this.input=ctx.createGain();
    this.drive=ctx.createWaveShaper();this.drive.oversample='2x';
    this.filter=ctx.createBiquadFilter();this.filter.type='lowpass';this.filter.Q.value=.55;
    this.chorus=ctx.createDelay(.1);this.chorus.delayTime.value=.019;
    this.chorusWet=ctx.createGain();this.sum=ctx.createGain();
    this.lfo=ctx.createOscillator();this.lfo.frequency.value=.23;
    this.depth=ctx.createGain();this.depth.gain.value=.0018;
    this.lfo.connect(this.depth).connect(this.chorus.delayTime);this.lfo.start();
    this.delay=ctx.createDelay(2);this.delay.delayTime.value=60/state.bpm*.75;
    this.feedback=ctx.createGain();this.echoTone=ctx.createBiquadFilter();this.echoTone.type='lowpass';this.echoTone.frequency.value=1900;
    this.echoWet=ctx.createGain();this.reverb=ctx.createConvolver();this.reverb.buffer=buffer;
    this.reverbWet=ctx.createGain();this.output=ctx.createGain();this.pan=ctx.createStereoPanner();
    this.input.connect(this.drive).connect(this.filter);
    this.filter.connect(this.sum);this.filter.connect(this.chorus).connect(this.chorusWet).connect(this.sum);
    this.sum.connect(this.output);
    this.sum.connect(this.delay).connect(this.echoTone);this.echoTone.connect(this.feedback).connect(this.delay);this.echoTone.connect(this.echoWet).connect(this.output);
    this.sum.connect(this.reverb).connect(this.reverbWet).connect(this.output);
    this.output.connect(this.pan).connect(destination);
    this.update(config,true);
  }
  update(config,immediate=false) {
    this.config=config;const t=this.ctx.currentTime, smooth=(param,val)=>immediate?param.setValueAtTime(val,t):param.setTargetAtTime(val,t,.04);
    smooth(this.filter.frequency,160*Math.pow(42,config.tone));
    smooth(this.output.gain,config.muted?0:config.level*.7);
    smooth(this.pan.pan,config.pan);smooth(this.chorusWet.gain,config.motion*.4);
    smooth(this.depth.gain,.0002+config.motion*.0035);smooth(this.lfo.frequency,.11+config.motion*.28);
    smooth(this.echoWet.gain,config.echo*.45);smooth(this.feedback.gain,.1+config.echo*.36);
    smooth(this.reverbWet.gain,config.fog*.82);
    if(this.lastWarmth!==config.warmth){this.drive.curve=softCurve(config.warmth);this.lastWarmth=config.warmth;}
  }
  tempo(bpm){this.delay.delayTime.setTargetAtTime(60/bpm*.75,this.ctx.currentTime,.12);}
}

class LacunaAudio {
  constructor(ctx) {
    this.ctx=ctx;this.active=new Set();this.queue=[];
    this.master=ctx.createGain();this.master.gain.value=state.master*.68;
    this.limiter=ctx.createDynamicsCompressor();this.limiter.threshold.value=-10;this.limiter.knee.value=9;this.limiter.ratio.value=5;this.limiter.attack.value=.008;this.limiter.release.value=.24;
    this.highpass=ctx.createBiquadFilter();this.highpass.type='highpass';this.highpass.frequency.value=24;
    this.analyser=ctx.createAnalyser();this.analyser.fftSize=256;this.meterData=new Uint8Array(128);
    this.highpass.connect(this.master).connect(this.limiter).connect(this.analyser).connect(ctx.destination);
    this.impulse=impulse(ctx);this.channels=state.voices.map(v=>new VoiceChannel(ctx,this.highpass,this.impulse,v));
    this.drums=ctx.createGain();this.drums.gain.value=.56;this.drumTone=ctx.createBiquadFilter();this.drumTone.type='lowpass';this.drumTone.frequency.value=6200;
    this.drumPan=ctx.createStereoPanner();this.drumPan.pan.value=-.035;
    this.drumDrive=ctx.createWaveShaper();this.drumDrive.curve=softCurve(.12);this.drumDrive.oversample='2x';
    this.drumRoom=ctx.createConvolver();this.drumRoom.buffer=this.impulse;this.drumRoomWet=ctx.createGain();this.drumRoomWet.gain.value=.12;
    this.drums.connect(this.drumDrive).connect(this.drumTone).connect(this.drumPan).connect(this.highpass);this.drumTone.connect(this.drumRoom).connect(this.drumRoomWet).connect(this.highpass);
    this.noise=ctx.createBuffer(1,ctx.sampleRate*2,ctx.sampleRate);const data=this.noise.getChannelData(0);let seed=92011;
    for(let i=0;i<data.length;i++){seed=(Math.imul(seed,1664525)+1013904223)|0;data[i]=(seed>>>0)/2147483648-1;}
  }
  source(node,time,end) {
    this.active.add(node);node.onended=()=>{this.active.delete(node);node.disconnect();};node.start(time);node.stop(end);return node;
  }
  oscillator(type,hz,time,end,target,detune=0) {
    const o=this.ctx.createOscillator();o.type=type;o.frequency.value=hz;o.detune.value=detune;o.connect(target);this.source(o,time,end);return o;
  }
  bass(note,time,duration) {
    const c=state.voices[0],env=this.ctx.createGain(),amp=.32*(.45+c.density*.75),end=time+duration;
    env.gain.setValueAtTime(0,time);env.gain.linearRampToValueAtTime(amp,time+.032);env.gain.exponentialRampToValueAtTime(amp*.64,time+Math.min(.15,duration*.5));env.gain.setTargetAtTime(.0001,time+duration*.64,Math.min(.075,duration*.056));env.connect(this.channels[0].input);
    this.oscillator(c.wave,midi(note),time,end,env,-2);
    const sub=this.ctx.createGain();sub.gain.value=.4;sub.connect(env);this.oscillator('sine',midi(note-12),time,end,sub);
    const overtone=this.ctx.createGain();overtone.gain.value=.11; overtone.connect(env);this.oscillator('sine',midi(note+12),time,end,overtone,3);
  }
  trace(note,time,duration,velocity=1) {
    const c=state.voices[1],env=this.ctx.createGain(),amp=.12*velocity*(.4+c.density*.75),end=time+duration;
    const attack=Math.min(.15,duration*.15);
    env.gain.setValueAtTime(0,time);env.gain.linearRampToValueAtTime(amp,time+attack);env.gain.exponentialRampToValueAtTime(amp*.35,time+duration*.4);env.gain.exponentialRampToValueAtTime(.0001,end);env.connect(this.channels[1].input);
    for(const detune of [-7,6])this.oscillator(c.wave,midi(note),time,end,env,detune);
    const bell=this.ctx.createGain();bell.gain.setValueAtTime(.22,time);bell.gain.exponentialRampToValueAtTime(.001,time+Math.min(1.7,duration));bell.connect(env);
    this.oscillator('sine',midi(note)*2.002,time,end,bell);
  }
  chord(notes,time,duration){notes.forEach((note,i)=>this.trace(note,time+i*.026,duration,.31));}
  hit(kind,time,velocity=1) {
    if(state.drumsMuted)return;
    const env=this.ctx.createGain();env.connect(this.drums);
    if(kind==='kick'){
      env.gain.setValueAtTime(0,time);env.gain.linearRampToValueAtTime(.78*velocity,time+.004);env.gain.exponentialRampToValueAtTime(.0001,time+.48);
      const osc=this.oscillator('sine',118,time,time+.5,env);osc.frequency.exponentialRampToValueAtTime(45,time+.13);osc.frequency.exponentialRampToValueAtTime(38,time+.45);
    }else{
      const noise=this.ctx.createBufferSource();noise.buffer=this.noise;
      const filter=this.ctx.createBiquadFilter();filter.type=kind==='hat'?'highpass':'bandpass';filter.frequency.value=kind==='hat'?5900:1650;filter.Q.value=kind==='hat'?.5:.7;
      noise.connect(filter).connect(env);const duration=kind==='hat'?.065:.19;
      env.gain.setValueAtTime(0,time);env.gain.linearRampToValueAtTime((kind==='hat'?.065:.29)*velocity,time+.003);env.gain.exponentialRampToValueAtTime(.0001,time+duration);this.source(noise,time,time+duration+.01);
      if(kind==='snare'){
        const body=this.ctx.createGain();body.gain.setValueAtTime(.19*velocity,time);body.gain.exponentialRampToValueAtTime(.0001,time+.12);body.connect(this.drums);this.oscillator('triangle',174,time,time+.13,body);
      }
    }
  }
  schedule(step,time) {
    const beat=60/state.bpm, local=step%16, bar=Math.floor(step/16)%4;
    if(step&&local===0&&state.decay)evolve();
    for(const [kind,row] of Object.entries(state.patterns))if(row[local])
      this.hit(kind,time+(kind==='snare'?.012:0),row[local]*(kind==='hat'?(local%4===0?.8:.48):1));
    state.lines.forEach((line,id)=>{
      const index=position(line,step), n=line.notes[index];
      if(!n.on||Math.random()*100>=line.chance)return;
      const duration=beat*n.gate/4,offset=line.octave*12;
      if(!id)this.bass(38+degree([0,-2,2,-1][bar]+n.pitch)+offset,time,duration);
      else if(index===0)this.chord([[62,65,69,76],[58,62,65,69],[60,64,69,72],[60,62,67,74]][bar].map(x=>{
        const d=Array.from({length:15},(_,j)=>j-4).find(k=>degree(k)===x-62);
        return 62+degree(d+n.pitch)+offset;
      }),time+.035,duration);
      else this.trace(62+degree(n.pitch)+offset,time,duration,.82);
    });
    this.queue.push({step:local,time,absolute:step});
  }
  start(){for(const c of this.channels){c.input.gain.cancelScheduledValues(this.ctx.currentTime);c.input.gain.setTargetAtTime(1,this.ctx.currentTime,.01);}this.drums.gain.setTargetAtTime(state.drumsMuted?0:.56,this.ctx.currentTime,.01);this.nextStep=0;this.nextTime=this.ctx.currentTime+.06;this.queue=[];this.tick();this.timer=setInterval(()=>this.tick(),25);}
  tick(){while(this.nextTime<this.ctx.currentTime+.13){this.schedule(this.nextStep,this.nextTime);const swing=1+(this.nextStep%2?-1:1)*state.swing/100;this.nextTime+=60/state.bpm/4*swing;this.nextStep++;}}
  stop(){clearInterval(this.timer);this.timer=null;this.queue=[];for(const c of this.channels)c.input.gain.setTargetAtTime(0,this.ctx.currentTime,.009);this.drums.gain.setTargetAtTime(0,this.ctx.currentTime,.009);for(const source of this.active){try{source.stop(this.ctx.currentTime+.08);}catch{}}}
  update(index){this.channels[index].update(state.voices[index]);}
  setMaster(value){this.master.gain.setTargetAtTime(value*.68,this.ctx.currentTime,.04);}
  meter(){this.analyser.getByteTimeDomainData(this.meterData);let sum=0;for(const x of this.meterData)sum+=(x-128)**2;return Math.sqrt(sum/this.meterData.length)/128;}
}
let audio=null;

// Control bindings: the selected layer owns its wave, position and effect chain.
const effectSpecs=[['warmth','Тепло','НАСЫЩЕНИЕ'],['motion','Колебание','МОДУЛЯЦИЯ'],['echo','Эхо','ЗАДЕРЖКА'],['fog','Туман','РЕВЕРБЕРАЦИЯ']];
$('#effect-controls').innerHTML=effectSpecs.map(([key,name,label])=>`<div class="effect"><button class="dial" data-effect="${key}" role="slider" aria-label="${name}: ${label.toLowerCase()} выбранного голоса" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><svg viewBox="0 0 56 56" aria-hidden="true"><circle class="dial-track" cx="28" cy="28" r="22.5"/><circle class="dial-fill" cx="28" cy="28" r="22.5"/></svg><span class="dial-number" aria-hidden="true">0</span></button><span class="effect-info"><strong>${name}</strong><small>${label}</small></span></div>`).join('');
$('#steps').innerHTML=Array.from({length:16},(_,i)=>`<button class="step" data-step="${i}" aria-label="Шаг ${i+1}" aria-pressed="false"></button>`).join('');
function rangeFill(input){const percent=(Number(input.value)-Number(input.min))/(Number(input.max)-Number(input.min))*100;input.style.setProperty('--fill',`${percent}%`);}
function syncVoice(){
  const v=state.voices[state.selected];
  $$('[data-voice]').forEach((el,i)=>el.setAttribute('aria-selected',String(i===state.selected)));
  $('#voice-controls').setAttribute('aria-labelledby',`voice-${state.selected}`);
  $$('[data-wave]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.wave===v.wave)));
  $('#wave-name').value=v.wave==='sawtooth'?'SAW':v.wave.toUpperCase();
  $('#level').value=Math.round(v.level*100);$('#level-value').value=Math.round(v.level*100);
  $('#pan').value=Math.round(v.pan*100);$('#pan-value').value=v.pan===0?'C':`${v.pan<0?'L':'R'} ${Math.round(Math.abs(v.pan)*100)}`;
  $('#mute').setAttribute('aria-pressed',String(v.muted));$('#mute span').textContent=v.muted?'ГОЛОС ОТСУТСТВУЕТ':'ГОЛОС ПРИСУТСТВУЕТ';
  $('#effects-voice').textContent=state.selected?'/ II':'/ I';
  $('#voice-description').textContent=state.selected?'II / мелодический синтезатор':'I / низкий синтезатор';
  $('#form-state').textContent=state.selected?'след / мелодия':'масса / низ';
  $('#coord-x').textContent=v.tone.toFixed(2);$('#coord-y').textContent=v.density.toFixed(2);
  $$('.dial').forEach(el=>{const value=Math.round(v[el.dataset.effect]*100);el.setAttribute('aria-valuenow',value);el.style.setProperty('--arc',value*1.06);el.style.setProperty('--angle',`${value*2.7-135}deg`);el.querySelector('.dial-number').textContent=String(value).padStart(2,'0');});
  rangeFill($('#level'));rangeFill($('#pan'));
}
function updateVoice(key,value){state.voices[state.selected][key]=value;if(audio)audio.update(state.selected);syncVoice();}
$$('[data-voice]').forEach(el=>el.addEventListener('click',()=>{selectTrack(+el.dataset.voice);}));
$$('[data-voice]').forEach(el=>el.addEventListener('keydown',e=>{if(['ArrowRight','ArrowLeft','ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();selectTrack(1-state.selected);$(`#voice-${state.selected}`).focus();}}));
$$('[data-wave]').forEach(el=>el.addEventListener('click',()=>updateVoice('wave',el.dataset.wave)));
$('#level').addEventListener('input',e=>updateVoice('level',Number(e.target.value)/100));
$('#pan').addEventListener('input',e=>updateVoice('pan',Number(e.target.value)/100));
$('#mute').addEventListener('click',()=>updateVoice('muted',!state.voices[state.selected].muted));
let dialDrag=null;
$$('.dial').forEach(el=>{
  const change=delta=>updateVoice(el.dataset.effect,clamp(state.voices[state.selected][el.dataset.effect]+delta));
  el.addEventListener('pointerdown',e=>{dialDrag={el,y:e.clientY,value:state.voices[state.selected][el.dataset.effect]};el.setPointerCapture(e.pointerId);});
  el.addEventListener('pointermove',e=>{if(dialDrag?.el===el)updateVoice(el.dataset.effect,clamp(dialDrag.value+(dialDrag.y-e.clientY)/150));});
  el.addEventListener('pointerup',()=>dialDrag=null);el.addEventListener('pointercancel',()=>dialDrag=null);
  el.addEventListener('wheel',e=>{e.preventDefault();change(e.deltaY<0?.025:-.025);},{passive:false});
  el.addEventListener('keydown',e=>{if(['ArrowUp','ArrowRight','ArrowDown','ArrowLeft','Home','End'].includes(e.key)){e.preventDefault();if(e.key==='Home')updateVoice(el.dataset.effect,0);else if(e.key==='End')updateVoice(el.dataset.effect,1);else change(['ArrowUp','ArrowRight'].includes(e.key)?.02:-.02);}});
});
function syncDrums(){
  $$('[data-drum]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.drum===state.drum)));
  $$('.step').forEach((el,i)=>{el.setAttribute('aria-pressed',String(!!state.patterns[state.drum][i]));el.setAttribute('aria-label',`${{kick:'Удар',snare:'Осколок',hat:'Пыль'}[state.drum]}, шаг ${i+1}`);});
}
$$('[data-drum]').forEach(el=>el.addEventListener('click',()=>{state.drum=el.dataset.drum;selectTrack(2);}));
$$('.step').forEach((el,i)=>el.addEventListener('click',()=>{state.patterns[state.drum][i]=state.patterns[state.drum][i]?0:1;selectTrack(2);}));
$('#drums-mute').addEventListener('click',()=>{state.drumsMuted=!state.drumsMuted;$('#drums-mute').setAttribute('aria-pressed',state.drumsMuted);$('#drums-mute').textContent=state.drumsMuted?'ВЫКЛ':'ВКЛ';$('#drums-mute').setAttribute('aria-label',state.drumsMuted?'Включить барабаны':'Выключить барабаны');if(audio)audio.drums.gain.setTargetAtTime(state.drumsMuted?0:.56,audio.ctx.currentTime,.02);});
$('#bpm').addEventListener('change',e=>{state.bpm=clamp(Number(e.target.value)||76,45,110);e.target.value=state.bpm;if(audio)audio.channels.forEach(c=>c.tempo(state.bpm));});
$('#master').addEventListener('input',e=>{state.master=Number(e.target.value)/100;if(audio)audio.setMaster(state.master);$('#master-value').value=e.target.value;rangeFill(e.target);});
function playbackUI(){if(!state.running){cursor=-1;mark();}document.body.classList.toggle('playing',state.running);$('#play').setAttribute('aria-pressed',String(state.running));$('#play').setAttribute('aria-label',state.running?'Остановить звучание':'Начать звучание');$('#play-label').textContent=state.running?'РАСТВОРИТЬ':'ОЖИВИТЬ';$('#status').innerHTML=`<i></i> ${state.running?'ПРИСУТСТВУЕТ':'ФОРМА СПИТ'}`;}
async function togglePlayback(){
  if(state.pending)return;
  if(state.running){state.running=false;audio.stop();playbackUI();return;}
  state.pending=true;$('#play-label').textContent='ПРОБУЖДЕНИЕ';
  try{
    if(!audio){const AudioContext=window.AudioContext||window.webkitAudioContext;if(!AudioContext)throw new Error('Web Audio недоступен');audio=new LacunaAudio(new AudioContext());}
    await audio.ctx.resume();state.running=true;audio.start();playbackUI();
  }catch(error){$('#status').textContent='НЕ УДАЛОСЬ ВКЛЮЧИТЬ ЗВУК';$('#play-label').textContent='ПОВТОРИТЬ';console.error(error);}finally{state.pending=false;}
}
$('#play').addEventListener('click',togglePlayback);
document.addEventListener('keydown',e=>{if(e.code==='Space'&&!e.repeat&&!['INPUT','BUTTON','CANVAS'].includes(document.activeElement.tagName)&&!$('#guide').open){e.preventDefault();togglePlayback();}});
document.addEventListener('visibilitychange',()=>{if(document.hidden&&state.running){state.running=false;audio.stop();playbackUI();}});
$('#guide-open').addEventListener('click',()=>$('#guide').showModal());$('#guide-close').addEventListener('click',()=>$('#guide').close());
$('#guide').addEventListener('click',e=>{if(e.target===$('#guide')){const r=e.target.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)e.target.close();}});
function syncMotion(){$('#motion').setAttribute('aria-pressed',String(state.moving));$('#motion').textContent=`ДВИЖЕНИЕ ${state.moving?'ВКЛ':'ВЫКЛ'}`;}
$('#motion').addEventListener('click',()=>{state.moving=!state.moving;syncMotion();});


// Procedural particle sculpture. No image, model downloads or framework required.
class Sculpture {
  constructor(canvas){
    this.visualVoices=state.voices.map(v=>({...v,waveNumber:['sine','triangle','sawtooth','square'].indexOf(v.wave),presence:v.muted?0:v.level}));this.visualSelected=state.selected;this.touch={x:0,y:0,amount:0,target:0};
    this.canvas=canvas;this.width=1;this.height=1;this.time=0;this.last=0;this.energy=0;this.drag=null;
    this.gl=canvas.getContext('webgl',{alpha:true,antialias:false,powerPreference:'low-power'});
    if(this.gl)this.setupGL();else this.setupFallback();
    new ResizeObserver(()=>this.resize()).observe(canvas);this.resize();
    canvas.addEventListener('webglcontextlost',e=>{e.preventDefault();this.lost=true;});
    canvas.addEventListener('webglcontextrestored',()=>{this.lost=false;this.setupGL();this.resize();});
    canvas.addEventListener('pointerdown',e=>{const r=canvas.getBoundingClientRect();this.touch.x=(e.clientX-r.left)/r.width*2-1;this.touch.y=1-(e.clientY-r.top)/r.height*2;this.touch.target=1;const v=state.voices[state.selected];this.drag={x:e.clientX,y:e.clientY,tone:v.tone,density:v.density};canvas.setPointerCapture(e.pointerId);$('#gesture-hint').textContent='вправо — ярче · вверх — плотнее';this.perform(e.clientX);});
    canvas.addEventListener('pointermove',e=>{if(!this.drag)return;const d=this.drag,v=state.voices[state.selected];v.tone=clamp(d.tone+(e.clientX-d.x)/this.width);v.density=clamp(d.density+(d.y-e.clientY)/this.height);if(audio)audio.update(state.selected);syncVoice();this.perform(e.clientX);});
    const release=()=>{this.touch.target=0;this.drag=null;$('#gesture-hint').textContent=state.track===2?'тяни точку вверх — сильнее':'тяни точку вверх — выше · удерживай — длиннее';};canvas.addEventListener('pointerup',release);canvas.addEventListener('pointercancel',release);
    canvas.addEventListener('keydown',e=>{if(['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(e.key)){e.preventDefault();const key=['ArrowLeft','ArrowRight'].includes(e.key)?'tone':'density';updateVoice(key,clamp(state.voices[state.selected][key]+(['ArrowRight','ArrowUp'].includes(e.key)?.025:-.025)));}else if(e.code==='Space'){e.preventDefault();if(!e.repeat)togglePlayback();}});
    requestAnimationFrame(t=>this.frame(t));
  }
  perform(clientX){
    if(!audio||!state.running||audio.ctx.currentTime-(this.lastNote??-1)<.22)return;
    this.lastNote=audio.ctx.currentTime;
    if(state.track===2){audio.hit(state.drum,this.lastNote+.008);return;}const rect=this.canvas.getBoundingClientRect();const index=Math.floor(clamp((clientX-rect.left)/rect.width)*4.99),scale=[0,3,7,10,14];
    if(state.selected===0)audio.bass(38+scale[index],audio.ctx.currentTime+.008,.65);else audio.trace(62+scale[index],audio.ctx.currentTime+.008,2.1,.9);
  }
  setupFallback(){
    const layer=document.createElement('canvas');layer.setAttribute('aria-hidden','true');layer.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none';this.canvas.after(layer);this.fallback=layer.getContext('2d');
  }
  renderFallback(){
    const c=this.fallback,w=this.canvas.width,h=this.canvas.height;if(!c)return;c.canvas.width=w;c.canvas.height=h;c.clearRect(0,0,w,h);const size=Math.min(w,h)*.34,turn=this.time*.04;
    for(let i=0;i<6500;i++){const u=i*2.399963,v=i*.75487766,r=.72+Math.cos(v)*.24;let x=Math.cos(u)*r,y=Math.sin(u)*r,z=Math.sin(v)*.27;const tx=x*Math.cos(turn)+z*Math.sin(turn);x=tx;const py=y*.86-z*.5;c.fillStyle=`rgba(225,225,225,${.17+(Math.sin(i)*.5+.5)*.35})`;c.fillRect(w/2+(x*.85-py*.35)*size,h*.46+(x*.35+py*.85)*size,this.dpr,this.dpr);}
  }
  setupGL(){
    const gl=this.gl;
    const vertex=`precision highp float;
attribute vec4 aSeed;
uniform float uTime,uAspect,uScale,uEnergy,uSelected,uDpr,uWave0,uWave1;
uniform vec4 uVoice0,uVoice1,uFx0,uFx1;
uniform vec3 uTouch;
varying float vAlpha,vLayer,vDepth,vWarm;
void main(){
 float u=aSeed.x*6.2831853,v=aSeed.y*6.2831853,layer=aSeed.w;
 vec4 config=mix(uVoice0,uVoice1,layer);
 vec4 fx=mix(uFx0,uFx1,layer);
 float breathe=sin(uTime*(.23+fx.y*.5)+u*2.)*(.012+fx.y*.025);
 float wave=mix(uWave0,uWave1,layer);
 float folds=sin(u*(2.+wave)+v*2.+uTime*.13)*.11+sin(v*5.-u*2.)*.035;
 float band=cos(v)*(.19+config.y*.17);
 float radius=.66+band*cos(u*.5)+folds*.36;
 vec3 p=vec3(radius*cos(u),radius*sin(u),band*sin(u*.5)+sin(v)*.055);
 float pull=sin(u*2.+uTime*.06)*.14;
 p.x*=1.07+pull;
 p.y*=.86-pull*.45;
 p.z+=sin(u*3.+v*.5+uTime*.07)*.12;
 float touchDistance=length(p.xy-uTouch.xy);
 p.z+=sin(touchDistance*5.-uTime*.8)*exp(-touchDistance*1.6)*uTouch.z*.12;
 p.y+=sin(u*2.+.5)*.12;
 p.x+=sin(v*3.+uTime*.08)*(.025+fx.z*.065);
 float scatter=pow(aSeed.z,16.)*(.04+config.z*.10);
 p+=normalize(p)*scatter;
 p*=mix(.78,1.08,layer)*(1.+breathe+uEnergy*.12);
 float tilt=-.83+uSelected*.48; p.x*=1.+uSelected*.16;p.y*=1.-uSelected*.18;float ct=cos(tilt),st=sin(tilt);
 p.xy=mat2(ct,-st,st,ct)*p.xy;
 float turn=sin(uTime*.09)*.30+.36;float c=cos(turn),s=sin(turn);
 p.xz=mat2(c,-s,s,c)*p.xz;
 float pitch=.55;float cp=cos(pitch),sp=sin(pitch);
 p.yz=mat2(cp,-sp,sp,cp)*p.yz;
 float depth=3.3-p.z,zoom=3.3/depth;
 gl_Position=vec4(p.x*zoom*uScale/uAspect,p.y*zoom*uScale+.075,0.,1.);
 gl_PointSize=clamp((1.0+aSeed.z*.85)*uDpr*zoom, .65,3.5);
 float selected=1.-abs(layer-uSelected);
 vAlpha=(.46+aSeed.z*.42)*( .53+selected*.47 )*(.6+config.y*.6);
 vAlpha*=mix(.2,1.,config.w);
 vDepth=zoom;vLayer=layer;vWarm=fx.x;
}`;
    const fragment=`precision mediump float;varying float vAlpha,vLayer,vDepth,vWarm;void main(){float d=length(gl_PointCoord-.5);if(d>.5)discard;float a=(1.-smoothstep(.15,.5,d))*vAlpha;vec3 color=vec3(mix(.84,.97,vLayer)*(1.-vWarm*.08));gl_FragColor=vec4(color*vDepth,a);}`;
    const compile=(type,source)=>{const s=gl.createShader(type);gl.shaderSource(s,source);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s;};
    this.program=gl.createProgram();gl.attachShader(this.program,compile(gl.VERTEX_SHADER,vertex));gl.attachShader(this.program,compile(gl.FRAGMENT_SHADER,fragment));gl.linkProgram(this.program);if(!gl.getProgramParameter(this.program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(this.program));gl.useProgram(this.program);
    this.count=innerWidth<761?22000:46000;const points=new Float32Array(this.count*4);let seed=37192;
    const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)|0;return(seed>>>0)/4294967296;};
    for(let i=0;i<this.count;i++){points[i*4]=random();points[i*4+1]=(Math.floor(random()*32)+.08*random())/32;points[i*4+2]=random();points[i*4+3]=i%2;}
    this.buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);gl.bufferData(gl.ARRAY_BUFFER,points,gl.STATIC_DRAW);const attr=gl.getAttribLocation(this.program,'aSeed');gl.enableVertexAttribArray(attr);gl.vertexAttribPointer(attr,4,gl.FLOAT,false,0,0);
    this.uniforms={};for(const name of ['uTime','uAspect','uScale','uEnergy','uSelected','uDpr','uWave0','uWave1','uVoice0','uVoice1','uFx0','uFx1','uTouch'])this.uniforms[name]=gl.getUniformLocation(this.program,name);
    gl.enable(gl.BLEND);gl.blendFunc(gl.SRC_ALPHA,gl.ONE);gl.clearColor(0,0,0,0);
  }
  resize(){
    const r=this.canvas.getBoundingClientRect();this.width=r.width;this.height=r.height;this.dpr=Math.min(devicePixelRatio||1,2);
    this.canvas.width=Math.round(r.width*this.dpr);this.canvas.height=Math.round(r.height*this.dpr);if(this.gl)this.gl.viewport(0,0,this.canvas.width,this.canvas.height);
  }
  frame(now){
    requestAnimationFrame(t=>this.frame(t));const delta=Math.min((now-this.last)/1000,.05);this.last=now;if(document.hidden)return;
    if(state.moving)this.time+=delta;
    const ease=1-Math.exp(-delta*7),gestureEase=1-Math.exp(-delta*5);
    this.visualSelected+=(state.selected-this.visualSelected)*ease;
    this.touch.amount+=(this.touch.target-this.touch.amount)*gestureEase;
    this.visualVoices.forEach((v,i)=>{const target=state.voices[i];for(const key of ['tone','density','fog','warmth','motion','echo'])v[key]+=(target[key]-v[key])*ease;v.presence+=((target.muted?0:target.level)-v.presence)*ease;v.waveNumber+=(['sine','triangle','sawtooth','square'].indexOf(target.wave)-v.waveNumber)*ease;});
    this.energy+=( (state.running&&audio?audio.meter():0)-this.energy)*.12;
    if(audio&&state.running){let current;while(audio.queue.length&&audio.queue[0].time<=audio.ctx.currentTime)current=audio.queue.shift();if(current){cursor=current.absolute;mark();$$('.step').forEach((el,i)=>el.classList.toggle('current',i===current.step));$('#step-counter').textContent=`${String(current.step+1).padStart(2,'0')} / 16`;}}
    else if(!state.running&&$('.step.current'))$$('.step').forEach(el=>el.classList.remove('current'));
    if(!this.gl){this.renderFallback();return;}if(this.lost)return;
    const gl=this.gl,u=this.uniforms;gl.clear(gl.COLOR_BUFFER_BIT);gl.useProgram(this.program);
    gl.uniform1f(u.uTime,this.time);gl.uniform1f(u.uAspect,this.width/this.height);gl.uniform1f(u.uScale,this.width<500?Math.min(this.width/this.height*.76,.66):.64);gl.uniform1f(u.uEnergy,state.moving?this.energy:0);gl.uniform1f(u.uSelected,this.visualSelected);gl.uniform3f(u.uTouch,this.touch.x,this.touch.y,state.moving?this.touch.amount:0);gl.uniform1f(u.uDpr,this.dpr);
    this.visualVoices.forEach((v,i)=>{gl.uniform4f(u[`uVoice${i}`],v.tone,v.density,v.fog,v.presence);gl.uniform4f(u[`uFx${i}`],v.warmth,v.motion,v.echo,0);gl.uniform1f(u[`uWave${i}`],v.waveNumber);});gl.drawArrays(gl.POINTS,0,this.count);
  }
}
let cursor=-1,noticeTimer;
const dots=Array.from({length:16},(_,i)=>{
  const b=document.createElement('button');
  $('#orbit').append(b);
  let hold,drag;
  const toggle=()=>{
    if(state.track===2){const r=state.patterns[state.drum];r[i]=r[i]?0:1;syncDrums();}
    else {const n=state.lines[state.track].notes[i];n.on=!n.on;}
    paint();
  };
  const adjust=(delta,length=false)=>{
    if(state.track===2){
      const r=state.patterns[state.drum];r[i]=clamp((r[i]||.6)+delta*.1,.1,1.3);syncDrums();
    }else{
      const n=state.lines[state.track].notes[i];n.on=true;
      if(length)n.gate=clamp(n.gate+delta,2,20);
      else n.pitch=clamp(n.pitch+delta,-4,10);
    }
    paint();$('#feedback').textContent=b.title;
  };
  b.onpointerdown=e=>{
    if(e.button!==0)return;
    b.setPointerCapture(e.pointerId);drag={y:e.clientY,moved:false};
    if(state.track!==2)hold=setInterval(()=>{
      drag.moved=true;adjust(state.lines[state.track].notes[i].gate>=20?-18:1,true);
    },370);
  };
  b.onpointermove=e=>{
    if(!drag)return;
    const dy=Math.trunc((drag.y-e.clientY)/12);
    if(dy){clearInterval(hold);drag.moved=true;drag.y-=dy*12;adjust(dy);}
  };
  b.onpointerup=()=>{if(drag&&!drag.moved)toggle();b.onpointercancel();};
  b.onpointercancel=b.onlostpointercapture=()=>{clearInterval(hold);drag=null;$('#feedback').textContent='';};
  b.onclick=e=>{if(e.detail===0)toggle();};
  b.onkeydown=e=>{
    if(!e.key.startsWith('Arrow'))return;
    e.preventDefault();adjust(['ArrowRight','ArrowUp'].includes(e.key)?1:-1,['ArrowRight','ArrowLeft'].includes(e.key));
  };
  b.onblur=()=>$('#feedback').textContent='';
  return b;
});
function mark(){
  const l=state.lines[state.track];
  const index=cursor<0?-1:l?position(l,cursor):cursor%16;
  dots.forEach((b,i)=>b.classList.toggle('now',index===i));
}
function paint(){
  const l=state.lines[state.track],len=l?.length||16;
  dots.forEach((b,i)=>{
    b.hidden=i>=len;if(b.hidden)return;
    const n=l?.notes[i],hit=state.patterns[state.drum][i],on=n?n.on:!!hit;
    const a=2*Math.PI*i/len, r=1+.065*Math.sin(3*a+state.track)+
      (on?(n?n.pitch*.011:hit*.05):0);
    b.style.left=(50+42*r*Math.sin(a))+'%';
    b.style.top=(50-40*r*Math.cos(a)+(state.track===1?9:-6)*Math.sin(a))+'%';
    b.style.setProperty('--diameter',(on?9+(n?n.gate*.42:hit*6):8)+'px');
    b.setAttribute('aria-pressed',on);
    b.title='Шаг '+(i+1)+' · '+(!on?'пауза':n?(i===0&&state.track?'аккорд · ':'')+'ступень '+(n.pitch>0?'+':'')+n.pitch+' · '+n.gate+'/16':Math.round(hit*100)+'%');
    b.setAttribute('aria-label',b.title);
  });
  mark();
}
function selectTrack(t){
  state.track=t;if(t<2)state.selected=t;
  document.body.dataset.layer=t;
  syncVoice();syncDrums();paint();
  $$('[data-track]').forEach((b,i)=>b.setAttribute('aria-pressed',i===t));
  $('#settings').replaceChildren();
  const l=state.lines[t];
  const option=(label,key,values,format=String)=>{
    const b=document.createElement('button'),obj=l||state;
    const show=()=>b.textContent=label+' '+format(obj[key]);
    b.onclick=e=>{obj[key]=values[(values.indexOf(obj[key])+(e.shiftKey?-1:1)+values.length)%values.length];show();paint();};
    show();$('#settings').append(b);
  };
  if(l){
    option('Цикл','length',Array.from({length:13},(_,i)=>16-i));
    option('Окт.','octave',[0,1,-1]);option('Шанс','chance',[100,85,65,40,20],x=>x+'%');
    option('Ход','direction',[1,-1],x=>x===1?'→':'←');
  }else{
    for(const el of $$('[data-drum]')){
      const b=el.cloneNode(true);b.onclick=()=>el.click();$('#settings').append(b);
    }
    option('Свинг','swing',[7,14,22,0],x=>x+'%');
  }
  $('#gesture-hint').textContent=l?'тяни точку вверх — выше · удерживай — длиннее':'тяни точку вверх — сильнее';
}
$$('[data-track]').forEach((b,i)=>b.onclick=()=>selectTrack(i));
function notice(msg){clearTimeout(noticeTimer);$('#saved').textContent=msg;noticeTimer=setTimeout(()=>$('#saved').textContent='',2500);}
$('#decay').oninput=e=>{state.decay=+e.target.value;$('#decay-v').value=state.decay+'%';rangeFill(e.target);};
$('#save').onclick=()=>{try{localStorage.setItem('lacuna-2',snapshot());notice('Снимок сохранён');}catch{notice('Нет доступа к памяти');}};
function restore(raw){
  if(!raw)return notice('Сначала запомни партию');
  Object.assign(state,JSON.parse(raw),{decay:0});
  $('#decay').value=0;$('#decay').dispatchEvent(new Event('input'));
  $('#master').value=state.master*100;$('#master').dispatchEvent(new Event('input'));
  $('#bpm').value=state.bpm;$('#bpm').dispatchEvent(new Event('change'));
  state.drumsMuted=!state.drumsMuted;$('#drums-mute').click();
  if(audio){audio.update(0);audio.update(1);if(state.running){audio.stop();audio.start();}}
  selectTrack(0);notice(raw===original?'Исходный рисунок':'Снимок восстановлен');
}
$('#load').onclick=()=>{try{restore(localStorage.getItem('lacuna-2'));}catch{notice('Снимок недоступен');}};
$('#reset').onclick=()=>restore(original);
selectTrack(0);syncMotion();rangeFill($('#master'));rangeFill($('#decay'));playbackUI();

const sculpture=new Sculpture($('#field'));
