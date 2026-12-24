# Tern Queue: on-call runbook

Tern Queue is the job queue used by the billing, search and media teams. This runbook tells the on-call engineer what
to do for each alert. Times are in UTC.

## 1. Severity levels

SEV1 means that jobs are being lost, or that no jobs are being processed at all. SEV2 means that jobs are delayed by
more than 15 minutes. SEV3 covers everything else. The on-call engineer must acknowledge a SEV1 within 5 minutes and a
SEV2 within 20 minutes. A SEV3 can wait until the next working day.

For a SEV1, open an incident channel, page the secondary engineer and post an update every 30 minutes. For a SEV2, post
an update every 60 minutes. Only the incident commander may declare an incident closed.

## 2. Architecture

The service runs in three regions: Dublin, Ohio and Singapore. Dublin is the primary. Each region has 5 broker nodes and
keeps 3 copies of every job. A region stays writable as long as 3 of its 5 brokers are healthy. Workers pull jobs over
port 7411. The admin console listens on port 7480 and is reachable only over the VPN.

A job payload may be at most 256 KB. Larger payloads are rejected with error code TQ-413. Finished jobs are kept for 7
days, and failed jobs are kept for 30 days.

## 3. Alert: queue depth high

This alert fires when more than 50,000 jobs are waiting. First check the worker count on the dashboard. If fewer than 40
workers are running, scale the pool to 80 with `ternctl scale --workers 80`. If the worker count is normal, look for a
single noisy tenant and apply a rate limit with `ternctl throttle`. Never purge the queue to clear this alert. Purged
jobs cannot be recovered.

The billing tenant must not be throttled. If billing is the noisy tenant, call the billing lead instead.

## 4. Alert: broker down

One broker down is a SEV3, because the region is still writable. Two brokers down is a SEV2. Three or more down is a
SEV1, because the region stops accepting writes. Restart a broker with `ternctl broker restart`, one at a time, and wait
for the copy count to return to 3 before you restart the next one. Restarting two brokers together can lose jobs.

If a broker fails to restart twice, replace it. A replacement takes about 25 minutes to sync.

## 5. Failover

Failover moves the primary from Dublin to Ohio. Singapore is read-only and can never become the primary. Failover needs
approval from the incident commander, and it takes about 4 minutes. During that time writes are refused and clients
retry on their own. Fail back only after the original region has been healthy for 24 hours.

## 6. Deploys

Deploys are allowed from Monday to Thursday between 08:00 and 16:00. A deploy goes to Singapore first, then Ohio, then
Dublin, with a wait of 45 minutes between regions. Roll back when the error rate goes above 2 percent for 5 minutes. An
emergency fix for a SEV1 may ship at any time, with a second engineer reviewing it.

## 7. Access

New on-call engineers get read access on their first day. Write access requires two shadow shifts and approval from the
platform lead. Credentials rotate every 90 days. Break-glass credentials are stored in the vault, and using them pages
the security team automatically.
