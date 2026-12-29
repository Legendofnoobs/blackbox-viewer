import type { Language } from './types';

export interface SyntaxToken {
  text: string;
  color: string;
}

const COLOR_DEFAULT = '#c4c4cc';
const COLOR_KEYWORD = '#e06c75';
const COLOR_STRING = '#d8a679';
const COLOR_COMMENT = '#6b6b76';
const COLOR_TYPE = '#d4c59e';
const COLOR_NUMBER = '#c69f6f';
const COLOR_FN = '#9ccfd8';

const JS_KEYWORDS = new Set([
  'import', 'export', 'from', 'as', 'default',
  'const', 'let', 'var', 'function', 'return', 'async', 'await',
  'if', 'else', 'for', 'while', 'switch', 'case', 'break', 'continue',
  'try', 'catch', 'finally', 'throw', 'new', 'typeof', 'instanceof', 'in', 'of',
  'class', 'extends', 'implements', 'interface', 'type', 'enum', 'namespace',
  'true', 'false', 'null', 'undefined', 'void', 'this', 'super',
]);

const PY_KEYWORDS = new Set([
  'import', 'from', 'as', 'def', 'class', 'return', 'async', 'await',
  'if', 'elif', 'else', 'for', 'while', 'break', 'continue', 'pass',
  'try', 'except', 'finally', 'raise', 'with', 'lambda', 'yield',
  'and', 'or', 'not', 'in', 'is', 'None', 'True', 'False', 'self',
]);

const RS_KEYWORDS = new Set([
  'pub', 'fn', 'let', 'mut', 'const', 'static', 'struct', 'enum', 'impl', 'trait',
  'use', 'mod', 'crate', 'super', 'self', 'Self', 'where', 'type', 'as',
  'if', 'else', 'match', 'for', 'in', 'while', 'loop', 'break', 'continue', 'return',
  'async', 'await', 'move', 'ref', 'unsafe', 'extern', 'true', 'false',
]);

const GO_KEYWORDS = new Set([
  'package', 'import', 'func', 'var', 'const', 'type', 'struct', 'interface', 'map', 'chan',
  'return', 'if', 'else', 'for', 'range', 'switch', 'case', 'default', 'break', 'continue',
  'go', 'defer', 'select', 'fallthrough', 'nil', 'true', 'false',
]);

const SQL_KEYWORDS = new Set([
  'SELECT', 'FROM', 'WHERE', 'JOIN', 'LEFT', 'RIGHT', 'INNER', 'OUTER', 'ON', 'AS',
  'INSERT', 'INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE', 'CREATE', 'TABLE', 'INDEX',
  'DROP', 'ALTER', 'ADD', 'PRIMARY', 'KEY', 'FOREIGN', 'REFERENCES', 'NOT', 'NULL',
  'AND', 'OR', 'ORDER', 'BY', 'GROUP', 'HAVING', 'LIMIT', 'OFFSET', 'DISTINCT',
  'select', 'from', 'where', 'join', 'left', 'right', 'inner', 'outer', 'on', 'as',
  'insert', 'into', 'values', 'update', 'set', 'delete', 'create', 'table', 'index',
  'drop', 'alter', 'add', 'primary', 'key', 'foreign', 'references', 'not', 'null',
  'and', 'or', 'order', 'by', 'group', 'having', 'limit', 'offset', 'distinct',
]);

const TOKEN_RE =
  /(\/\/.*$|\/\*.*?\*\/|#.*$)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

/**
 * Language-aware single-line syntax tokenizer tuned for the muted dark-mode code card aesthetic.
 */
export function tokenizeLine(line: string, language: Language | boolean = 'typeScript'): SyntaxToken[] {
  if (!line) {
    return [];
  }

  const lang: Language =
    typeof language === 'boolean' ? (language ? 'python' : 'typeScript') : language;
  const isPython = lang === 'python';
  const isRust = lang === 'rust';
  const isGo = lang === 'go';
  const isSql = lang === 'sql';
  const isConfig = lang === 'json' || lang === 'yaml' || lang === 'toml';
  const isCode =
    lang === 'typeScript' ||
    lang === 'tsx' ||
    lang === 'javaScript' ||
    lang === 'jsx' ||
    lang === 'python' ||
    lang === 'rust' ||
    lang === 'go' ||
    lang === 'java' ||
    lang === 'cSharp' ||
    isSql;

  if (isConfig) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#')) {
      return [{ text: line, color: COLOR_COMMENT }];
    }
    const kv = line.match(/^(\s*)("?[A-Za-z0-9_.\-/]+"?)(\s*[:=]\s*)(.*)$/);
    if (kv) {
      return [
        { text: kv[1], color: COLOR_DEFAULT },
        { text: kv[2], color: COLOR_FN },
        { text: kv[3], color: COLOR_DEFAULT },
        { text: kv[4], color: COLOR_STRING },
      ];
    }
    return [{ text: line, color: COLOR_DEFAULT }];
  }

  if (!isCode) {
    return [{ text: line, color: COLOR_DEFAULT }];
  }

  const keywords = isPython ? PY_KEYWORDS : isRust ? RS_KEYWORDS : isGo ? GO_KEYWORDS : isSql ? SQL_KEYWORDS : JS_KEYWORDS;
  const trimmed = line.trimStart();

  if (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    (!isRust && !isPython && trimmed.startsWith('*') && (trimmed === '*' || trimmed.startsWith('* '))) ||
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
      if (comment.startsWith('#') && !isPython) {
        // Keep Rust attributes (#[derive(...)]) and non-Python `#` tokens colored properly
        tokens.push({ text: comment, color: COLOR_DEFAULT });
      } else {
        tokens.push({ text: comment, color: COLOR_COMMENT });
      }
    } else if (str) {
      tokens.push({ text: str, color: COLOR_STRING });
    } else if (num) {
      tokens.push({ text: num, color: COLOR_NUMBER });
    } else if (ident) {
      if (keywords.has(ident)) {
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
