/**
 * Lexical comment stripper for JS/MJS/TS, Rust, CSS, HTML, PowerShell, Python.
 * Properly skips string literals (including Rust raw strings `r#"..."#` and JS template literals)
 * so strings containing `//` or `/*` NEVER hide subsequent code from static security/contract gates.
 */

export function stripCommentsLexical(source, ext = '.js') {
  const e = String(ext || '').toLowerCase();
  if (!source) return '';

  if (e === '.html' || e === '.htm') {
    return source.replace(/<!--[\s\S]*?-->/g, '');
  }

  if (e === '.json') {
    return source;
  }

  if (e === '.ps1') {
    let out = '';
    let i = 0;
    const n = source.length;
    while (i < n) {
      const ch = source[i];
      if (ch === '\'' || ch === '"') {
        const quote = ch;
        out += ch;
        i++;
        while (i < n) {
          const c = source[i];
          out += c;
          i++;
          if (c === '`' && quote === '"' && i < n) {
            out += source[i];
            i++;
          } else if (c === quote) {
            if (source[i] === quote) {
              out += source[i];
              i++;
            } else {
              break;
            }
          }
        }
        continue;
      }
      if (ch === '<' && source[i + 1] === '#') {
        i += 2;
        while (i < n && !(source[i] === '#' && source[i + 1] === '>')) {
          if (source[i] === '\n') out += '\n';
          i++;
        }
        i += 2;
        out += ' ';
        continue;
      }
      if (ch === '#') {
        while (i < n && source[i] !== '\n') i++;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  if (e === '.py') {
    let out = '';
    let i = 0;
    const n = source.length;
    while (i < n) {
      const ch = source[i];
      if (ch === '\'' || ch === '"') {
        const triple = source.slice(i, i + 3) === ch.repeat(3);
        const delim = triple ? ch.repeat(3) : ch;
        out += delim;
        i += delim.length;
        while (i < n) {
          if (!triple && source[i] === '\\' && i + 1 < n) {
            out += source[i] + source[i + 1];
            i += 2;
            continue;
          }
          if (source.startsWith(delim, i)) {
            out += delim;
            i += delim.length;
            break;
          }
          out += source[i];
          i++;
        }
        continue;
      }
      if (ch === '#') {
        while (i < n && source[i] !== '\n') i++;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  const isRust = e === '.rs';
  const isCss = e === '.css';
  let out = '';
  let i = 0;
  const n = source.length;

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    // Rust raw strings: r"...", r#"..."#, br#"..."#
    if (isRust && (ch === 'r' || (ch === 'b' && next === 'r'))) {
      const prev = i > 0 ? source[i - 1] : '';
      const isIdentStart = !/[A-Za-z0-9_]/.test(prev);
      if (isIdentStart) {
        let j = ch === 'b' ? i + 2 : i + 1;
        let hashes = 0;
        while (j < n && source[j] === '#') {
          hashes++;
          j++;
        }
        if (j < n && source[j] === '"') {
          const closeSeq = '"' + '#'.repeat(hashes);
          out += source.slice(i, j + 1);
          i = j + 1;
          while (i < n) {
            if (source.startsWith(closeSeq, i)) {
              out += closeSeq;
              i += closeSeq.length;
              break;
            }
            out += source[i];
            i++;
          }
          continue;
        }
      }
    }

    // Standard string literals
    if (ch === '"' || (!isRust && ch === '\'') || (!isRust && !isCss && ch === '`')) {
      const quote = ch;
      out += ch;
      i++;
      while (i < n) {
        const c = source[i];
        out += c;
        i++;
        if (c === '\\' && i < n) {
          out += source[i];
          i++;
        } else if (c === quote) {
          break;
        }
      }
      continue;
    }

    // Line comment //
    if (!isCss && ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }

    // Block comment /* ... */ (nested for Rust)
    if (ch === '/' && next === '*') {
      let depth = 1;
      i += 2;
      while (i < n && depth > 0) {
        if (isRust && source[i] === '/' && source[i + 1] === '*') {
          depth++;
          i += 2;
          continue;
        }
        if (source[i] === '*' && source[i + 1] === '/') {
          depth--;
          i += 2;
          continue;
        }
        if (source[i] === '\n') out += '\n';
        i++;
      }
      out += ' ';
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}
