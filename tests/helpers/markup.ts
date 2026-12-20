const VOID = new Set(['meta', 'link', 'br', 'hr', 'img', 'input', 'source', 'area', 'base', 'col', 'embed', 'track', 'wbr']);

/**
 * Minimal well-formedness check: every non-void tag is closed in the right order.
 * Returns a list of problems (empty = balanced). `<style>` bodies are skipped.
 */
export function unbalancedTags(markup: string, html = false): string[] {
  const problems: string[] = [];
  const stack: string[] = [];
  const body = markup.replace(/<style>[\s\S]*?<\/style>/g, '<style></style>').replace(/<!--[\s\S]*?-->/g, '');
  const re = /<(\/?)([a-zA-Z][\w:-]*)\b[^>]*?(\/?)>/g;
  for (const m of body.matchAll(re)) {
    const [, closing, rawName, selfClosing] = m;
    const name = (rawName ?? '').toLowerCase();
    if (selfClosing || (html && VOID.has(name))) continue;
    if (closing) {
      const top = stack.pop();
      if (top !== name) problems.push(`</${name}> closes <${top ?? 'nothing'}>`);
    } else {
      stack.push(name);
    }
  }
  if (stack.length > 0) problems.push(`unclosed: ${stack.join(', ')}`);
  return problems;
}
