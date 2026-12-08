/** Input samples stay in memory; this analyser is never connected to the speakers. */
export function showWaveform(stream: MediaStream | null): () => void {
  let context: AudioContext | undefined;
  let source: MediaStreamAudioSourceNode | undefined;
  let analyser: AnalyserNode | undefined;
  let unavailable = !stream;
  try {
    if (stream) {
      context = new AudioContext();
      source = context.createMediaStreamSource(stream);
      analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      void context.resume().catch(() => { unavailable = true; });
    }
  } catch {
    unavailable = true;
  }
  const samples = new Float32Array(1024);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let timer: ReturnType<typeof setTimeout>;
  let stopped = false;
  const draw = () => {
    if (stopped) return;
    const node = document.querySelector<HTMLElement>('[data-voice-waveform]');
    if (node) {
      const active = !unavailable && analyser && context?.state === 'running';
      const status = node.querySelector('[data-waveform-status]')!;
      const svg = node.querySelector('svg')!;
      const meter = node.querySelector('meter')!;
      svg.toggleAttribute('hidden', !active || reduced.matches);
      meter.hidden = !active;
      if (active && analyser) {
        analyser.getFloatTimeDomainData(samples);
        const rms = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
        const level = Math.min(1, rms);
        meter.value = level;
        status.textContent = level < 0.005 ? 'Microphone input · quiet' : 'Microphone input · sound detected';
        if (!reduced.matches) {
          const points = [];
          for (let i = 0; i < samples.length; i += 4) {
            points.push(`${i ? 'L' : 'M'}${(i / (samples.length - 4) * 600).toFixed(1)},${(32 - Math.max(-1, Math.min(1, samples[i])) * 30).toFixed(1)}`);
          }
          node.querySelector('path')!.setAttribute('d', points.join(' '));
        }
      } else {
        status.textContent = unavailable
          ? 'Microphone waveform unavailable. Listening continues.'
          : 'Microphone waveform paused by your browser. Listening continues.';
      }
    }
    timer = setTimeout(draw, reduced.matches || unavailable || context?.state !== 'running' ? 250 : 50);
  };
  draw();
  return () => {
    if (stopped) return;
    stopped = true;
    clearTimeout(timer);
    const node = document.querySelector('[data-voice-waveform]');
    node?.querySelector('svg')?.setAttribute('hidden', '');
    node?.querySelector('meter')?.setAttribute('hidden', '');
    const status = node?.querySelector('[data-waveform-status]');
    if (status) status.textContent = 'Microphone stopped.';
    source?.disconnect();
    analyser?.disconnect();
    if (context && context.state !== 'closed') void context.close().catch(error => console.warn('Could not close the microphone waveform context.', error));
  };
}
