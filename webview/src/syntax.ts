export interface SyntaxToken {
  text: string;
  color: string;
}

const COLOR_DEFAULT = '#b4b4bc';
const COLOR_KEYWORD = '#e06c75';
const COLOR_STRING = '#d8a679';
const COLOR_COMMENT = '#52525b';
const COLOR_TYPE = '#d4c59e';
const COLOR_NUMBER = '#c69f6f';
const COLOR_FN = '#9ccfd8';

const KEYWORDS = new Set([
  'import', 'export', 'from', 'as', 'default',
  'const', 'let', 'var', 'function', 'return', 'async', 'await',
  'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue',
  'try', 'catch', 'finally', 'throw', 'new', 'typeof', 'instanceof', 'in', 'of',
  'class', 'extends', 'implements', 'interface', 'type', 'enum', 'namespace',
  'true', 'false', 'null', 'undefined', 'void', 'this', 'super',
  // Python
  'def', 'pass', 'None', 'True', 'False', 'with', 'lambda', 'yield', 'and', 'or', 'not', 'elif', 'raise',
  // Rust
  'pub', 'fn', 'struct', 'impl', 'trait', 'use', 'mod', 'match', 'mut', 'ref', 'where', 'self', 'Self', 'crate', 'super',
]);

const TOKEN_RE =
  /(\/\/.*$|\/\*.*?\*\/|#.*$)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

/**
 * Fast single-line syntax tokenizer tuned for the muted dark-mode code card aesthetic.
 */
export function tokenizeLine(line: string, isPython: boolean): SyntaxToken[] {
  if (!line) {
    return [];
  }

  const trimmed = line.trimStart();
  if (
    trimmed.startsWith('//') ||
    trimmed.startsWith('*') ||
    trimmed.startsWith('/*') ||
    (isPython && trimmed.startsWith('#'))
  ) {
    return [{ text: line, color: COLOR_COMMENT }];
  }

  const tokens: SyntaxToken[] = [];
  let lastIndex = 0;
  TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, match.index), color: COLOR_DEFAULT });
    }

    const [full, comment, str, num, ident] = match;
    if (comment) {
      // Only treat `#` as comment in Python files
      if (comment.startsWith('#') && !isPython) {
        tokens.push({ text: comment, color: COLOR_DEFAULT });
      } else {
        tokens.push({ text: comment, color: COLOR_COMMENT });
      }
    } else if (str) {
      tokens.push({ text: str, color: COLOR_STRING });
    } else if (num) {
      tokens.push({ text: num, color: COLOR_NUMBER });
    } else if (ident) {
      if (KEYWORDS.has(ident)) {
        tokens.push({ text: ident, color: COLOR_KEYWORD });
      } else if (line[match.index + ident.length] === '(') {
        tokens.push({ text: ident, color: COLOR_FN });
      } else if (ident[0] >= 'A' && ident[0] <= 'Z' && ident.length > 1) {
        tokens.push({ text: ident, color: COLOR_TYPE });
      } else {
        tokens.push({ text: ident, color: COLOR_DEFAULT });
      }
    } else {
      tokens.push({ text: full, color: COLOR_DEFAULT });
    }

    lastIndex = match.index + full.length;
  }

  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex), color: COLOR_DEFAULT });
  }

  return tokens;
}
