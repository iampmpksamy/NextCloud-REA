# AI Architecture — 6DAiNAS Cloud (Contract Foundation)

**Implementation Milestone:** M08 (`v0.8.0`) — **M01 Deliverable:** Architectural contracts & security boundaries (`packages/shared-types/src/ai.ts`, `/api/v1/ai/capabilities`).

## 1. Core Principles
- **Privacy-First Local AI:** Default inference and embeddings target user-hosted **Ollama** models (`OLLAMA_BASE_URL`), with explicit opt-in adapters for external providers (OpenAI, Anthropic, Gemini).
- **Zero Unauthorized Data Export:** No user files are sent to external LLMs unless the user explicitly enables an external provider and consents per workspace/scope.
- **Permission-Aware RAG (`pgvector`):** Document chunks indexed in PostgreSQL (`pgvector`) store `owner_id`, `acl_principals`, and `source_etag`. Every vector search enforces ACL pre-filtering at query time so User A can never retrieve User B's documents.
- **Approval-Gated Tool Execution:** Read-only assistant actions (search, summarize, cite) execute automatically within user permissions; any state-changing action (delete, move, share, send message/email) creates an `AiToolApprovalRequest` requiring explicit interactive confirmation.

## 2. M01 Typed Contract Interfaces
Defined in `packages/shared-types/src/ai.ts`:
- `AiProviderKind`: `'ollama' | 'openai' | 'anthropic' | 'gemini'`
- `AiCapabilityStatus`: `{ milestone: 'M08', enabled: false, supportedProviders: AiProviderKind[], approvalRequiredForWrites: true }`
- `AiDocumentChunkMetadata`: `{ documentId, remotePath, ownerUserId, allowedPrincipals, etag, chunkIndex }`
- `AiToolActionProposal`: `{ proposalId, toolName, riskLevel: 'read' | 'write' | 'destructive', summary, requiresApproval: true }`
