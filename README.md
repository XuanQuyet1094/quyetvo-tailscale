# quyetvo-tailscale

Independent Raspberry Pi network health monitoring. This repository does not sign in to Microsoft accounts or automate Microsoft Rewards.

The trusted workflow is `.github/workflows/network-diagnostics.yml`. Select `health` for a short manual check, or `extended` for the original 5/30/60-minute diagnostics. The original 30-minute run [46553757684](https://github.com/XuanQuyet1094/quyetvo-tailscale/actions/runs/46553757684) passed. Short checks use the same workflow identity because the Tailscale OIDC trust credential rejected a new workflow path with HTTP 403 in run [46579214837](https://github.com/XuanQuyet1094/quyetvo-tailscale/actions/runs/46579214837).

The health job runs on Ubuntu 24.04 and Node.js 24. Its scheduled slots are 01:17, 11:37, and 15:17 Vietnam time. The shared concurrency group queues overlapping runs. It joins Tailscale, verifies Pi reachability (including relay transport), selects the exit node, checks the internet route and HTTPS, restores routing, and sends one plain-text session report. Reports over Telegram's text limit are split into numbered text messages. Workflow runs are the session audit record; no account or Rewards state is shared with `quyetvo` or `voquyet`.

This repository requires its existing `TS_OIDC_CLIENT_ID`, `TS_OIDC_AUDIENCE`, and `TS_PI_IP` secrets. Configure `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` secrets in this repository for notifications. The health check can be manually dispatched without Telegram. Set repository variable `PI_SESSION_ENABLED=true` only after a successful manual health run and notification setup; scheduled checks are gated while the variable is absent. GitHub schedules can start late.
