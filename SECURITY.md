# Security policy

## Reporting a vulnerability

Report it privately through GitHub's **private vulnerability reporting**: on the repository page, open the "Security" tab and choose "Report a vulnerability" (https://github.com/43z708/flop-ai-chat/security/advisories/new).

Do not open a public issue or pull request for a vulnerability, and do not post details in comments or elsewhere before a fix is available. A fix that needs a code change goes through the private report first.

What helps: the affected page or file, steps to reproduce, the browser, and the impact you think it has. **Never include a real secret key (seed) in a report.** Use a throwaway key made for the test.

I (the author, kiyocrypt) will acknowledge a report. I cannot promise a response time or a fix date: this is a personal open-source project maintained by one person.

## In scope

- The code in this repository and the site served at `https://flop.kiyo-tech.com`.
- Anything that could expose, leak, or weaken the handling of the secret key: storage, encryption, logging, network requests, key derivation, the login and backup flow.
- Cross-site scripting, a weakened Content-Security-Policy, or anything that lets other code run in the site's origin.
- Ways to make the site sign something the user did not intend.
- A mismatch between the published source and the files served from `flop.kiyo-tech.com`.
- Supply-chain issues in this repository: dependencies, lockfile, CI workflows, build and deploy configuration.

## Out of scope

- Problems in FLOP itself (the network, faucet, gateway, miners, SDK). Report those to FLOP through their own channels. This project is not affiliated with FLOP Labs and cannot act on them.
- Problems in third-party services the site calls (listed in [docs/security-model.md](docs/security-model.md)).
- Attacks that need the user's device or browser to be already compromised: malware, a malicious browser extension, a user pasting their seed into another site or tool. See "Threats and non-goals" in the security model.
- Reports that only say a header or setting is missing without a concrete impact, automated scanner output without analysis, and social-engineering or denial-of-service tests against the site or its hosting.
- The test network's own limits (faucet caps, gateway credit limits, rate limits). They are set by FLOP.

## What this project will never do

- Ask for your secret key or seed phrase anywhere except the login dialog on `https://flop.kiyo-tech.com`. Not in DMs, comments, forms, emails, or on any other domain.
- Offer support over DM. If someone messages you "from this project" offering help, a refund, or a "verification" of your key, it is a scam.
- Offer, sell, or promise a token, airdrop, or reward. There is none.
- Use any other domain as this project's site. The only address of this project is `https://flop.kiyo-tech.com` (the canonical address).

If you see a site, account, or message that claims to be this project and does any of the above, report it through the private report link above, or as a report of abusive content to GitHub if it is on GitHub.
