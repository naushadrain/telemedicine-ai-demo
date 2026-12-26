import { AudioStream, counters } from './audio-stream.js';
import { fullPanel } from './full-audio.js';
import { MAX_PENDING } from './pcm.js';
import { transcriptPanel } from './live-transcript.js';
import { scribePanel } from './scribe.js';

const el = (id) => document.getElementById(id);
const start = el('start');
const consent = el('consent');
const panel = transcriptPanel(el);
const scribe = scribePanel(el);
scribe?.configure();
const full = fullPanel(el);
const stop = el('stop');
const canvas = el('wave');
const pen = canvas.getContext('2d');
const samples = new Float32Array(2048);
const messages = {
  RECORDINGS_MIGRATION_REQUIRED:
    'The recordings table is missing. Check npm run migration:show, apply the pending recordings migration with npm run migration:run, then refresh and start again.',
  DATABASE_UNAVAILABLE:
    'Database write unconfirmed. Check the connection and recordings migration, then refresh history.',
  STORAGE_UNAVAILABLE: 'Wasabi is not configured for recording.',
  UPLOAD_FAILED:
    'The private upload could not be verified. Check history for retry options.',
  UPLOAD_TIMEOUT: 'Upload timed out. Check history before retrying.',
  UNAUTHORIZED: 'Reload this page to renew your local session.',
  SAVE_TIMEOUT:
    'Storage confirmation timed out. Refresh history to check the final status.',
  RECORDING_LIMIT: 'The configured recording limit was reached.',
  PERMISSION_DENIED:
    'Allow microphone access in browser settings, then start again.',
  NO_MIC:
    'Connect a microphone and check that another application is not blocking access.',
  UNSUPPORTED:
    'Open this local page in a browser with secure microphone and AudioWorklet support.',
  AUDIO_SETUP:
    'Could not start Web Audio. Check the input device and reload the page.',
  QUEUE_OVERFLOW:
    'The network fell behind live input. Capture stopped because the audio queue filled.',
  CAPTURE_INTERRUPTED: 'Microphone input was interrupted. Start a new test.',
  FRAME_GAP: 'The audio clock skipped a block. Start a new test.',
  INPUT_LOST: 'The microphone stopped providing samples.',
  PROCESSOR_ERROR: 'The audio worklet stopped processing input.',
  DISCONNECTED: 'Connection lost. The interrupted audio cannot be recovered.',
  SOCKET_ERROR:
    'Cannot reach the local WebSocket. Check the development server.',
  ACK_TIMEOUT: 'The gateway did not acknowledge a chunk in time.',
  STOP_TIMEOUT: 'The gateway did not confirm the final totals.',
  DRAIN_TIMEOUT:
    'Pending audio could not be acknowledged before the stop deadline.',
  INVALID_ACK:
    'The acknowledgement did not match this session or its counters.',
  DUPLICATE_ACK: 'The same chunk was acknowledged twice.',
  STOP_MISMATCH: 'The final server totals do not match the captured samples.',
  NO_AUDIO: 'No samples were captured. Record for longer before stopping.',
  CANCELLED: 'Setup cancelled. No recording completed.',
};
let current;
let closing = false;

function status(id, text, ok = false) {
  el(id).textContent = text;
  el(id).dataset.ok = String(ok);
}

function state(text, live = false) {
  el('state').textContent = text;
  el('state').dataset.live = String(live);
}

function report(result, text) {
  el('report').dataset.result = result;
  el('result').textContent = result;
  el('message').textContent = text;
}

function showStats(s) {
  panel.duration(s.ackBytes);
  for (const key of [
    'sent',
    'ack',
    'sentBytes',
    'ackBytes',
    'missing',
    'duplicates',
    'unexpected',
  ]) {
    el(key).textContent = s[key].toLocaleString('en-US');
  }
  for (const key of ['average', 'maximum'])
    el(key).textContent = s.ack ? s[key].toFixed(2) : '—';
  el('queue').textContent = 'Queue ' + s.queue + ' / ' + MAX_PENDING;
  el('session').textContent = s.sessionId || 'No active session';
}

function timer(ms) {
  const part = (n) => String(Math.floor(n)).padStart(2, '0');
  el('timer').firstChild.nodeValue =
    part(ms / 60000) + ':' + part((ms / 1000) % 60);
  el('timer').lastChild.textContent = '.' + (Math.floor(ms / 100) % 10);
}

