English | [简体中文](README.zh-CN.md)

# HPPT · Offline HTML presentation player

HPPT plays interactive HTML slides on **macOS and Windows**. Put a live 3D model, animated chart or a sequence of reveals in one HTML file. The audience sees the presentation while you see your notes, the next step and a timer. Use a keyboard, a clicker or a phone on the same local network.

**Official website · [www.hppt.dev](https://www.hppt.dev)** · [Authoring skill](skill/hppt/SKILL.md) · [Deck protocol](spec/hppt-v1.md) · [Report a bug](https://github.com/shuquebot/hppt-html-ppt/issues/new/choose) · [MIT](LICENSE)

[![Download for macOS Universal](docs/images/download-macos.svg)](https://github.com/shuquebot/hppt-html-ppt/releases/latest/download/HPPT-macOS-Universal.dmg) [![Download for Windows x64](docs/images/download-windows.svg)](https://github.com/shuquebot/hppt-html-ppt/releases/latest/download/HPPT-Windows-x64-Setup.exe)

The signed and notarized Mac build supports Apple silicon and Intel. The Windows build is unsigned and may show an unknown publisher warning. [Check the SHA-256 digest](https://github.com/shuquebot/hppt-html-ppt/releases/latest) before installing.

![HPPT rehearsal view showing a rotating planet, next step, private notes and the step filmstrip](docs/images/presenter-en.jpg)

## Why we built HPPT

A browser makes a good stage for an interactive talk. It leaves the speaker to figure out the second display, the notes and what happens when they press Next halfway through an animation. An AI assistant might produce a beautiful deck with completely different controls every time.

We wanted a file that could travel from a laptop to a conference room without an account or a hosted service. HPPT gives the player and the slide author a shared language for steps. We publish the player, protocol, runtime and test decks together so anyone can write a compatible deck, build another player or improve the format.

## Try it

**In a browser** — Download the [single-file starter deck](https://raw.githubusercontent.com/shuquebot/hppt-html-ppt/main/skill/hppt/assets/template.html) and open the saved HTML file locally. Use the arrow keys to step through it. You can also [download the source ZIP](https://github.com/shuquebot/hppt-html-ppt/archive/refs/heads/main.zip) and open `runtime/example.html` beside its script.

**In the desktop player** — Install HPPT or [build it locally](#run-from-source), then choose **Try the 3D demo**. Drag the planet, step through the lighting changes and jump back using the filmstrip. With a second display connected, choose the audience screen before you start. On one display press **X** to rehearse.

| During a talk | Controls |
|---|---|
| Advance one step, including a reveal | Right arrow or Space |
| Return to the previous step | Left arrow. Compatible decks replay the entrance unless you move through steps rapidly. |
| Replay the current step | Press R or click Replay in the presenter controls. |
| Start a blocked video | HPPT retries automatically by default. If prompted, press Space or select Play video on the presenter screen or paired phone. |
| Improve 3D performance on high-density displays | Enable “Prefer smoother 3D” in Advanced settings before presenting. This lowers the rendering resolution of compatible canvases. |
| Zoom the slide | Press + or −, or use the zoom controls. Click the percentage to reset to 100%. Drag a magnified fixed canvas to pan. |
| Jump to a step | Type its number and press Enter |
| Switch to another speaker’s deck | S, then choose and confirm a deck |
| Blank the audience display | B for black, W for white |
| Pair a phone | Phone remote → scan the QR code → enter the four digits |
| End the show | Esc after closing any open panel |

The phone remote is optional. Use a trusted network. It sends speaker notes and commands over local HTTP and WebSocket. Closing the panel keeps the connection alive. **Stop remote** ends it. See [security and privacy](SECURITY.md).

## Editing and packaging

Right-click a deck in the library to edit it. Select text in the preview, replace an image, video or audio track, or change the background and music for one slide or the whole deck. Undo, redo, save and save as are available. Script-generated content, canvas graphics and 3D scenes still require source edits.

The first save of an HTML or ZIP import creates a `.hppt` file and keeps the original. Images, video and audio can live inside the package as separate assets. Share one file. [hppt/2 packages](spec/hppt-v2.md) with separate media require HPPT 0.2.0 or later. Password-protected exports use the previous format with a 16 MiB limit on HTML including embedded media.

## Make an HTML deck

Open **Skill help** to copy instructions into your AI assistant, or use the [HPPT skill](skill/hppt/) and [starter HTML](skill/hppt/assets/template.html). Use `index.html` at the root, local styles in `css/`, scripts in `js/` and separate media in `assets/`. Link files with static relative paths and open the project ZIP in HPPT. The player tries to recognize existing HTML slides. For reliable navigation, declare the steps with [window.hppt](spec/hppt-v1.md) and implement `goto(index)` so a jump works in either direction.

Validate the project folder using Python 3.9 or later. Reserve `pack.py` for legacy `hppt/1` exports as it encodes media as Base64.

```sh
python3 skill/hppt/scripts/check.py talk/
```

The player accepts HTML, supported ZIP folders and plain or password-protected `.hppt` packages. It cannot open PowerPoint `.ppt` or `.pptx` files directly. An AI service is not required to play a deck.

## Run from source

Install Node.js 22.12+ or a newer supported LTS, stable Rust and the [Tauri 2 prerequisites](https://v2.tauri.app/start/prerequisites/). Windows needs the MSVC C++ build tools and WebView2. On macOS install the Xcode command line tools.

```sh
git clone https://github.com/shuquebot/hppt-html-ppt.git
cd hppt-html-ppt
npm ci
npm run dev
```

Run `npm run build` for a local bundle. CI debug artifacts are for testing. Windows display scaling, device selection and live projection still need feedback from real setups. See the [platform checklist](docs/TESTING.md).

## Get involved

[Ask a question](https://github.com/shuquebot/hppt-html-ppt/discussions), [open an issue](https://github.com/shuquebot/hppt-html-ppt/issues/new/choose) with a small example, suggest a feature or [send a pull request](CONTRIBUTING.md). Player authors can use the [18 conformance decks](conformance/README.md). The v1 protocol is a draft. Report security issues [privately](SECURITY.md).

## License

The HPPT code, reference runtime, original examples and specification are available under the [MIT License](LICENSE). Dependencies keep their own terms. See [third-party notices](THIRD_PARTY.md).
