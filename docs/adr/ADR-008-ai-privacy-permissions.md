# ADR-008: AI Privacy and Permissions

**Status:** Accepted (Milestone 01; Implementation in M08)

## Context
6DAiNAS Cloud differentiates itself through integrated Personal and Business AI assistance over sensitive user and organizational files.

## Decision
1. Default to local **Ollama** inference; external LLM providers (OpenAI, Anthropic, Gemini) are disabled unless explicitly configured and opted in.
2. Vector retrieval (`pgvector`) must carry document owner & ACL metadata so queries strictly filter by the caller's authorized permissions.
3. Any state-mutating tool invocation (delete, move, share, external send) must require explicit human confirmation before execution.
