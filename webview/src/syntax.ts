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

const JAVA_KEYWORDS = new Set([
  'package', 'import', 'public', 'private', 'protected', 'class', 'interface', 'enum',
  'extends', 'implements', 'static', 'final', 'abstract', 'void', 'new', 'return',
  'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'default', 'break', 'continue',
  'try', 'catch', 'finally', 'throw', 'throws', 'this', 'super', 'null', 'true', 'false',
  'boolean', 'int', 'long', 'double', 'float', 'var', 'record',
]);

const CSHARP_KEYWORDS = new Set([
  'using', 'namespace', 'public', 'private', 'protected', 'internal', 'class', 'struct',
  'interface', 'enum', 'record', 'static', 'readonly', 'const', 'async', 'await', 'var',
  'void', 'new', 'return', 'if', 'else', 'for', 'foreach', 'in', 'while', 'switch',
  'case', 'default', 'break', 'continue', 'try', 'catch', 'finally', 'throw', 'this',
  'base', 'null', 'true', 'false', 'string', 'int', 'bool', 'decimal',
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

const TOKEN_RE_SLASH =
  /(\/\/.*$|\/\*.*?\*\/)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

const TOKEN_RE_RUST =
  /(\/\/.*$|\/\*.*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])')|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

const TOKEN_RE_PYTHON =
  /(#.*$)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

const TOKEN_RE_SQL =
  /(--.*$|\/\*.*?\*\/)|('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)/g;

/**
 * Language-aware single-line syntax tokenizer tuned for dark and light code cards.
 */
export function tokenizeLine(
  line: string,
  language: Language | boolean = 'typeScript',
  theme: 'dark' | 'light' = 'dark'
): SyntaxToken[] {
  if (!line) {
    return [];
  }

  const isLight = theme === 'light';
  const cDefault = isLight ? '#27272a' : COLOR_DEFAULT;
  const cKeyword = isLight ? '#b91c1c' : COLOR_KEYWORD;
  const cString = isLight ? '#9a3412' : COLOR_STRING;
  const cComment = isLight ? '#71717a' : COLOR_COMMENT;
  const cType = isLight ? '#7c2d12' : COLOR_TYPE;
  const cNumber = isLight ? '#92400e' : COLOR_NUMBER;
  const cFn = isLight ? '#0369a1' : COLOR_FN;

  const lang: Language =
    typeof language === 'boolean' ? (language ? 'python' : 'typeScript') : language;
  const isPython = lang === 'python';
  const isRust = lang === 'rust';
  const isGo = lang === 'go';
  const isJava = lang === 'java';
  const isCSharp = lang === 'cSharp';
  const isSql = lang === 'sql';
  const isConfig = lang === 'json' || lang === 'yaml' || lang === 'toml';
  const isCode =
    lang === 'typeScript' ||
    lang === 'tsx' ||
    lang === 'javaScript' ||
    lang === 'jsx' ||
    isPython ||
    isRust ||
    isGo ||
    isJava ||
    isCSharp ||
    isSql;

  if (isConfig) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#')) {
      return [{ text: line, color: cComment }];
    }
    const kv = line.match(/^(\s*)("?[A-Za-z0-9_.\-/]+"?)(\s*[:=]\s*)(.*)$/);
    if (kv) {
      return [
        { text: kv[1], color: cDefault },
        { text: kv[2], color: cFn },
        { text: kv[3], color: cDefault },
        { text: kv[4], color: cString },
      ];
    }
    return [{ text: line, color: cDefault }];
  }

  if (!isCode) {
    return [{ text: line, color: cDefault }];
  }

  const keywords = isPython
    ? PY_KEYWORDS
    : isRust
      ? RS_KEYWORDS
      : isGo
        ? GO_KEYWORDS
        : isJava
          ? JAVA_KEYWORDS
          : isCSharp
            ? CSHARP_KEYWORDS
            : isSql
              ? SQL_KEYWORDS
              : JS_KEYWORDS;
  const trimmed = line.trimStart();

  if (
    trimmed.startsWith('//') ||
    trimmed.startsWith('/*') ||
    (!isRust && !isPython && trimmed.startsWith('*') && (trimmed === '*' || trimmed.startsWith('* '))) ||
    (isPython && trimmed.startsWith('#')) ||
    (isSql && trimmed.startsWith('--'))
  ) {
    return [{ text: line, color: cComment }];
  }

  const re = isPython
    ? TOKEN_RE_PYTHON
    : isRust
      ? TOKEN_RE_RUST
      : isSql
        ? TOKEN_RE_SQL
        : TOKEN_RE_SLASH;
  const tokens: SyntaxToken[] = [];
  let lastIndex = 0;
  re.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = re.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, match.index), color: cDefault });
    }

    const [full, comment, str, num, ident] = match;
    if (comment) {
      tokens.push({ text: comment, color: cComment });
    } else if (str) {
      tokens.push({ text: str, color: cString });
    } else if (num) {
      tokens.push({ text: num, color: cNumber });
    } else if (ident) {
      if (keywords.has(ident)) {
        tokens.push({ text: ident, color: cKeyword });
      } else if (line[match.index + ident.length] === '(') {
        tokens.push({ text: ident, color: cFn });
      } else if (ident[0] >= 'A' && ident[0] <= 'Z' && ident.length > 1) {
        tokens.push({ text: ident, color: cType });
      } else {
        tokens.push({ text: ident, color: cDefault });
      }
    } else {
      tokens.push({ text: full, color: cDefault });
    }

    lastIndex = match.index + full.length;
  }

  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex), color: cDefault });
  }

  return tokens;
}
