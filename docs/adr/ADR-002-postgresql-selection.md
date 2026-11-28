# ADR-002: PostgreSQL Selection

**Status:** Accepted (Milestone 01)

## Context
6DAiNAS Cloud requires relational integrity for multi-server connections, user preferences, workspaces, RBAC, audit trails, and later vector embeddings for permission-aware AI search.

## Decision
Standardize on **PostgreSQL** (with `pgvector` planned for M08) as the sole application database. Do not introduce MongoDB, Kubernetes, or secondary document engines without a new ADR.

## Consequences
- Transactional ACID guarantees for sessions, tenancy, and future permissions.
- Single relational + vector engine simplifies self-hosted backups and Docker Compose deployment.
