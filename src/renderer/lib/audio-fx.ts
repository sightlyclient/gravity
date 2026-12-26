import { isEnhancerActive, type Enhancer } from '@shared/tuning';

const dbToGain = (db: number) => Math.pow(10, db / 20);

/** A short, decaying stereo noise burst: enough of a "room" without sounding like a cathedral. */
function roomImpulse(ctx: BaseAudioContext, seconds = 1.1): AudioBuffer {
  const length = Math.round(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const data = buf.getChannelData(c);
    let low = 0;
    for (let i = 0; i < length; i++) {
      low += ((Math.random() * 2 - 1) - low) * 0.5; // soften the top end, like a furnished room
      data[i] = low * Math.pow(1 - i / length, 3);
    }
  }
  return buf;
}

/**
 * The sound enhancer: bass → clarity → surround → ambience → dynamic boost, inserted between two nodes.
 * A stage whose dial is at zero is left out of the chain entirely, so "off" costs nothing and leaves
 * the signal (including multichannel audio) untouched.
 */
export class EnhancerChain {
  private bass: BiquadFilterNode;
  private presence: BiquadFilterNode;
  private air: BiquadFilterNode;
  private widenIn: GainNode;
  private widenOut: ChannelMergerNode;
  private widenSame: GainNode[] = [];
  private widenCross: GainNode[] = [];
  private roomSplit: GainNode;
  private room: ConvolverNode | null = null;
  private roomWet: GainNode;
  private roomSum: GainNode;
  private punch: DynamicsCompressorNode;
  private punchMakeup: GainNode;
  private wired = '';

  constructor(private ctx: AudioContext, private from: AudioNode, private to: AudioNode) {
    this.bass = ctx.createBiquadFilter();
    this.bass.type = 'lowshelf';
    this.bass.frequency.value = 95;
    this.presence = ctx.createBiquadFilter();
    this.presence.type = 'peaking';
    this.presence.frequency.value = 3200;
    this.presence.Q.value = 0.9;
    this.air = ctx.createBiquadFilter();
    this.air.type = 'highshelf';
    this.air.frequency.value = 9000;

    // Mid/side widening written as a 2×2 matrix: L' = a·L + b·R, R' = a·R + b·L.
    this.widenIn = ctx.createGain();
    this.widenIn.channelCount = 2;
    this.widenIn.channelCountMode = 'explicit'; // mono must reach both sides before it is split
    const split = ctx.createChannelSplitter(2);
    this.widenOut = ctx.createChannelMerger(2);
    this.widenIn.connect(split);
    for (const ch of [0, 1]) {
      const same = ctx.createGain(), cross = ctx.createGain();
      cross.gain.value = 0;
      split.connect(same, ch);
      split.connect(cross, ch);
      same.connect(this.widenOut, 0, ch);
      cross.connect(this.widenOut, 0, 1 - ch);
      this.widenSame.push(same);
      this.widenCross.push(cross);
    }

    this.roomSplit = ctx.createGain();
    this.roomWet = ctx.createGain();
    this.roomSum = ctx.createGain();
    this.punch = ctx.createDynamicsCompressor();
    this.punch.knee.value = 14;
    this.punch.attack.value = 0.006;
    this.punch.release.value = 0.22;
    this.punchMakeup = ctx.createGain();
    this.punch.connect(this.punchMakeup);

    from.connect(to);
  }

  private set(param: AudioParam, value: number): void {
    param.cancelScheduledValues(this.ctx.currentTime);
    param.setTargetAtTime(value, this.ctx.currentTime, 0.03);
  }

  apply(e: Enhancer): void {
    const on = isEnhancerActive(e);
    const use = {
      bass: on && e.bass > 0,
      clarity: on && e.clarity > 0,
      surround: on && e.surround > 0,
      ambience: on && e.ambience > 0,
      punch: on && e.dynamics > 0
    };

    this.set(this.bass.gain, e.bass * 10);
    this.set(this.presence.gain, e.clarity * 4);
    this.set(this.air.gain, e.clarity * 5);
    const width = 1 + e.surround * 0.9;
    for (const g of this.widenSame) this.set(g.gain, (1 + width) / 2);
    for (const g of this.widenCross) this.set(g.gain, (1 - width) / 2);
    this.set(this.roomWet.gain, e.ambience * 0.5);
    this.set(this.punch.threshold, -34 * e.dynamics);
    this.set(this.punch.ratio, 1 + 3 * e.dynamics);
    this.set(this.punchMakeup.gain, dbToGain(3 * e.dynamics));

    const key = Object.values(use).map(Number).join('');
    if (key === this.wired) return;
    this.wired = key;
    this.from.disconnect();
    for (const n of [this.bass, this.presence, this.air, this.widenOut, this.roomSplit, this.roomSum, this.punchMakeup]) n.disconnect();
    this.room?.disconnect();
    this.roomWet.disconnect();

    let tail: AudioNode = this.from;
    const chain = (input: AudioNode, output: AudioNode = input) => { tail.connect(input); tail = output; };
    if (use.bass) chain(this.bass);
    if (use.clarity) { chain(this.presence); chain(this.air); }
    if (use.surround) chain(this.widenIn, this.widenOut);
    if (use.ambience) {
      if (!this.room) {
        this.room = this.ctx.createConvolver();
        this.room.buffer = roomImpulse(this.ctx);
      }
      chain(this.roomSplit);
      this.roomSplit.connect(this.roomSum);
      this.roomSplit.connect(this.room);
      this.room.connect(this.roomWet);
      this.roomWet.connect(this.roomSum);
      tail = this.roomSum;
    }
    if (use.punch) chain(this.punch, this.punchMakeup);
    tail.connect(this.to);
  }
}

/** Gentle soft clip that only touches peaks above −2 dB, for when the boost outruns the limiter's attack. */
export function softClipCurve(n = 2048): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const knee = 0.8;
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    curve[i] = a <= knee ? x : Math.sign(x) * (knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee)));
  }
  return curve;
}
