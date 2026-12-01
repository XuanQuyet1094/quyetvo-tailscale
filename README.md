# quyetvo-tailscale

Independent Raspberry Pi network health monitoring. This repository does not sign in to Microsoft accounts or automate Microsoft Rewards. The existing 30-minute diagnostic run is [46553757684](https://github.com/XuanQuyet1094/quyetvo-tailscale/actions/runs/46553757684); the short session workflow does not repeat that test.

## Session workflow

`.github/workflows/pi-session.yml` runs on Ubuntu 24.04 with Node.js 24. Scheduled slots are 01:17, 11:37 and 15:17 Vietnam time (GitHub cron uses UTC). A single concurrency group queues overlapping runs. The job joins the tailnet, checks the approved Pi exit node and its route, makes one HTTPS request, restores routing, then sends one plain-text session report. Long reports are split into numbered text messages. No state or credentials are shared with the two source repositories; the workflow run and its conclusion are the session audit record.

To enable scheduled sessions, configure this repository's own `TS_OIDC_CLIENT_ID`, `TS_OIDC_AUDIENCE` and `TS_PI_IP` secrets (the last is the Pi tailnet address), then authorize the **new workflow path** `.github/workflows/pi-session.yml` in the Tailscale OIDC trust credential policy. Configure independent `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` secrets to receive Telegram reports. Set repository variable `PI_SESSION_ENABLED=true` only after a manual run passes. GitHub Actions schedules may start later than the stated minute.

The first manual run, [46579214837](https://github.com/XuanQuyet1094/quyetvo-tailscale/actions/runs/46579214837), reached Node.js 24 but Tailscale returned `403 Unauthorized` during OIDC exchange. It did not test the Pi route. The Telegram secrets were absent, so the report step recorded a skipped notification. Update the trust policy before retrying; do not reuse another repository's state or tokens.
