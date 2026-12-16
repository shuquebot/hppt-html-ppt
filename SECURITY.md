English | [简体中文](SECURITY.zh-CN.md)

# Security and privacy

## Report privately

Use [Report a vulnerability](https://github.com/shuquebot/hppt-html-ppt/security/advisories/new). Please keep sensitive reports out of issues, discussions and pull requests. Include the commit or version, platform, expected behavior, observed impact and minimal steps using synthetic data. Remove tokens, pairing URLs, paths, recordings and client decks. Maintainers will coordinate a fix and disclosure with you in the private advisory.

During preview, fixes target the latest code on `main`. Older snapshots have no separate maintenance branch.

## Before a presentation

- HTML decks run JavaScript. Present only files from sources you trust. The desktop player uses a sandboxed frame and a restrictive resource policy. A checksum detects changed bytes, without proving who wrote the deck. A plain browser opens HTML under its own rules.
- The library remembers local file paths and preferences. Use sample content when sharing screenshots. Inspect the terms of any AI assistant before sending it a deck.
- Audio device discovery and testing may request microphone access. The player supplies live input to an eligible deck only with permission for that presentation. Review the selected input before starting.
- The optional phone remote uses local HTTP and WebSocket **without transport encryption**. Use a private network. Paired phones can see notes and send commands. Keep QR codes and PINs off the audience display. Choose **Stop remote** or end the presentation to revoke access.
