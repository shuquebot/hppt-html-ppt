English | [简体中文](THIRD_PARTY.zh-CN.md)

# Third-party notices

## Scope of the MIT license

[LICENSE](LICENSE) covers HPPT’s own code, documentation, protocol, skill, examples and original artwork. The HPPT application icon and wordmark come from the project. The planet and sky textures in the built-in example were generated procedurally. The app uses system fonts. No font files are distributed. Keep the MIT notice in copies of the runtime, including when it is embedded in an HTML file. Authors retain the rights to their own slides.

## Dependencies

The release installers include `HPPT-NOTICES.txt` with license texts and versioned source links. The lockfiles identify third-party code fetched during a build. Run the following command with Python 3 and Cargo to produce a versioned inventory, including declared licenses and source links for build tools and all platforms.

```sh
python3 scripts/licenses.py
```

- [JavaScript dependencies](package-lock.json) include React (MIT), FormatJS and Tauri APIs. The development toolchain includes caniuse-lite data under CC BY 4.0.
- [Rust dependencies](apps/desktop/src-tauri/Cargo.lock) include Tauri, WebView bindings and ZIP handling. Some dependencies have multiple license terms. The unmodified MPL-2.0 crates include [cssparser](https://crates.io/crates/cssparser), [cssparser-macros](https://crates.io/crates/cssparser-macros), [selectors](https://crates.io/crates/selectors), [dtoa-short](https://crates.io/crates/dtoa-short) and [option-ext](https://crates.io/crates/option-ext). The inventory links to the sources of each locked version.
- Before redistributing a binary, review the actual target and feature set. Include applicable copyright, license and NOTICE texts and make covered sources available as required. Registry metadata helps locate the originals and does not replace these obligations. See the [MPL FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/).
