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

export function isBoltStartupSoundEnabled() {
  return startupAudio?.state === 'running';
}

export async function enableBoltStartupSound() {
  const audio = getStartupAudio();
  if (!audio) return false;
  try {
    await audio.resume();
    return audio.state === 'running';
  } catch {
    return false;
  }
}

export function playBoltStartupThunder() {
  if (document.visibilityState !== 'visible') return;
  const audio = getStartupAudio();
  if (!audio) return;

  const close = () => { void audio.close().catch(() => {}); };
  const expires = window.setTimeout(close, 160);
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
    const impactDelay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 0.25;
    source.start(audio.currentTime + impactDelay);
  }).catch(() => {
    window.clearTimeout(expires);
    if (audio.state !== 'closed') close();
  });
}
