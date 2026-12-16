English | [简体中文](CONTRIBUTING.zh-CN.md)

# Contributing to HPPT

## Start with a real talk

Where did the player get in the way? [Report a bug or suggest a feature](https://github.com/shuquebot/hppt-html-ppt/issues/new/choose) in English or Simplified Chinese. Include your operating system, display layout and a small deck with invented content. Remove speaker notes, pairing links, passwords, personal paths and recordings. For a security problem, [report privately](SECURITY.md).

## Make a change

1. Check for an existing issue. Discuss changes to the deck protocol, file format or permissions before implementation.
2. Fork the repository, create a branch from `main` and follow the [setup instructions](README.md#run-from-source).
3. Keep the change focused. Add a regression test or [small test deck](conformance/README.md) and run the [relevant checks](docs/TESTING.md).
4. Write code comments and commit messages in English. Keep English and Simplified Chinese documents in sync. English is normative for the protocol. Put interface strings in both translations in `packages/ui/src/i18n/`. Read the [design guide](docs/design/design-language.md) for UI changes.
5. Sign off each commit with `git commit -s` to certify the [Developer Certificate of Origin](https://developercertificate.org/). Only submit work you have the right to share under the project license. Include source links, copyright and license terms for any new dependencies and assets. Your own contributions are licensed under [MIT](LICENSE).

## Review and merge

Open a pull request against `main`. Describe the user-visible change, the tests you ran and any hardware you could not test. For UI work include a screenshot with fictitious content. The code owner reviews community submissions and may ask for changes. A solo maintainer can merge their own pull request after CI. Keep discussion in the pull request. CI must pass and conversations must be resolved before squash merge. External contributors never need write access. See our [community guidelines](CODE_OF_CONDUCT.md).
