import { z } from 'zod';

export const AiProviderKindSchema = z.enum(['ollama', 'openai', 'anthropic', 'gemini']);
export type AiProviderKind = z.infer<typeof AiProviderKindSchema>;

export const AiCapabilityStatusSchema = z.object({
  milestone: z.literal('M08'),
  enabled: z.literal(false),
  localFirstDefault: z.literal('ollama'),
  supportedProviders: z.array(AiProviderKindSchema),
  permissionAwareRagRequired: z.literal(true),
  approvalRequiredForWrites: z.literal(true)
});
export type AiCapabilityStatus = z.infer<typeof AiCapabilityStatusSchema>;

export const AiDocumentChunkMetadataSchema = z.object({
  documentId: z.string(),
  remotePath: z.string(),
  ownerUserId: z.string(),
  allowedPrincipals: z.array(z.string()),
  etag: z.string(),
  chunkIndex: z.number().int().nonnegative()
});
export type AiDocumentChunkMetadata = z.infer<typeof AiDocumentChunkMetadataSchema>;

export const AiToolActionProposalSchema = z.object({
  proposalId: z.string(),
  toolName: z.string(),
  riskLevel: z.enum(['read', 'write', 'destructive']),
  summary: z.string(),
  requiresApproval: z.boolean()
});
export type AiToolActionProposal = z.infer<typeof AiToolActionProposalSchema>;