function draw(analyser) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const ratio = Math.min(devicePixelRatio, 2);
  if (
    canvas.width !== Math.round(width * ratio) ||
    canvas.height !== Math.round(height * ratio)
  ) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
  if (analyser) analyser.getFloatTimeDomainData(samples);
  else samples.fill(0);
  pen.clearRect(0, 0, width, height);
  pen.lineWidth = 2;
  pen.lineCap = 'round';
  pen.strokeStyle = '#65e4ca';
  pen.beginPath();
  const bars = Math.floor(width / 5);
  for (let i = 0; i < bars; i++) {
    let peak = 0;
    for (
      let j = Math.floor((i * samples.length) / bars);
      j < ((i + 1) * samples.length) / bars;
      j++
    ) {
      peak = Math.max(peak, Math.abs(samples[j]));
    }
    const amplitude = Math.min(1, peak * 3) * (height / 2 - 4) + 1.5;
    pen.moveTo(i * 5 + 2, height / 2 - amplitude);
    pen.lineTo(i * 5 + 2, height / 2 + amplitude);
  }
  pen.stroke();
}
new ResizeObserver(() => draw(current?.analyser)).observe(canvas);

function frame(run) {
  if (current !== run || run.phase !== 'live') return;
  timer(performance.now() - run.started);
  draw(run.analyser);
  run.frame = requestAnimationFrame(() => frame(run));
}

function releaseInput(run) {
  if (run.released) return;
  run.released = true;
  clearTimeout(run.watchdog);
  cancelAnimationFrame(run.frame);
  run.source?.disconnect();
  run.analyser?.disconnect();
  run.node?.disconnect();
  if (run.node) {
    run.node.onprocessorerror = null;
    run.node.port.onmessage = null;
    run.node.port.close();
  }
  run.media?.getTracks().forEach((track) => track.stop());
  run.analyser = null;
  draw();
}

function progress(status, id) {
  el('recording').textContent = id || '—';
  el('processing').textContent = status;
  if (status === 'FAILED') {
    el('database').textContent = 'Check history';
    el('upload').textContent = 'Unconfirmed';
    report(
      'FAIL',
      'Recording failed. Transcription has a separate status below.',
    );
    return;
  }
  el('database').textContent =
    {
      RECORDING: 'Row created',
      PROCESSING: 'Updating',
      UPLOADING: 'Metadata saved',
      COMPLETED: 'Committed',
    }[status] || 'Waiting';
  el('upload').textContent =
    { UPLOADING: 'Uploading', COMPLETED: 'Verified' }[status] || 'Waiting';
  if (status === 'PROCESSING' || status === 'UPLOADING') {
    state('Saving');
    report(
      'Saving',
      status === 'PROCESSING'
        ? 'Transport complete. Finalizing the WAV file.'
        : 'Uploading to private storage and verifying the object.',
    );
  }
}

function complete(run, code, stats) {
  if (current !== run) return;
  current = undefined;
  closing = true;
  stop.disabled = true;
  if (run.phase === 'live') timer(performance.now() - run.started);
  if (run.context) run.context.onstatechange = null;
  releaseInput(run);
  if (el('permission').textContent === 'Requesting')
    status('permission', 'Not requested');
  status('socket', 'Disconnected');
  state(code ? 'Stopped' : 'Complete');
  showStats(stats);
  const summary =
    stats.ack +
    ' chunks · ' +
    stats.ackBytes.toLocaleString('en-US') +
    ' bytes acknowledged · Peak queue ' +
    stats.peakQueue;
  if (code) {
    el('processing').textContent = 'Unconfirmed';
    el('database').textContent = 'Check history';
    el('upload').textContent = 'Unconfirmed';
    report(
      'FAIL',
      code +
        ' — ' +
        (messages[code] || 'Session could not complete. Start a new test.') +
        ' Queued but unsent chunks ' +
        stats.queue +
        '.',
    );
  } else {
    report('PASS', 'Recording saved. ' + summary + '.');
  }
  if (stats.recordingId) el('refresh').click();
  const ready = () => {
    panel.unlock();
    scribe?.unlock();
    full?.unlock();
    closing = false;
    consent.disabled = false;
    consent.checked = false;
    start.disabled = true;
  };
  if (run.context && run.context.state !== 'closed') {
    void run.context.close().then(ready, () => {
      report('FAIL', 'The audio context did not close. Reload this page.');
    });
  } else ready();
}

function fail(run, code) {
  if (current !== run) return;
  if (run.stream) run.stream.finish(code);
  else complete(run, code, counters());
}

function watch(run) {
  clearTimeout(run.watchdog);
  run.watchdog = setTimeout(() => fail(run, 'CAPTURE_INTERRUPTED'), 3000);
}

