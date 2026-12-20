# Deployment and internal queue dashboard

Set `OPERATOR_TOKEN` to a strong secret on the API and on trusted server-side callers. All video mutations require `Authorization: Bearer <OPERATOR_TOKEN>`; GET requests and progress events remain public. Never embed this token in browser JavaScript, URLs, or frontend environment variables exposed to the browser.

For rotation, deploy the new `OPERATOR_TOKEN` and temporarily set `OPERATOR_TOKEN_PREVIOUS` to the old token on every API instance; update trusted callers, then remove the previous token from every instance. If the current token is absent, all write requests are rejected even if a previous token is configured. Store both secrets in the environment secret manager and never log them.

Set `S3_ENDPOINT` to the S3 API endpoint reachable from the API container, and `S3_PUBLIC_ENDPOINT` to the externally reachable S3 API origin (not its administrative console). For a public deployment, use a public HTTPS origin rather than localhost. The public origin must route both playlists and segments and allow the frontend origin through its CORS policy. The included Compose configuration binds ports to loopback, uses development credentials and is only for local development; set `S3_PUBLIC_ENDPOINT` explicitly when deploying. The S3 initialization container creates the bucket configured by `S3_BUCKET` (default `video-transcoding`) and enables anonymous download only under `videos/output/` for HLS segments; source uploads remain private.

The queue dashboard is disabled unless `ENABLE_QUEUE_DASHBOARD=true`. Set separate, strong `DASHBOARD_USER` and `DASHBOARD_PASSWORD` credentials to enable browser authentication; if either is absent access is denied. The dashboard, its assets, and API require HTTP Basic authentication. The dashboard is read-only; mutation requests are rejected. Browser credentials must be distinct from `OPERATOR_TOKEN`, which stays server-side. Basic authentication sends credentials on every request, so terminate HTTPS at a trusted reverse proxy and restrict access to an internal network or VPN. Protect the proxy-to-API connection and do not expose the dashboard directly around the proxy. The proxy must preserve `/admin/queues`, forward all methods and query strings, and pass the Authorization header through.

After deployment, verify that an unauthenticated request to both `/admin/queues` and `/admin/queues/api/queues` is rejected, that an authorized operator can load the dashboard and its assets over HTTPS, and that a playlist and its relative segments load from `S3_PUBLIC_ENDPOINT` in a browser.

## Existing databases and migrations

Back up the database and inspect its schema before deployment. A new empty database can use `bunx prisma migrate deploy`. A database created previously with `prisma db push` has tables but may have no Prisma migration history: do not run deploy blindly. Confirm that its `videos` table is compatible with the initial migration and has integer IDs, then baseline only the initial migration with `bunx prisma migrate resolve --applied 20260920191159_init` and run `bunx prisma migrate deploy`. This does not mark later migrations as applied. Test the procedure against a restored copy first.

The alignment migration preserves existing integer IDs and sequences. If the legacy table has text IDs containing UUIDs or other nonnumeric values, it stops instead of remapping or deleting records. Such databases require a separately planned data migration that preserves all references; do not mark the alignment migration applied as a workaround.
# Offline recovery of failed legacy videos

Legacy jobs have no fencing token. For each affected deployment, schedule a maintenance window and stop **all** API instances, dispatchers, legacy and current workers, producers and automated restarts. Ensure no other system can add or retry jobs during the entire operation. Back up the database and storage first.

Drain or remove every job from both `transcode.jobs` and `delete.jobs`, including retained failed and completed jobs, using the operator's queue maintenance tooling. The command below refuses to run while any active, waiting, paused, delayed, prioritized, waiting-children, failed or completed jobs remain or counts are unavailable. Do not replay archived legacy jobs afterwards. Queue inspection cannot prove that a disconnected old process will not return: maintaining the shutdown and preventing restarts is an essential operator responsibility.

From `apps/api`, with the correct environment configured, run `bun src/maintenance/delete-legacy.ts <video-id> --all-producers-and-workers-stopped`. Only a failed video without a dispatch is eligible. Storage cleanup precedes deletion of the database row; if cleanup fails or the process stops, keep the maintenance window in force and retry. Once complete, deploy only fenced workers before restoring producers. Never run this command against a live system.

