# quyetvo-tailscale

Independent Microsoft Rewards automation through the approved Raspberry Pi Tailscale Exit Node. `quyetvo` and `voquyet` retain their own SOCKS5 transport and state. This repository shares neither their account credentials nor their state branch.

The existing [network diagnostics run 46553757684](https://github.com/XuanQuyet1094/quyetvo-tailscale/actions/runs/46553757684) verified 30 minutes of Pi routing. All network and Rewards jobs remain in `.github/workflows/network-diagnostics.yml`, the workflow identity already approved for Tailscale OIDC. The worker verifies that its own runner selects the Pi, routes via `tailscale0`, changes its public IPv4 to Vietnam, and can reach Rewards/Bing before reserving a private daily attempt. Each matrix worker runs one account, with `max-parallel: 1`. Node.js 24 on Ubuntu 24.04 runs the pinned private bot revision `7a1d333ada11dd87acb06a03a0262e1f974d1faa`. Verify that SHA exists in your selected source repository before enabling. The Exit Node is the runner's network path; account proxy variables are disabled.

The scheduled slots are 01:17 (morning), 11:37 (retry), and 15:17 (reconcile) Vietnam time. GitHub may start schedules late; the original Vietnam date and remaining daily budget are checked before work. State claims and report delivery use SHA leases. The session report includes six account blocks and is split into text messages when needed. Ambiguous Telegram deliveries are held for review to prevent duplicates. Manual `test` runs Daily Set for account 1 only; select `network_only` to keep the existing short or extended network checks.

## Configure before enabling Rewards

Create a **separate private repository** for this group's state, with a `rewards-state` branch. Set these repository secrets on `quyetvo-tailscale`:

- Existing `TS_OIDC_CLIENT_ID`, `TS_OIDC_AUDIENCE`, `TS_PI_IP` (the Pi's Tailscale address, currently `100.79.188.22`). The OIDC trust policy must continue to authorize `.github/workflows/network-diagnostics.yml` and `tag:ci-network-test`.
- `REWARDS_PRIVATE_REPO`: the new private state repository in `owner/repo` form. Do not point it at either SOCKS5 group's state repository or at the source repository.
- `REWARDS_STATE_TOKEN`: token with read/write Contents access to that private state repository and its `rewards-state` branch.
- `REWARDS_SOURCE_REPO`: your private bot source in `owner/repo` form, containing the pinned revision above. `PRIVATE_REPO_TOKEN`: read Contents access to that source repository.
- `ACCOUNT_1_EMAIL`, `ACCOUNT_1_PASSWORD` or `ACCOUNT_1_TOTP_SECRET`, and optionally `ACCOUNT_1_RECOVERY_EMAIL`. Repeat through account 6 for a full scheduled session. Use accounts assigned exclusively to this group.
- `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`: this repository's reporting destination.

The preflight checks private source access, private state write access, and Telegram configuration before claiming an account. A missing account secret stops that worker; the summary reports absent receipts. Do not store credentials or state in this public repository.

Start with a manually dispatched `network_only` / `health` run after changes, then a `test` run for account 1. Once the account and summary behavior are verified and all six account secrets exist, set repository variable `REWARDS_ENABLED=true` to enable the three scheduled slots. Scheduled network-only health checks are suppressed when Rewards is enabled. Leave `REWARDS_ENABLED` unset until the state repository, source revision, and secrets are ready.

Local static check: `node --test .github/scripts/*.test.cjs`. This cannot prove a live Pi route, source access, or Microsoft account outcome.
