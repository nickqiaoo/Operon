// The input AudioContext resamples to 16 kHz. Send 20 ms frames off the audio thread.
class VoiceCapture extends AudioWorkletProcessor {
  frame = new Int16Array(320)
  offset = 0

  process(inputs) {
    const samples = inputs[0]?.[0]
    if (!samples) return true
    for (const value of samples) {
      this.frame[this.offset++] = Math.min(32767, Math.max(-32768, Math.round(value * 32768)))
      if (this.offset === this.frame.length) {
        this.port.postMessage(this.frame.buffer, [this.frame.buffer])
        this.frame = new Int16Array(320)
        this.offset = 0
      }
    }
    return true
  }
}

registerProcessor('voice-capture', VoiceCapture)
