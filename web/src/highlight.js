// Lightweight, zero-dependency syntax tokenizer for mobile code & diff rendering.
// Always escapes raw text safely before wrapping recognized tokens in <span> tags.

const LANG_KEYWORDS = {
  rust: new Set([
    'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum',
    'extern', 'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod',
    'move', 'mut', 'pub', 'ref', 'return', 'self', 'Self', 'static', 'struct', 'super',
    'trait', 'true', 'type', 'unsafe', 'use', 'where', 'while',
  ]),
  kotlin: new Set([
    'abstract', 'actual', 'annotation', 'as', 'break', 'by', 'catch', 'class', 'companion',
    'const', 'constructor', 'continue', 'data', 'do', 'else', 'enum', 'expect', 'false',
    'final', 'finally', 'for', 'fun', 'if', 'import', 'in', 'init', 'inline', 'interface',
    'internal', 'is', 'lateinit', 'null', 'object', 'open', 'operator', 'out', 'override',
    'package', 'private', 'protected', 'public', 'return', 'sealed', 'super', 'suspend',
    'this', 'throw', 'true', 'try', 'typealias', 'val', 'var', 'when', 'while',
  ]),
  js: new Set([
    'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'default',
    'delete', 'do', 'else', 'export', 'extends', 'false', 'finally', 'for', 'from',
    'function', 'if', 'import', 'in', 'instanceof', 'interface', 'let', 'new', 'null',
    'of', 'private', 'public', 'readonly', 'return', 'static', 'super', 'switch', 'this',
    'throw', 'true', 'try', 'type', 'typeof', 'undefined', 'var', 'void', 'while', 'yield',
  ]),
  python: new Set([
    'and', 'as', 'assert', 'async', 'await', 'break', 'class', 'continue', 'def', 'del',
    'elif', 'else', 'except', 'False', 'finally', 'for', 'from', 'global', 'if', 'import',
    'in', 'is', 'lambda', 'None', 'nonlocal', 'not', 'or', 'pass', 'raise', 'return',
    'True', 'try', 'while', 'with', 'yield',
  ]),
  shell: new Set([
    'case', 'do', 'done', 'elif', 'else', 'esac', 'export', 'fi', 'for', 'function',
    'if', 'in', 'local', 'readonly', 'return', 'set', 'then', 'unset', 'until', 'while',
  ]),
  hdl: new Set([
    'always', 'always_comb', 'always_ff', 'always_latch', 'assign', 'begin', 'case',
    'const', 'default', 'dff', 'else', 'end', 'endcase', 'endfunction', 'endgenerate',
    'endmodule', 'for', 'fsm', 'function', 'generate', 'global', 'if', 'inout', 'input',
    'int', 'integer', 'localparam', 'logic', 'module', 'negedge', 'output', 'parameter',
    'posedge', 'reg', 'sig', 'signed', 'struct', 'testbench', 'var', 'wire',
  ]),
  c: new Set([
    'auto', 'bool', 'break', 'case', 'char', 'class', 'const', 'constexpr', 'continue',
    'default', 'do', 'double', 'else', 'enum', 'extern', 'false', 'float', 'for', 'if',
    'inline', 'int', 'long', 'namespace', 'new', 'nullptr', 'private', 'protected',
    'public', 'return', 'short', 'signed', 'sizeof', 'static', 'struct', 'switch',
    'template', 'this', 'true', 'typedef', 'typename', 'union', 'unsigned', 'using',
    'virtual', 'void', 'volatile', 'while',
  ]),
};

