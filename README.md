# Distributed Job Scheduler

A production-grade, self-hosted job scheduling platform built with **Node.js**, **TypeScript**, **Express**, **PostgreSQL** (raw SQL), **Redis**, **Socket.io**, and a **React** dashboard.

## Features

| Area | What's included |
|---|---|
| **Auth** | JWT login + registration. Each signup provisions an isolated Organization, User, and default Project with an API key. |
| **API Keys** | Project-scoped `sk_...` tokens for programmatic job ingestion from external services — no user session required. |
| **Projects** | Multiple projects per organization. Create, list, and manage via the dashboard or REST API. |
| **Queues** | Per-project queues with configurable max concurrency and pause/resume control. |
| **Jobs** | Enqueue jobs with `webhookUrl`, `payload`, optional `runAt` (scheduled), `idempotencyKey`, `dependsOn`, and `batchId`. |
| **Worker** | Poll-based executor using `SELECT ... FOR UPDATE SKIP LOCKED` for atomic claim. Configurable concurrency, exponential backoff, and dead-letter handling. |
| **Scheduler** | Tick-based service that promotes `scheduled` jobs to `queued` when `run_at` is reached. |
| **Real-time** | Socket.io pushes live job-state events to the dashboard. |
| **Security** | Full IDOR protection — every resource access is scoped to the authenticated org or project. Rate limiting via Redis token bucket. |
| **Metrics** | Throughput, failure rate, and queue-depth trend charts on the dashboard. |

---

## Quick Start

### Local Dev (hot-reload)

```bash
cp .env.example .env
npm install
docker compose up --wait -d postgres redis
npm run db:migrate
npm run db:seed
npm run dev
```

| Service | URL |
|---|---|
| Dashboard | http://localhost:5173 |
| API | http://localhost:4000 |
| Seed credentials | `admin@example.com` / `password123` |

### One-Command Docker

```bash
docker compose up --build
```

Starts PostgreSQL, Redis, API, worker, scheduler, and the Vite-built frontend. The API container runs migrations and seed data automatically before accepting requests.

---

## API Authentication

All API routes require an `Authorization` header. Two token types are supported:

### User JWT (dashboard session)
```
Authorization: Bearer <jwt>
```
Obtained from `POST /auth/login` or `POST /auth/register`. Scoped to the entire **organization**.

### API Key (programmatic ingestion)
```
Authorization: Bearer sk_<hex>
```
Generated on project creation. Strictly scoped to a single **project** — no cross-project access is possible. External services can omit `projectId` from the request body; it is inferred automatically from the key.

```bash
# Enqueue a job from an external service
curl -X POST http://localhost:4000/jobs \
  -H "Authorization: Bearer sk_your_api_key" \
  -H "Content-Type: application/json" \
  -d '{
    "queueId": "<queue-id>",
    "name": "send-email",
    "webhookUrl": "https://your-service.com/hooks/jobs",
    "payload": { "to": "user@example.com" }
  }'
```

---

## Tests

Requires PostgreSQL and Redis to be running.

```bash
docker compose up --wait -d postgres redis
npm run db:migrate
npm test
```

Focused runs:

```bash
npm run test:unit
npm run test:integration
```

Key test files:

| File | Coverage |
|---|---|
| `tests/concurrency/atomic-claim.test.ts` | Five concurrent workers race for one job; asserts exactly one execution row |
| `tests/integration/idor.test.ts` | All 9 IDOR findings: cross-org access rejected on every endpoint |
| `tests/integration/api_key.test.ts` | Programmatic ingestion; cross-project isolation; invalid key rejection |
| `tests/integration/auth.test.ts` | Registration, duplicate email, JWT expiry |
| `tests/integration/requirements.test.ts` | Core job lifecycle, idempotency, scheduling, retries, dead-lettering |

---

## Project Layout

```text
api/         Express application — routes, middleware, auth, WebSocket bridge
worker/      Poller, executor, heartbeat, stale-worker recovery, graceful shutdown
scheduler/   Cron tick service promoting scheduled jobs
frontend/    React dashboard (Vite, React Query, Socket.io, Recharts)
db/          Raw SQL migrations and seed script (no ORM)
tests/       Unit, integration, and concurrency test suites (Vitest)
docs/        ER diagram, architecture notes, API reference, design decisions
```

---

## Environment Variables

Copy `.env.example` to `.env` and fill in the values.

```
DATABASE_URL        postgres://... connection string
REDIS_URL           redis://... connection string
JWT_SECRET          Long random string for signing tokens
PORT                API server port (default: 4000)
WORKER_CONCURRENCY  Max parallel jobs per worker (default: 5)
```

---

## Reliability Properties

- **Atomic claims** — `SELECT ... FOR UPDATE SKIP LOCKED` prevents double-processing under concurrent workers
- **Advisory locks** — PostgreSQL advisory transaction locks enforce queue concurrency limits
- **Idempotency** — Duplicate submissions with the same `idempotencyKey` are deduplicated at the DB level
- **Stale recovery** — Workers that crash mid-job are detected via heartbeat; orphaned jobs are requeued
- **Retry backoff** — Fixed, linear, and exponential strategies configurable per queue
- **Dead-letter queue** — Jobs exceeding `max_attempts` are moved to `dead_lettered` and can be manually retried
- **Hot indexes** — Covering indexes on `(queue_id, status, run_at)` for the claim hot path
