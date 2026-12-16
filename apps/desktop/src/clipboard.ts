// WebKit can deny the async API on custom protocols. Keep a selectable
// fallback in the UI if both clipboard paths are unavailable.
export async function copyText(value: string, field?: HTMLInputElement | HTMLTextAreaElement | null) {
  try {
    await navigator.clipboard.writeText(value)
    return true
  } catch {
    if (!field?.isConnected || field.value !== value) return false
    field.focus()
    field.select()
    try {
      return document.execCommand('copy')
    } catch {
      return false
    }
  }
}
