export const PCM_RATE = 24000;
export const CHUNK_BYTES = 12000;
export const MAX_PENDING = 8;

// A Blackman-windowed sinc low-pass filter, with a bounded table of
// fractional delays. Rate conversion uses the absolute sample count so
// fractional source positions survive render quantum boundaries.
function makeFilters(radius, rate) {
  const cutoff = 0.92 * Math.min(1, PCM_RATE / rate);
  return Array.from({ length: 257 }, (_, phase) => {
    const taps = new Float32Array(2 * radius);
    let gain = 0;
    for (let i = 0; i < taps.length; i++) {
      const x = i - radius + 1 - phase / 256;
      const a = (Math.PI * x) / radius;
      const window = 0.42 + 0.5 * Math.cos(a) + 0.08 * Math.cos(2 * a);
      const sinc =
        x === 0 ? cutoff : Math.sin(Math.PI * cutoff * x) / (Math.PI * x);
      taps[i] = window * sinc;
      gain += taps[i];
    }
    for (let i = 0; i < taps.length; i++) taps[i] /= gain;
    return taps;
  });
}

export class PcmEncoder {
  constructor(rate, emit) {
    if (!Number.isFinite(rate) || rate < 8000 || rate > 384000) {
      throw new Error('Unsupported audio context rate.');
    }
    this.rate = rate;
    this.emit = emit;
    this.radius =
      rate === PCM_RATE ? 0 : Math.ceil(24 * Math.max(1, rate / PCM_RATE));
    this.filters = this.radius ? makeFilters(this.radius, rate) : null;
    this.history = new Float32Array(this.radius * 2 + 2);
    this.inputCount = 0;
    this.sampleCount = 0;
    this.chunkCount = 0;
    this.offset = 0;
    this.view = new DataView(new ArrayBuffer(CHUNK_BYTES));
    this.closed = false;
  }

  push(channels) {
    if (this.closed || !channels.length) throw new Error('Inactive input.');
    for (let i = 0; i < channels[0].length; i++) {
      let sum = 0;
      for (const channel of channels) sum += channel[i];
      const mono = sum / channels.length;
      this.history[this.inputCount % this.history.length] = mono;
      this.inputCount++;
      if (!this.radius) this.write(mono);
      else this.convert(false);
    }
  }

  convert(flushing) {
    const limit = Math.floor((this.inputCount * PCM_RATE) / this.rate);
    const ring = this.history;
    while (this.sampleCount < limit) {
      const position = (this.sampleCount * this.rate) / PCM_RATE;
      const center = Math.floor(position);
      if (!flushing && center + this.radius >= this.inputCount) break;
      const taps = this.filters[Math.round((position - center) * 256)];
      let value = 0;
      for (let k = 0; k < taps.length; k++) {
        // Extend the first and last sample only at the ends of the recording.
        const index = Math.max(
          0,
          Math.min(this.inputCount - 1, center - this.radius + 1 + k),
        );
        value += ring[index % ring.length] * taps[k];
      }
      this.write(value);
    }
  }

  write(value) {
    const sample = Math.max(-1, Math.min(1, value));
    this.view.setInt16(
      this.offset,
      Math.round(sample * (sample < 0 ? 32768 : 32767)),
      true,
    );
    this.sampleCount++;
    this.offset += 2;
    if (this.offset === CHUNK_BYTES) this.publish();
  }

  publish() {
    const buffer = this.view.buffer;
    const chunk =
      this.offset === CHUNK_BYTES ? buffer : buffer.slice(0, this.offset);
    this.view = new DataView(new ArrayBuffer(CHUNK_BYTES));
    this.offset = 0;
    this.emit(chunk, this.chunkCount++);
  }

  finish() {
    if (this.closed) return;
    this.closed = true;
    if (this.radius) this.convert(true);
    if (this.offset) this.publish();
  }
}
