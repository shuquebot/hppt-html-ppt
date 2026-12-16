// Browser-only development preview. The desktop uses Rust file handles and range reads.
import { zipSync } from 'fflate'
const enc = new TextEncoder()
const hash = async (bytes: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (n) => n.toString(16).padStart(2, '0')).join(
    '',
  )
const extensions: Record<string, string> = {
  'image/jpeg': 'jpg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/x-wav': 'wav',
  'audio/webm': 'weba',
  'audio/ogg': 'oga',
}
export async function add(files: Map<string, string>, blob: Blob) {
  const ext = extensions[blob.type] ?? blob.type.split('/')[1]
  const key = 'assets/' + (await hash(new Uint8Array(await blob.arrayBuffer()))) + '.' + ext
  if (!files.has(key)) {
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
    files.set(key, data)
  }
  return key
}
export async function extract(files: Map<string, string>, html: string) {
  const re =
    /(?:\b(?:src|poster)\s*=\s*["']?|url\(\s*["']?|"src"\s*:\s*")(data:(?:image\/(?:png|jpeg|webp|gif|avif)|audio\/(?:mpeg|wav|mp4|aac|ogg|webm)|video\/(?:mp4|webm));base64,[a-z0-9+/=]+)/gi
  for (const [, uri] of html.matchAll(re)) {
    const blob = await (await fetch(uri)).blob()
    html = html.replaceAll(uri, await add(files, blob))
  }
  return html
}
export async function download(files: Map<string, string>, title: string, html: string) {
  const entries: Record<string, Uint8Array<ArrayBuffer>> = { 'index.html': enc.encode(html) }
  for (const [key, data] of files)
    if (html.includes(key)) entries[key] = new Uint8Array(await (await fetch(data)).arrayBuffer())
  const inventory: Record<string, unknown> = {}
  for (const [key, data] of Object.entries(entries)) inventory[key] = { bytes: data.length, sha256: await hash(data) }
  const manifest = {
    format: Object.keys(entries).length > 1 ? 'hppt/2' : 'hppt/1',
    protocol: 1,
    title,
    entry: 'index.html',
    files: inventory,
  }
  const zip = zipSync({ 'manifest.json': enc.encode(JSON.stringify(manifest)), ...entries }, { level: 0 })
  const link = document.createElement('a')
  link.download = title + '.hppt'
  link.href = URL.createObjectURL(new Blob([new Uint8Array(zip)], { type: 'application/zip' }))
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 5000)
  return link.download
}
