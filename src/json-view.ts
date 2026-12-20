const jsonToken = /("(?:[^"\\]|\\.)*")|([\[\]{},:])|[^ \t\r\n\[\]{},:"]+/g;

function formatJson(text: string): string {
  // For validated JSON, change only whitespace to preserve numbers, keys, and escapes.
  const tokens = text.match(jsonToken)!;
  let depth = 0;
  // Bound the display size for deeply nested values.
  const newline = () => '\n' + '  '.repeat(Math.min(depth, 20));
  return tokens.map((token, index) => {
    const previous = tokens[index - 1];
    const afterOpening = previous === '{' || previous === '[';
    if (token === '}' || token === ']') {
      depth--;
      return (afterOpening ? '' : newline()) + token;
    }
    if (token === ',') return ',' + newline();
    if (token === ':') return ': ';
    const prefix = afterOpening ? newline() : '';
    if (token === '{' || token === '[') depth++;
    return prefix + token;
  }).join('');
}

export function renderJson(target: HTMLElement, text: string, formatted: boolean): void {
  const source = formatted ? formatJson(text) : text;
  const fragment = document.createDocumentFragment();
  let previousEnd = 0;
  for (const match of source.matchAll(jsonToken)) {
    const [token, quoted, punctuation] = match;
    if (punctuation) continue;
    const start = match.index;
    const end = start + token.length;
    fragment.append(source.slice(previousEnd, start));

    const span = document.createElement('span');
    if (quoted) span.className = source.slice(end).trimStart().startsWith(':') ? 'json-key' : 'json-string';
    else span.className = /^-?\d/.test(token) ? 'json-number' : 'json-literal';
    span.textContent = token;
    fragment.append(span);
    previousEnd = end;
  }
  fragment.append(source.slice(previousEnd));
  target.replaceChildren(fragment);
}
