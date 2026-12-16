// Batch mono input in the host. This node has no speaker output.
class MicrophoneInput extends AudioWorkletProcessor {
  constructor() {
    super()
    this.block = new Float32Array(1024)
    this.used = 0
  }

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      this.block[this.used++] = channel[i]
      if (this.used === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer])
        this.block = new Float32Array(1024)
        this.used = 0
      }
    }
    return true
  }
}
registerProcessor('hppt-mic', MicrophoneInput)
