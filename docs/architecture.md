# Architecture

```mermaid
flowchart LR
  UI["React dashboard"] --> API["Express API"]
  API --> PG["PostgreSQL"]
  API --> Redis["Redis rate limit + pub/sub"]
  Worker["Worker processes"] --> PG
  Worker --> Webhooks["User webhook URLs"]
  Worker --> Redis
  Scheduler["Cron tick service"] --> PG
  PG --> Worker
  Redis --> API
  API --> Socket["Socket.io live updates"]
  Socket --> UI
```

Workers poll PostgreSQL with `FOR UPDATE SKIP LOCKED`, serialize queue-level concurrency with advisory transaction locks, and publish status changes to Redis. The API subscribes to Redis and forwards events over Socket.io to the dashboard.
