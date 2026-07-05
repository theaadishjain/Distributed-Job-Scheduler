# API Reference

Base URL: `http://localhost:4000`

All endpoints except `/health`, `/auth/register`, and `/auth/login` require `Authorization: Bearer <token>`.

## Auth

### POST /auth/register
Creates a new organization and owner user. Returns a JWT token.
```json
{ "organizationName": "Acme Ops", "organizationSlug": "acme-ops", "email": "admin@example.com", "name": "Admin User", "password": "password123" }
```
Response `201`: `{ "token": "...", "user": { "id": "...", "organization_id": "...", "email": "...", "role": "owner" } }`

### POST /auth/login
```json
{ "email": "admin@example.com", "password": "password123" }
```
Response `200`: `{ "token": "..." }`

## Projects

### GET /projects
Returns all projects in your organization.

### POST /projects
```json
{ "name": "Fulfillment Platform" }
```
Response `201`: `{ "data": { "id": "...", "name": "..." } }`

## Queues

### GET /queues?projectId=<uuid>
Returns queues with live job counts (pending, active, completed, dead_lettered).

### POST /queues
```json
{ "projectId": "<uuid>", "name": "email-webhooks", "maxConcurrency": 3 }
```
Response `201`: `{ "data": { "id": "...", "name": "...", "paused": false, "max_concurrency": 3 } }`

### PATCH /queues/:id
Pause/resume a queue or update concurrency. Both fields optional.
```json
{ "paused": true, "maxConcurrency": 2 }
```
- When `paused: true`, `claimNextJob` returns null — no new jobs are started.
- When `paused: false`, claiming resumes immediately.

### GET /queues/:id/stats
Returns job counts by status plus throughput for the last hour.
```json
{ "data": { "pending": 5, "active": 2, "completed": 120, "failed": 3, "dead_lettered": 1, "total": 131, "completed_last_hour": 14 } }
```

### POST /queues/:id/claim
Atomically claim the next eligible job from this queue.
```json
{ "workerId": "worker-api-test" }
```
Returns `{ "data": <job> | null }`.

## Jobs

### GET /jobs
Filter by `queueId`, `status`, `createdAfter` (ISO8601), `createdBefore` (ISO8601). Paginate with `limit` (max 100) and `offset`.

`GET /jobs?queueId=<uuid>&status=queued&createdAfter=2026-01-01T00:00:00Z&limit=50&offset=0`

Response: `{ "data": [...jobs], "pagination": { "limit": 50, "offset": 0 } }`

### GET /jobs/:id
Returns a single job by ID (scoped to your organization).
Response `200`: `{ "data": { "id": "...", "status": "queued", ... } }`
Response `404`: `{ "error": "Not Found", "message": "Job not found" }`

### POST /jobs
```json
{
  "projectId": "<uuid>",
  "queueId": "<uuid>",
  "name": "Send welcome email",
  "webhookUrl": "https://example.com/jobs/welcome",
  "payload": { "userId": 123 },
  "runAt": "2026-01-01T10:00:00Z",
  "idempotencyKey": "welcome-123",
  "dependsOn": ["<parent-job-uuid>"]
}
```
- `payload` max 100KB (JSON serialized).
- `dependsOn` max 100 entries.
- Returns `201` on creation, `200` if `idempotencyKey` matched an existing job.

### POST /jobs/:id/retry
Moves a `dead_lettered` job back to `queued`. Returns the updated job.

### GET /jobs/:id/logs
Returns up to 200 most-recent log lines for this job.

## Batches

### POST /batches
Creates a batch and atomically inserts all jobs. Returns batch ID and job list.
```json
{
  "projectId": "<uuid>",
  "queueId": "<uuid>",
  "name": "Nightly emails",
  "jobs": [
    { "name": "Email 1", "webhookUrl": "https://example.com/hook", "payload": {} }
  ]
}
```

### GET /batches/:id?limit=2&offset=0
Returns batch with paginated job list and aggregate counts (completed, failed, active, total).

## Operations

### GET /workers
Returns all known workers with heartbeat info (last_seen_at, in_flight, status).

### GET /metrics
Returns global job status counts and per-minute completed-job throughput for the last hour.
```json
{
  "data": {
    "statusCounts": [{ "status": "queued", "count": 5 }],
    "throughput": [{ "bucket": "2026-07-04T15:00:00Z", "completed": 12 }]
  }
}
```

## WebSocket Live Updates

Connect to `ws://localhost:4000` using Socket.io. Listen for `scheduler:event`:
```js
socket.on("scheduler:event", (event) => {
  // { type: "job.updated", projectId, queueId, jobId, payload: { status }, occurredAt }
});
```
Event types: `job.updated`, `queue.updated`, `worker.updated`, `batch.updated`.
