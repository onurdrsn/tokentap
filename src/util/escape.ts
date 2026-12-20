const ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escape text for HTML/XML/SVG element content and double- or single-quoted attributes. */
export function escapeXml(value: string): string {
  // Also drop C0 control characters (except tab/newline/CR), which are invalid in XML 1.0.
  // eslint-disable-next-line no-control-regex
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);
}

export const escapeHtml = escapeXml;
