// An opaque sandbox cannot open getUserMedia, even with a permissions policy.
// Only the trusted host opens a device. A private channel carries mono samples
// to the requesting copy, never to previews, speakers, or the phone remote.
import { findSaved, listDevices, type DeckAudio } from './audio'

async function inputNode(ctx: AudioContext, send: (samples: Float32Array) => void) {
  if (ctx.audioWorklet) {
    try {
      await ctx.audioWorklet.addModule('/mic-worklet.js')
      const node = new AudioWorkletNode(ctx, 'hppt-mic', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' })
      node.port.onmessage = (e) => send(e.data)
      return node
    } catch {
      // Some WebViews cannot load worklets from a custom app protocol.
    }
  }
  const node = ctx.createScriptProcessor(1024, 1, 1)
  node.onaudioprocess = (e) => send(e.inputBuffer.getChannelData(0).slice())
  // This legacy node must be connected to run. Its output buffer stays silent.
  node.connect(ctx.destination)
  return node
}

export function serveMicrophone(port: MessagePort, sound: DeckAudio) {
  let stopped = false
  let stream: MediaStream | undefined
  let ctx: AudioContext | undefined
  let node: AudioNode | undefined
  const stop = (error = 'AbortError') => {
    if (stopped) return
    stopped = true
    port.postMessage({ error })
    port.close()
    stream?.getTracks().forEach((track) => track.stop())
    node?.disconnect()
    void ctx?.close().catch(() => {})
  }
  port.onmessage = () => stop()

  const start = async () => {
    if (sound.mic !== 'allow' || !navigator.mediaDevices?.getUserMedia) return stop('NotAllowedError')
    let id = sound.micId
    if (id || sound.micLabel) {
      const devices = await listDevices()
      const match = findSaved({ id, label: sound.micLabel }, devices.inputs, devices.labelled)
      if (match.presence === 'missing') return stop('NotFoundError')
      id = match.device?.id || id
      if (!id) return stop('NotFoundError')
    }
    if (stopped) return
    const capture = await navigator.mediaDevices.getUserMedia({ audio: id ? { deviceId: { exact: id } } : true })
    if (stopped) return capture.getTracks().forEach((track) => track.stop())
    stream = capture
    const track = stream.getAudioTracks()[0]
    if (!track || (sound.micLabel && track.label && track.label !== sound.micLabel)) return stop('NotFoundError')
    track.onended = () => stop('NotFoundError')
    ctx = new AudioContext()
    const rate = ctx.sampleRate
    node = await inputNode(ctx, (samples) => {
      if (!stopped) port.postMessage({ samples, rate }, [samples.buffer])
    })
    if (stopped) return node.disconnect()
    ctx.createMediaStreamSource(stream).connect(node)
    if (ctx.state === 'suspended') await ctx.resume()
  }
  void start().catch((e) => stop(e?.name || 'NotReadableError'))
  return () => stop()
}
