export const SELECTOR_VERSION = 'jev-relevance-1';
export const HAIKU_VERSION = 'haiku-flyer-1';
export const DEFAULT_JEV_MODEL = 'jev-1.14.0';
export const DEFAULT_HAIKU_MODEL = 'claude-haiku-5-5';
export function selectionVersion() {
  return `selection-pipeline-1:${SELECTOR_VERSION}:${process.env.JEV_MODEL || DEFAULT_JEV_MODEL}:${HAIKU_VERSION}:${process.env.ATTACHMENT_MODEL || DEFAULT_HAIKU_MODEL}`;
}
