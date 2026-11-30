---
name: i18n-sync
description: Add or change site strings, updating en and ja together with a consistent tone. Use for "change the wording", "translate this", "fix the Japanese version" (文言を変えて / 翻訳して / 日本語版を直して).
---

# Adding or changing strings (en / ja)

1. Put strings only in `src/i18n/en.ts` and `ja.ts`. Do not hard-code them in components.
2. Write English (`en`) first, then write `ja` with the same keys, following the type (`UiKey`). A change to only one side is stopped by `tests/i18n.test.ts` and the PostToolUse hook.
3. Tone:
   - en: short declarative sentences. Imperative only for CTAs. No hype (do not use words like "revolutionary").
   - ja: polite です・ます style. Put a half-width space between Latin/digits and Japanese (for example `FLOP の devnet`). Prefer plain Japanese over katakana loanwords (keep "アイデンティティ" as is, but write `faucet`, not "フォーセット").
4. Match facts (dates, amounts, FLOP announcements) to the sources and confirmation dates in `docs/flop/`, and add a date to anything that changes often.
5. Do not remove the notices that this is an independent tool by kiyocrypt and not affiliated with FLOP Labs, or the one-sentence disclosure of interest. The site name is FLOP AI Chat (unofficial). Do not add words that suggest it is official (such as "official"). Do not promote a specific operator.
6. Strings used by client JS must have key names that pass the `clientStrings()` filter (`id.` / `acct.` / `chat.` / `faucet.` / `net.` / `copied`).
7. Polish before finalising: run the Japanese through the polishing skill `yomiyasu` (https://github.com/nanaism/yomiyasu; where it is not installed, use an equivalent procedure: read it as a first-time reader, remove personification, word-for-word translation and needless commas, and keep every fact at the same strength). Then review the English for naturalness (contractions, plain wording, same facts at the same strength). Re-read both after polishing to check that nothing was added or dropped. The PostToolUse hook only reminds you; it cannot tell whether this was done.
8. Finish by running `./scripts/verify.sh --fast`.
