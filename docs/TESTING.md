English | [简体中文](TESTING.zh-CN.md)

# Testing HPPT

## Automated checks

From a clean checkout with the [build prerequisites](../README.md#run-from-source), Python 3.9+, rustfmt and Clippy installed, run the commands below. On Windows use `py -3` if `python3` is unavailable.

```sh
npm ci
npm run typecheck
npm run check:docs
python3 skill/hppt/scripts/test_scripts.py
cd apps/desktop/src-tauri
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
```

CI builds a debug NSIS installer on Windows and checks that the application starts and a second launch hands off to the first process. A separate macOS workflow runs on demand. A successful build cannot verify projection, sound or touch gestures.

## Before a binary release

Record the commit, OS version, screen scale and hardware for each run. Mark untested cases explicitly. Use only synthetic content. Use the [conformance suite](../conformance/README.md) for individual protocol behaviors.

| Exercise | Expected result |
|---|---|
| Install on a clean machine, open a path containing spaces and Chinese text, then open a second .hppt file | The running player receives the new file. File associations survive restart. |
| Rehearse on one screen, then use two displays at different scales, including one left of the primary | The audience sees the chosen display. Window size stays stable after repeated shows. Test maximized and windowed mode. |
| Swap and disconnect displays | Confirm the fallback and that notes are never projected. |
| Load HTML, ZIP and an encrypted package with both correct and wrong passwords | Content loads or gives a useful error. A failed deck switch leaves the active talk visible. |
| Connect headphones, run the speaker test, deny and then allow microphone input for one talk | Only the audience copy is heard. Verify permission resets on the next show. |
| Pair on trusted Wi-Fi, swipe, close the panel, then stop the remote | One deliberate swipe advances one step. Closing the panel keeps control. Stopping revokes it. |
| Use the installer and test uninstall on Windows, check signing and notarization on macOS | Record installer integrity, OS prompts and cleanup. |

For distribution, review [third-party terms](../THIRD_PARTY.md), include required notices and publish checksums for each signed binary. Do not promote CI debug artifacts as production installers.