function record(run) {
  if (current !== run) return;
  try {
    const ctx = run.context;
    if (
      ctx.state !== 'running' ||
      run.track.readyState !== 'live' ||
      run.track.muted
    ) {
      return fail(run, 'CAPTURE_INTERRUPTED');
    }
    run.source = ctx.createMediaStreamSource(run.media);
    run.analyser = ctx.createAnalyser();
    run.analyser.fftSize = samples.length;
    const node = (run.node = new AudioWorkletNode(ctx, 'microphone-pcm'));
    node.onprocessorerror = () => fail(run, 'PROCESSOR_ERROR');
    node.port.onmessage = ({ data }) => {
      if (current !== run) return;
      if (data.type === 'error') return fail(run, data.code);
      if (data.type === 'ready' && run.phase === 'setup') {
        run.phase = 'live';
        run.started = performance.now();
        state('Recording', true);
        report(
          'Live',
          'Recording. Stop to verify all acknowledgements and final byte counts.',
        );
        watch(run);
        frame(run);
        return;
      }
      if (data.type === 'chunk') {
        if (run.phase === 'live') watch(run);
        return run.stream.enqueue(data.buffer, data.index);
      }
      if (data.type !== 'flushed' || run.phase !== 'flushing')
        return fail(run, 'CAPTURE_INTERRUPTED');
      run.phase = 'draining';
      releaseInput(run);
      run.stream.flushed(data.chunks, data.bytes);
    };
    ctx.onstatechange = () => {
      if (ctx.state !== 'running' && run.phase !== 'draining')
        fail(run, 'CAPTURE_INTERRUPTED');
    };
    run.source.connect(run.analyser).connect(node).connect(ctx.destination);
    showStats(run.stream.stats);
    watch(run);
  } catch {
    fail(run, 'AUDIO_SETUP');
  }
}

async function setup(run) {
  if (
    !window.isSecureContext ||
    !navigator.mediaDevices?.getUserMedia ||
    !window.AudioWorkletNode ||
    !window.AudioContext
  ) {
    status('permission', 'Unavailable');
    return fail(run, 'UNSUPPORTED');
  }
  try {
    run.context = new AudioContext();
    await run.context.resume();
  } catch {
    return fail(run, 'AUDIO_SETUP');
  }
  if (current !== run) return;
  try {
    const media = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: false,
    });
    // The permission dialog can resolve after Stop or navigation.
    if (current !== run) {
      media.getTracks().forEach((track) => track.stop());
      return;
    }
    run.media = media;
    run.track = media.getAudioTracks()[0];
    if (!run.track) throw new Error();
    full?.mic(run.track.getSettings?.() ?? {}, run.context.sampleRate);
    status('permission', 'Granted', true);
    const interrupted = () => {
      if (run.phase !== 'draining') fail(run, 'CAPTURE_INTERRUPTED');
    };
    run.track.addEventListener('ended', interrupted);
    run.track.addEventListener('mute', interrupted);
  } catch (error) {
    if (current !== run) return;
    const denied = ['NotAllowedError', 'SecurityError'].includes(error.name);
    status('permission', denied ? 'Denied' : 'Unavailable');
    return fail(run, denied ? 'PERMISSION_DENIED' : 'NO_MIC');
  }
  state('Starting', true);
  report('Starting', 'Microphone open. Waiting for a local audio session.');
  el('rate').textContent =
    run.context.sampleRate.toLocaleString('en-US') + ' Hz';
  watch(run);
  try {
    await run.context.audioWorklet.addModule('/audio-test/audio-worklet.js');
  } catch {
    return fail(run, 'AUDIO_SETUP');
  }
  if (current !== run) return;
  clearTimeout(run.watchdog);
  status('socket', 'Connecting');
  try {
    const socket = new WebSocket(
      'ws://' + location.host + '/realtime-transcription',
    );
    socket.onopen = () => {
      if (current === run) status('socket', 'Connected', true);
    };
    run.stream = new AudioStream(socket, {
      persist: true,
      transcribe: run.transcribe,
      ...run.scribe,
      ...run.full,
      language: run.language,
      transcript: panel.receive,
      persistence: (kind, data) => panel.persistence(kind, data),
      progress,
      started: () => record(run),
      ack: () => {
        if (run.phase !== 'draining') run.node.port.postMessage('ack');
      },
      change: showStats,
      done: (code, stats) => complete(run, code, stats),
    });
  } catch {
    fail(run, 'SOCKET_ERROR');
  }
}

consent.onchange = () => {
  start.disabled = !!current || closing || !consent.checked;
};
start.onclick = () => {
  if (current || closing || !consent.checked) return;
  consent.disabled = true;
  progress('Starting');
  current = {
    phase: 'setup',
    ...panel.start(),
    scribe: scribe?.start(),
    full: full?.start(),
  };
  start.disabled = true;
  stop.disabled = false;
  timer(0);
  state('Requesting access');
  status('permission', 'Requesting');
  el('rate').textContent = '—';
  showStats(counters());
  report('Setup', 'Allow microphone access to begin the test.');
  void setup(current);
};

stop.onclick = () => {
  const run = current;
  if (!run) return;
  if (run.phase === 'setup') {
    status('permission', run.track ? 'Granted' : 'Not requested', !!run.track);
    return fail(run, 'CANCELLED');
  }
  if (run.phase !== 'live') return;
  run.phase = 'flushing';
  stop.disabled = true;
  timer(performance.now() - run.started);
  cancelAnimationFrame(run.frame);
  state('Stopping');
  report(
    'Stopping',
    'Flushing remaining samples and waiting for acknowledgements.',
  );
  watch(run);
  run.node.port.postMessage('stop');
};
window.addEventListener('pagehide', () => {
  if (current) fail(current, 'CANCELLED');
});
