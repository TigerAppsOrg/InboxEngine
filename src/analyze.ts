/** Stateless pipeline run for callers that bring their own email (API + MCP `analyze_email`). */
import { readableText, looksLikeHtml, resolveSender, extractLinks, extractMedia } from './core/index.ts';
import type { AttachmentRef, AttachmentServices } from './attachments/types.ts';
import { stripListservSessions } from './core/session-urls.ts';
import { classifyMessage } from './orgs/index.ts';
import { extractEvents } from './events/index.ts';
import { organizationPayload } from './queries.ts';
import { getOrganization } from './orgs/index.ts';

export type AnalyzeInput = {
  subject: string;
  body: string;
  sentAt: string;
  senderName?: string;
  senderEmail?: string;
  listserv?: string;
  attachments?: { url: string; type?: string }[];
};

export async function analyzeEmail(input: AnalyzeInput, options: { attachments?: AttachmentServices } = {}) {
  const sentAt = new Date(input.sentAt);
  if (!Number.isFinite(sentAt.getTime())) throw new Error('sent_at must be an ISO timestamp');
  const safeBody = stripListservSessions(input.body);
  const html = looksLikeHtml(safeBody) ? safeBody : null;
  const body = readableText(html ? '' : safeBody, html);
  const sender = resolveSender({ name: input.senderName, email: input.senderEmail, body, bodyHtml: html });
  const classification = classifyMessage({
    subject: stripListservSessions(input.subject),
    body,
    sender: sender.name,
    senderEmail: sender.email,
    listserv: input.listserv?.toUpperCase()
  });
  const extraction = await extractEvents({
    subject: stripListservSessions(input.subject),
    body,
    sentAt,
    links: html ? extractLinks(html) : [],
    attachments: extractMedia(html ?? '', input.attachments) as AttachmentRef[],
    listserv: input.listserv?.toUpperCase(),
    organizationId: classification.organizationId,
    organizationName: classification.organizationId ? classification.organization : null
  }, undefined, options);
  return {
    sender,
    organization: classification.organizationId
      ? { ...organizationPayload(getOrganization(classification.organizationId), classification.organizationId), confidence: classification.confidence, evidence: classification.evidence }
      : null,
    category: classification.category,
    extraction
  };
}
