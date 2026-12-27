// Engine sound: a recorded start and idle, giving way to one thump per firing cylinder in slow motion.
const LOOP_START = 3.92;    // seconds into engine.wav; it loops from here to its end
const RECORDED_RPM = 1000;  // crank speed at which a V6 fires as often as the recorded idle (50 Hz)

const START = [[0, 0], [0.1, 200], [0.5, 200], [0.9, 700]]; // seconds after Run, rpm: starter, then it catches
export const START_TIME = 2.2;

// Crank speed `t` seconds after Run, ending at the chosen `rpm`.
export function startSpeed(t, rpm) {
  const points = [...START, [START_TIME, rpm]];
  const i = points.findIndex(([at]) => at > t);
  if (i < 0) return rpm;
  const [t0, a] = points[i - 1], [t1, b] = points[i];
  return a + (b - a) * (t - t0) / (t1 - t0);
}

// Crank angles at which a cylinder fires (every 120 degrees) passed between two angles.
export function firings(from, to) {
  const out = [];
  for (let k = Math.floor(from / 120) + 1; k * 120 <= to; k++) out.push(k * 120);
  return out;
}

// 0 = separate thumps, 1 = the recording
export const blend = (rpm) => Math.min(1, Math.max(0, (rpm - 250) / 200));

function thumpBuffer(ctx) {
  const buffer = ctx.createBuffer(1, ctx.sampleRate * 0.22, ctx.sampleRate), data = buffer.getChannelData(0);
  let noise = 0, phase = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / ctx.sampleRate;
    phase += 2 * Math.PI * (60 + 90 * Math.exp(-t * 40)) / ctx.sampleRate;
    noise += (Math.random() * 2 - 1 - noise) * 0.08;
    data[i] = (1 - Math.exp(-t * 900)) * Math.exp(-t * 24) * (0.5 * Math.sin(phase) + 0.2 * Math.sin(2 * phase) + 0.9 * noise);
  }
  return buffer;
}

export function createSound(bytes) {
  let ctx = null, master, idle, thumps, recording = null, thump, source = null, volume = 0;

  async function open() {
    ctx = new AudioContext();
    [master, idle, thumps] = [ctx.createGain(), ctx.createGain(), ctx.createGain()];
    idle.connect(master);
    thumps.connect(master);
    master.connect(ctx.destination);
    master.gain.value = 0;
    thump = thumpBuffer(ctx);
    recording = await ctx.decodeAudioData(await bytes);
  }
  let opening = null, wanted = 0;
  const glide = (param, value, time = 0.03) => param.setTargetAtTime(value, ctx.currentTime, time);

  return {
    // Call from a click or key press: browsers keep sound off until then.
    async start() {
      const mine = ++wanted;
      opening ??= open();
      ctx.resume();
      await opening;
      if (mine !== wanted) return; // paused again while it was loading
      source?.stop();
      source = new AudioBufferSourceNode(ctx, { buffer: recording, loop: true, loopStart: LOOP_START, loopEnd: recording.duration });
      source.connect(idle);
      source.start();
      idle.gain.cancelScheduledValues(0);
      idle.gain.value = 1;
      master.gain.cancelScheduledValues(0);
      glide(master.gain, volume, 0.01);
    },
    stop() {
      wanted++;
      if (!ctx) return;
      glide(master.gain, 0, 0.08);
      source?.stop(ctx.currentTime + 0.5);
      source = null;
    },
    setVolume(v) {
      volume = v ** 1.5; // closer to how loudness is heard
      if (source) glide(master.gain, volume);
    },
    // Once per drawn frame: `from`..`to` crank degrees covered in the last `dt` seconds.
    frame(rpm, starting, from, to, dt) {
      if (!source) return;
      const full = starting ? Math.max(blend(rpm), 1 - Math.max(0, starting - 1)) : blend(rpm);
      glide(idle.gain, full);
      glide(thumps.gain, 1 - full);
      glide(source.playbackRate, starting && starting < 0.6 ? 1 : Math.max(0.3, rpm / RECORDED_RPM));
      if (full === 1) return;
      for (const at of firings(from, to)) {
        const hit = new AudioBufferSourceNode(ctx, { buffer: thump });
        hit.connect(thumps);
        hit.start(ctx.currentTime + (at - from) / (to - from) * dt); // spaced within the frame, so the beat stays even
      }
    },
    suspend: () => ctx?.suspend(),
    resume: () => ctx?.resume(),
    get context() { return ctx; },
    get output() { return master; },
  };
}
