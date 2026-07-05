# ER Diagram

```mermaid
erDiagram
  ORGANIZATIONS ||--o{ USERS : owns
  ORGANIZATIONS {
    uuid id PK
    text name
    text slug
    timestamptz created_at
    timestamptz updated_at
  }
  USERS {
    uuid id PK
    uuid organization_id FK
    text email
    text password_hash
    text name
    text role
    timestamptz created_at
    timestamptz updated_at
  }
  ORGANIZATIONS ||--o{ PROJECTS : owns
  PROJECTS {
    uuid id PK
    uuid organization_id FK
    text name
    timestamptz created_at
    timestamptz updated_at
  }
  PROJECTS ||--o{ RETRY_POLICIES : defines
  RETRY_POLICIES {
    uuid id PK
    uuid project_id FK
    text name
    int max_attempts
    text backoff_strategy
    int base_delay_seconds
    int max_delay_seconds
    timestamptz created_at
    timestamptz updated_at
  }
  PROJECTS ||--o{ QUEUES : contains
  RETRY_POLICIES ||--o{ QUEUES : default_for
  QUEUES {
    uuid id PK
    uuid project_id FK
    text name
    uuid retry_policy_id FK
    boolean paused
    int max_concurrency
    timestamptz created_at
    timestamptz updated_at
  }
  PROJECTS ||--o{ BATCHES : groups
  BATCHES {
    uuid id PK
    uuid project_id FK
    text name
    timestamptz created_at
  }
  QUEUES ||--o{ SCHEDULED_JOBS : templates
  SCHEDULED_JOBS {
    uuid id PK
    uuid queue_id FK
    text name
    text cron_expression
    text webhook_url
    jsonb payload
    boolean enabled
    timestamptz next_run_at
    timestamptz created_at
    timestamptz updated_at
  }
  QUEUES ||--o{ JOBS : receives
  BATCHES ||--o{ JOBS : groups
  SCHEDULED_JOBS ||--o{ JOBS : creates
  RETRY_POLICIES ||--o{ JOBS : controls
  JOBS {
    uuid id PK
    uuid project_id FK
    uuid queue_id FK
    uuid batch_id FK
    uuid scheduled_job_id FK
    uuid retry_policy_id FK
    uuid[] depends_on
    text idempotency_key
    text name
    text webhook_url
    jsonb payload
    text status
    int priority
    timestamptz run_at
    int attempts
    int max_attempts
    text claimed_by
    timestamptz claimed_at
    timestamptz started_at
    timestamptz completed_at
    timestamptz created_at
    timestamptz updated_at
  }
  JOBS ||--o{ JOB_EXECUTIONS : attempts
  QUEUES ||--o{ JOB_EXECUTIONS : records
  JOB_EXECUTIONS {
    uuid id PK
    uuid job_id FK
    uuid queue_id FK
    int attempt
    text status
    text worker_id
    text idempotency_key
    timestamptz started_at
    timestamptz finished_at
    text error_details
  }
  JOBS ||--o{ JOB_LOGS : records
  JOB_EXECUTIONS ||--o{ JOB_LOGS : records
  JOB_LOGS {
    bigserial id PK
    uuid job_id FK
    uuid execution_id FK
    text level
    text message
    timestamptz created_at
  }
  JOBS ||--o| DEAD_LETTER_QUEUE : dead_letters
  QUEUES ||--o{ DEAD_LETTER_QUEUE : holds
  DEAD_LETTER_QUEUE {
    uuid id PK
    uuid job_id FK
    uuid queue_id FK
    text reason
    timestamptz failed_at
  }
  JOBS ||--o{ JOB_DEPENDENCIES : child
  JOBS ||--o{ JOB_DEPENDENCIES : parent
  JOB_DEPENDENCIES {
    uuid job_id PK,FK
    uuid depends_on_job_id PK,FK
  }
  WORKERS ||--|| WORKER_HEARTBEATS : emits
  WORKERS {
    text id PK
    text hostname
    text version
    timestamptz started_at
  }
  WORKER_HEARTBEATS {
    text worker_id PK,FK
    text status
    int in_flight
    timestamptz last_seen_at
  }
```
