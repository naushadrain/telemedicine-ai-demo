import { MAX_PENDING, PcmEncoder } from './pcm.js';

class MicrophoneProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.closed = false;
    this.pending = 0;
    this.encoder = new PcmEncoder(sampleRate, (buffer, index) => {
      // Include messages waiting in the MessagePort, even if the UI thread
      // is blocked. A credit returns only after a validated server ACK.
      if (this.pending >= MAX_PENDING) throw new Error('QUEUE_OVERFLOW');
      this.pending++;
      this.port.postMessage({ type: 'chunk', index, buffer }, [buffer]);
    });
    this.port.onmessage = ({ data }) => {
      if (this.closed) return;
      if (data === 'ack' && this.pending) this.pending--;
      if (data === 'stop') {
        try {
          this.encoder.finish();
          this.closed = true;
          this.port.postMessage({
            type: 'flushed',
            chunks: this.encoder.chunkCount,
            bytes: this.encoder.sampleCount * 2,
          });
        } catch (error) {
          this.fail(error);
        }
      }
    };
  }

  fail(error, code = 'CAPTURE_INTERRUPTED') {
    this.closed = true;
    this.port.postMessage({
      type: 'error',
      code: error?.message === 'QUEUE_OVERFLOW' ? 'QUEUE_OVERFLOW' : code,
    });
  }

  process(inputs) {
    if (this.closed) return false;
    const channels = inputs[0];
    if (!channels?.[0]?.length) {
      if (this.ready) this.fail(null, 'INPUT_LOST');
      return !this.closed;
    }
    // A newly attached worklet can see a provisional clock on its first
    // quantum. Arm capture only once two render blocks are contiguous.
    const contiguous = this.nextFrame === currentFrame;
    this.nextFrame = currentFrame + channels[0].length;
    if (!this.ready) {
      if (!contiguous) return true;
      this.ready = true;
      this.port.postMessage({ type: 'ready' });
    } else if (!contiguous) {
      this.fail(null, 'FRAME_GAP');
      return false;
    }
    try {
      this.encoder.push(channels);
    } catch (error) {
      this.fail(error);
    }
    // The output stays silent. No microphone signal is played back.
    return !this.closed;
  }
}
registerProcessor('microphone-pcm', MicrophoneProcessor);
