English | [简体中文](hppt-v2.zh-CN.md)

# HPPT packages with separate media (draft)

Decks using the [version 1 presentation protocol](hppt-v1.md) can reference media in the package. Only the container changes to `hppt/2`. HPPT 0.1.0 cannot open this format.

## 1. Authoring and sharing

Put `index.html` and its local media in a ZIP. For example, include `media/demo.mp4` when the HTML contains `<video src="media/demo.mp4" controls></video>`. Open the ZIP in HPPT 0.2.0 or later and save a regular `.hppt`. You can also replace assets in the editor. Send the resulting file for offline playback.

Use static URLs in standard HTML media attributes, CSS backgrounds and editor background settings. The importer may miss paths assembled by scripts at runtime. Standalone HTML export embeds the media again and produces a larger file.

## 2. Container

The first ZIP entry is `manifest.json`. It declares `"format":"hppt/2"`, `"protocol":1`, `"entry":"index.html"` and a `files` object. Each path except the manifest has a byte count (`bytes`) and a lowercase hex digest (`sha256`). The entry document is UTF-8 HTML. A `cover.png` is optional.

HTML uses relative URLs of the form `assets/<64 lowercase SHA-256 hex digits>.<extension>`. Writers retain each referenced combination of content and type once. Store media uncompressed (ZIP Stored), using ZIP64 when needed. The desktop player checks hashes sequentially on open and reads byte ranges during playback. Image and media permissions are scoped to the deck session.

Supported extensions are png, jpg, webp, avif, gif, bmp, mp4, webm, mov, ogv, mp3, m4a, aac, wav, oga, weba, flac and opus. Codec availability depends on the system.

## 3. Desktop reader limits

- Regular v2 packages have no fixed size cap for audio, video or the package as a whole. Available space, filesystem and ZIP implementation limits apply. Opening and saving require reading referenced media.
- HTML is limited to 16 MiB excluding separate media. The manifest and cover are limited to 1 MiB each. Allow up to 128 MiB per image and 2,000 media entries.
- Ordinary ZIP imports allow up to 4 GiB both on disk and expanded, 2,000 entries, a 100-fold expansion and 64 MiB of non-media content. Standalone HTML input is limited to 256 MiB and must meet the HTML limit after extraction of recognized media.
- The writer defaults to v1 when no separate media remain. Password protection uses `hppt-encrypted/1` with a 16 MiB limit on HTML including inline media. Oversized encrypted exports fail without silently creating a plaintext package.
