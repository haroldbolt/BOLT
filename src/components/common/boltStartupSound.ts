let startupAudio: AudioContext | undefined;

function getStartupAudio() {
  const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Audio) return undefined;
  try {
    if (!startupAudio || startupAudio.state === 'closed') startupAudio = new Audio();
    return startupAudio;
  } catch {
    return undefined;
  }
}

export function prepareBoltStartupAudio() {
  const audio = getStartupAudio();
  if (audio?.state === 'suspended') void audio.resume().catch(() => {});
}

export function playBoltStartupThunder() {
  const audio = getStartupAudio();
  if (!audio) return;

  const startedAt = performance.now();
  const impactDelayMs = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 250;
  const close = () => { void audio.close().catch(() => {}); };
  const expires = window.setTimeout(close, 320);
  void audio.resume().then(() => {
    window.clearTimeout(expires);
    if (audio.state !== 'running') return;

    const buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * 0.62), audio.sampleRate);
    const samples = buffer.getChannelData(0);
    let low = 0;
    for (let i = 0; i < samples.length; i++) {
      const time = i / audio.sampleRate;
      const noise = Math.random() * 2 - 1;
      low += (noise - low) * 0.022;
      const crack = noise * Math.min(time * 650, 1) * Math.exp(-time * 47);
      const rumble = (low + 0.16 * Math.sin(2 * Math.PI * (56 * time - 19 * time * time)))
        * Math.min(time * 22, 1) * Math.exp(-time * 7);
      samples[i] = crack * 0.36 + rumble * 0.7;
    }

    const source = audio.createBufferSource();
    source.buffer = buffer;
    source.connect(audio.destination);
    source.onended = close;
    const remainingMs = Math.max(0, impactDelayMs - (performance.now() - startedAt));
    source.start(audio.currentTime + remainingMs / 1000);
  }).catch(() => {
    window.clearTimeout(expires);
    if (audio.state !== 'closed') close();
  });
}
