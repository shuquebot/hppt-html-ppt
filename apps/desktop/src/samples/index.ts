export const SAMPLE_PATH = 'hppt:sample/welcome'

/** The sandbox gets one self-contained document, including both procedural textures. */
export async function sampleDeckHtml(locale: string) {
  // Only load the artwork on demand, so opening a user's file stays lightweight.
  const [{ default: template }, { default: surface }, { default: space }] = await Promise.all([
    import('./welcome.html?raw'), import('./gas.webp?inline'), import('./sky.webp?inline'),
  ])
  return template.replace('lang="zh-CN"', locale === 'en' ? 'lang="en"' : 'lang="zh-CN"')
    .replace('gas.webp', surface).replace('sky.webp', space)
}
