/**
 * A very small tokenizer for the TypeScript samples on this page.
 * It only needs to colour comments, strings, keywords and numbers,
 * which is not worth a syntax-highlighting dependency.
 */

export type TokenKind = 'plain' | 'comment' | 'string' | 'keyword' | 'number';

export interface Token {
  kind: TokenKind;
  text: string;
}

const KEYWORDS = [
  'import',
  'from',
  'export',
  'const',
  'let',
  'async',
  'await',
  'function',
  'return',
  'new',
  'if',
  'throw',
  'true',
  'false',
  'null',
];

const PATTERN = new RegExp(
  [
    '(\\/\\/[^\\n]*)', // 1: line comment
    '(`(?:\\\\.|[^`\\\\])*`|"(?:\\\\.|[^"\\\\\\n])*"|\'(?:\\\\.|[^\'\\\\\\n])*\')', // 2: string
    `\\b(${KEYWORDS.join('|')})\\b`, // 3: keyword
    '\\b(\\d+(?:\\.\\d+)?)\\b', // 4: number
  ].join('|'),
  'g',
);

export function tokenize(code: string): Token[] {
  const tokens: Token[] = [];
  let cursor = 0;

  for (const match of code.matchAll(PATTERN)) {
    const start = match.index;
    if (start > cursor) {
      tokens.push({ kind: 'plain', text: code.slice(cursor, start) });
    }
    const kind: TokenKind = match[1] ? 'comment' : match[2] ? 'string' : match[3] ? 'keyword' : 'number';
    tokens.push({ kind, text: match[0] });
    cursor = start + match[0].length;
  }

  if (cursor < code.length) {
    tokens.push({ kind: 'plain', text: code.slice(cursor) });
  }
  return tokens;
}
