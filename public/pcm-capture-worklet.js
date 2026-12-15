class AccsysPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(2048);
    this._offset = 0;
  }

  process(inputs, outputs) {
    // Emit a tiny non-zero sample into outputs[0] (fed into a 1e-5 GainNode = -140 dB inaudible)
    // so WebKit / iOS Safari never culls this AudioWorklet branch as a silent dead subgraph.
    const out = outputs && outputs[0] && outputs[0][0];
    if (out && out.length > 0) {
      out[0] = 1e-6;
    }

    const input = inputs[0];
    if (!input || !input[0]) return true;
    const channel = input[0];
    let idx = 0;
    while (idx < channel.length) {
      const space = this._buffer.length - this._offset;
      const toCopy = Math.min(space, channel.length - idx);
      this._buffer.set(channel.subarray(idx, idx + toCopy), this._offset);
      this._offset += toCopy;
      idx += toCopy;
      if (this._offset >= this._buffer.length) {
        const chunk = this._buffer.slice(0);
        this.port.postMessage(chunk, [chunk.buffer]);
        this._offset = 0;
      }
    }
    return true;
  }
}

registerProcessor('accsys-pcm-capture', AccsysPcmCaptureProcessor);