export function detectLanguage(filePath) {
  const lower = String(filePath || '').toLowerCase();
  const ext = lower.includes('.') ? lower.slice(lower.lastIndexOf('.') + 1) : '';
  const name = lower.slice(lower.lastIndexOf('/') + 1);

  if (ext === 'rs') return 'rust';
  if (ext === 'kt' || ext === 'kts' || ext === 'java') return 'kotlin';
  if (['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx'].includes(ext)) return 'js';
  if (ext === 'py') return 'python';
  if (['sh', 'bash', 'zsh'].includes(ext) || name === 'dockerfile' || name === 'makefile') return 'shell';
  if (['luc', 'v', 'sv', 'svh', 'vh'].includes(ext)) return 'hdl';
  if (['c', 'h', 'cc', 'cpp', 'hpp', 'cxx'].includes(ext)) return 'c';
  if (ext === 'json' || ext === 'webmanifest') return 'json';
  if (ext === 'toml' || ext === 'yml' || ext === 'yaml' || ext === 'conf' || ext === 'properties') return 'config';
  return 'plain';
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function highlightLine(text, lang) {
  const src = String(text ?? '');
  if (!src || lang === 'plain' || src.length > 600) {
    return escapeHtml(src);
  }

  if (lang === 'config') {
    const trimmed = src.trimStart();
    if (trimmed.startsWith('#')) {
      return `<span class="tok-comment">${escapeHtml(src)}</span>`;
    }
    const eq = /^(\s*)([A-Za-z0-9_.-]+)(\s*[:=]\s*)(.*)$/.exec(src);
    if (eq) {
      return `${escapeHtml(eq[1])}<span class="tok-key">${escapeHtml(eq[2])}</span>${escapeHtml(eq[3])}${highlightValue(eq[4])}`;
    }
    if (/^\s*\[.+\]\s*$/.test(src)) {
      return `<span class="tok-type">${escapeHtml(src)}</span>`;
    }
    return escapeHtml(src);
  }

  const hashComment = lang === 'python' || lang === 'shell';
  const keywords = LANG_KEYWORDS[lang] || null;
  let out = '';
  let i = 0;

  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];

    // Line comments
    if ((!hashComment && ch === '/' && next === '/') || (hashComment && ch === '#')) {
      out += `<span class="tok-comment">${escapeHtml(src.slice(i))}</span>`;
      break;
    }

    // Block comment segment on single line
    if (!hashComment && ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      const slice = end === -1 ? src.slice(i) : src.slice(i, end + 2);
      out += `<span class="tok-comment">${escapeHtml(slice)}</span>`;
      i += slice.length;
      continue;
    }

    // Strings (double, single, backtick)
    if (ch === '"' || (ch === '\'' && lang !== 'rust') || (ch === '`' && lang === 'js')) {
      const quote = ch;
      let j = i + 1;
      while (j < src.length) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      const token = src.slice(i, j);
      const isJsonKey = lang === 'json' && /^\s*:/.test(src.slice(j));
      out += `<span class="${isJsonKey ? 'tok-key' : 'tok-string'}">${escapeHtml(token)}</span>`;
      i = j;
      continue;
    }

    // Rust attributes #[...]
    if (lang === 'rust' && ch === '#' && (next === '[' || (next === '!' && src[i + 2] === '['))) {
      const end = src.indexOf(']', i);
      const slice = end === -1 ? src.slice(i) : src.slice(i, end + 1);
      out += `<span class="tok-meta">${escapeHtml(slice)}</span>`;
      i += slice.length;
      continue;
    }

    // Numbers
    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_]/.test(src[i - 1]))) {
      let j = i + 1;
      while (j < src.length && /[0-9a-fA-FxXoObB_.'uif]/.test(src[j])) j++;
      out += `<span class="tok-number">${escapeHtml(src.slice(i, j))}</span>`;
      i = j;
      continue;
    }

    // Identifiers, keywords, types, Rust macros
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < src.length && /[A-Za-z0-9_]/.test(src[j])) j++;
      const word = src.slice(i, j);
      if (lang === 'rust' && src[j] === '!') {
        out += `<span class="tok-meta">${escapeHtml(word + '!')}</span>`;
        i = j + 1;
        continue;
      }
      if (lang === 'json' && (word === 'true' || word === 'false' || word === 'null')) {
        out += `<span class="tok-kw">${word}</span>`;
      } else if (keywords && keywords.has(word)) {
        out += `<span class="tok-kw">${word}</span>`;
      } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1) {
        out += `<span class="tok-type">${escapeHtml(word)}</span>`;
      } else {
        out += escapeHtml(word);
      }
      i = j;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

function highlightValue(val) {
  const trimmed = val.trim();
  if (!trimmed) return escapeHtml(val);
  if (/^(true|false|null)$/i.test(trimmed)) {
    return `<span class="tok-kw">${escapeHtml(val)}</span>`;
  }
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return `<span class="tok-number">${escapeHtml(val)}</span>`;
  }
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) {
    return `<span class="tok-string">${escapeHtml(val)}</span>`;
  }
  return escapeHtml(val);
}
