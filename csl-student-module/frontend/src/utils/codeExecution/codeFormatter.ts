export type SupportedFormatterLanguage = 'python' | 'java';

export interface CodeFormatResult {
  formatted: string;
  changed: boolean;
  supported: boolean;
  empty: boolean;
}

const INDENT_UNIT = '    ';

function repeatIndent(level: number): string {
  return INDENT_UNIT.repeat(Math.max(0, level));
}

function expandLeadingWhitespaceToWidth(line: string): { rawWidth: number; trimmed: string } {
  let rawWidth = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === ' ') {
      rawWidth += 1;
      i += 1;
    } else if (ch === '\t') {
      rawWidth += 4;
      i += 1;
    } else {
      break;
    }
  }
  return { rawWidth, trimmed: line.slice(i).trimEnd() };
}

/**
 * Formats non-string / non-comment Python expression spacing while preserving
 * keyword-argument `=` (inside parentheses) and unary `-` / `+` / `*` / `**`.
 */
function normalizePythonSegmentSpacing(segment: string, initialParenDepth: number): {
  text: string;
  endParenDepth: number;
} {
  let out = '';
  let depth = initialParenDepth;
  let prevNonSpace = '';

  const pushSpace = () => {
    if (out.length > 0 && out[out.length - 1] !== ' ' && out[out.length - 1] !== '(' && out[out.length - 1] !== '[') {
      out += ' ';
    }
  };

  let i = 0;
  while (i < segment.length) {
    const ch = segment[i];

    if (ch === ' ' || ch === '\t') {
      if (out.length > 0 && out[out.length - 1] !== ' ' && out[out.length - 1] !== '(' && out[out.length - 1] !== '[' && out[out.length - 1] !== '@') {
        out += ' ';
      }
      i += 1;
      continue;
    }

    if (ch === '(' || ch === '[' || ch === '{') {
      // Remove accidental space immediately after opening delimiter; keep space before `{` or `(` if keyword like `return (`
      if (ch === '(' && (prevNonSpace === ',' || prevNonSpace === ':' || /[=<>!+\-*/%&|^]/.test(prevNonSpace))) {
        pushSpace();
      }
      if (ch === '[' && out.endsWith(' ') && /[A-Za-z0-9_)\]]/.test(prevNonSpace)) {
        out = out.slice(0, -1);
      }
      out += ch;
      depth += 1;
      prevNonSpace = ch;
      i += 1;
      continue;
    }

    if (ch === ')' || ch === ']' || ch === '}') {
      if (out.endsWith(' ')) {
        out = out.slice(0, -1);
      }
      out += ch;
      depth = Math.max(0, depth - 1);
      prevNonSpace = ch;
      i += 1;
      continue;
    }

    if (ch === ',') {
      if (out.endsWith(' ')) {
        out = out.slice(0, -1);
      }
      out += ',';
      const next = segment[i + 1];
      if (next && next !== ')' && next !== ']' && next !== '}' && next !== '\n') {
        out += ' ';
      }
      prevNonSpace = ',';
      i += 1;
      continue;
    }

    if (ch === ':') {
      const next = segment[i + 1];
      if (next === '=') {
        // Walrus operator `:=`
        pushSpace();
        out += ':= ';
        prevNonSpace = '=';
        i += 2;
        continue;
      }
      if (out.endsWith(' ')) {
        out = out.slice(0, -1);
      }
      out += ':';
      // Slice syntax inside `[...]` avoids trailing space before digits/colon/bracket
      if (depth === 0 && next && next !== ' ' && next !== '\t') {
        if (i < segment.length - 1) {
          out += ' ';
        }
      } else if (depth > 0 && segment.includes('{') && next && next !== ' ' && next !== '}') {
        // Inside dict literal `{a: 1}`, add space after colon; avoid breaking slices `a[1:3]`
        if (!segment.trimStart().startsWith('[') && out.includes('{')) {
          out += ' ';
        }
      }
      prevNonSpace = ':';
      i += 1;
      continue;
    }

    // Two/three-char compound operators
    const three = segment.slice(i, i + 3);
    if (three === '<<=' || three === '>>=' || three === '//=' || three === '**=') {
      pushSpace();
      out += `${three} `;
      prevNonSpace = '=';
      i += 3;
      continue;
    }

    const two = segment.slice(i, i + 2);
    if (
      two === '==' ||
      two === '!=' ||
      two === '<=' ||
      two === '>=' ||
      two === '+=' ||
      two === '-=' ||
      two === '*=' ||
      two === '/=' ||
      two === '%=' ||
      two === '&=' ||
      two === '|=' ||
      two === '^=' ||
      two === '//' ||
      two === '<<' ||
      two === '>>' ||
      two === '->'
    ) {
      pushSpace();
      out += `${two} `;
      prevNonSpace = two[1];
      i += 2;
      continue;
    }

    if (two === '**') {
      // Distinguish `**kwargs` (unary) vs `a ** b`
      const isUnaryPow =
        prevNonSpace === '' ||
        prevNonSpace === '(' ||
        prevNonSpace === '[' ||
        prevNonSpace === '{' ||
        prevNonSpace === ',' ||
        prevNonSpace === ':' ||
        /[=<>!+\-*/%&|^~]/.test(prevNonSpace);
      if (!isUnaryPow) {
        pushSpace();
        out += '** ';
      } else {
        out += '**';
      }
      prevNonSpace = '*';
      i += 2;
      continue;
    }

    if (ch === '=') {
      // Keep `foo(bar=1)` compact per PEP 8; space around top-level `x = 1`
      if (depth === 0) {
        pushSpace();
        out += '= ';
      } else {
        if (out.endsWith(' ')) out = out.slice(0, -1);
        out += '=';
      }
      prevNonSpace = '=';
      i += 1;
      continue;
    }

    if (ch === '+' || ch === '-') {
      const prevSlice = out.trimEnd();
      const prevChar = prevSlice[prevSlice.length - 1] || '';
      const isExponent =
        (prevChar === 'e' || prevChar === 'E') &&
        /[0-9.]/.test(prevSlice[prevSlice.length - 2] || '');
      const isUnary =
        isExponent ||
        prevNonSpace === '' ||
        prevNonSpace === '(' ||
        prevNonSpace === '[' ||
        prevNonSpace === '{' ||
        prevNonSpace === ',' ||
        prevNonSpace === ':' ||
        /[=<>!+\-*/%&|^~]/.test(prevNonSpace) ||
        /\b(return|yield|raise|and|or|not|in|is|if|elif|while|assert|lambda)$/.test(prevSlice);

      if (isUnary) {
        if (/\b(return|yield|raise|and|or|not|in|is|if|elif|while|assert|lambda)$/.test(prevSlice)) {
          pushSpace();
        }
        out += ch;
      } else {
        pushSpace();
        out += `${ch} `;
      }
      prevNonSpace = ch;
      i += 1;
      continue;
    }

    if (ch === '*' || ch === '/' || ch === '%' || ch === '<' || ch === '>' || ch === '&' || ch === '|' || ch === '^') {
      const isUnaryStar =
        ch === '*' &&
        (prevNonSpace === '' ||
          prevNonSpace === '(' ||
          prevNonSpace === '[' ||
          prevNonSpace === '{' ||
          prevNonSpace === ',' ||
          prevNonSpace === ':');
      if (isUnaryStar) {
        out += '*';
      } else {
        pushSpace();
        out += `${ch} `;
      }
      prevNonSpace = ch;
      i += 1;
      continue;
    }

    out += ch;
    prevNonSpace = ch;
    i += 1;
  }

  return { text: out.trimEnd(), endParenDepth: depth };
}

function formatPythonLineSpacing(trimmedLine: string, initialParenDepth: number): {
  formattedLine: string;
  endParenDepth: number;
  endsWithBlockColon: boolean;
} {
  if (!trimmedLine || trimmedLine.startsWith('#')) {
    return {
      formattedLine: trimmedLine,
      endParenDepth: initialParenDepth,
      endsWithBlockColon: false,
    };
  }

  let result = '';
  let depth = initialParenDepth;
  let segmentStart = 0;
  let lastCodeChar = '';
  let i = 0;

  while (i < trimmedLine.length) {
    const ch = trimmedLine[i];

    // String prefix + quote (`f"..."`, `r'...'`, `"""..."""`, etc.)
    const quoteMatch = trimmedLine.slice(i).match(/^([fFrRbBuU]{0,2})("""|'''|"|')/);
    if (quoteMatch) {
      if (i > segmentStart) {
        const seg = normalizePythonSegmentSpacing(trimmedLine.slice(segmentStart, i), depth);
        result += seg.text;
        depth = seg.endParenDepth;
      }
      const trimmedOut = result.trimEnd();
      const needsSpaceBeforeString =
        trimmedOut.length > 0 &&
        !/[([{]$/.test(trimmedOut) &&
        (trimmedLine[i - 1] === ' ' ||
          (depth === 0 && /[=,:+\-*/<>%&|^]$/.test(trimmedOut)) ||
          (depth > 0 && /[,:+\-*/<>%&|^]$/.test(trimmedOut)));
      if (needsSpaceBeforeString && !result.endsWith(' ')) {
        result += ' ';
      }

      const delim = quoteMatch[2];
      const strStart = i;
      i += quoteMatch[0].length;
      while (i < trimmedLine.length) {
        if (trimmedLine[i] === '\\') {
          i += 2;
          continue;
        }
        if (trimmedLine.startsWith(delim, i)) {
          i += delim.length;
          break;
        }
        i += 1;
      }
      result += trimmedLine.slice(strStart, i);
      lastCodeChar = delim[0];
      segmentStart = i;
      continue;
    }

    if (ch === '#') {
      if (i > segmentStart) {
        const seg = normalizePythonSegmentSpacing(trimmedLine.slice(segmentStart, i), depth);
        result += seg.text;
        depth = seg.endParenDepth;
      }
      const trimmedResult = result.trimEnd();
      const comment = trimmedLine.slice(i).trimEnd();
      result = trimmedResult ? `${trimmedResult}  ${comment}` : comment;
      segmentStart = trimmedLine.length;
      break;
    }

    if (ch !== ' ' && ch !== '\t') {
      lastCodeChar = ch;
    }
    i += 1;
  }

  if (segmentStart < trimmedLine.length) {
    const seg = normalizePythonSegmentSpacing(trimmedLine.slice(segmentStart), depth);
    if (result.length > 0 && trimmedLine[segmentStart - 1] !== '(' && !result.endsWith(' ') && seg.text.length > 0 && !/^[,.)\]}:]/.test(seg.text)) {
      // Preserve single space after string literal before keyword/operator (`"hi" + x` or `"a" in b`)
      if (trimmedLine[segmentStart] === ' ' || /^[A-Za-z0-9_+\-*/%=<>!&|^]/.test(seg.text)) {
        result += ' ';
      }
    }
    result += seg.text;
    depth = seg.endParenDepth;
  }

  const normalized = result.replace(/ {2,}(?=[^#])/g, (m, offset) => {
    // Keep 2 spaces before inline `#` comments intact, collapse double spaces elsewhere
    return trimmedLine[offset] === '#' ? m : ' ';
  }).trimEnd();

  return {
    formattedLine: normalized,
    endParenDepth: depth,
    endsWithBlockColon: depth === 0 && lastCodeChar === ':',
  };
}

export function formatPythonCode(source: string): string {
  const normalizedNewlines = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalizedNewlines.split('\n');

  const outputLines: string[] = [];
  const indentStack: Array<{ raw: number; target: number }> = [{ raw: 0, target: 0 }];
  let inMultilineDelimiter: string | null = null;
  let parenDepth = 0;
  let expectSuiteIndentFromRaw: number | null = null;
  let expectSuiteTargetLevel = 0;
  let blankRun = 0;

  for (let lineIdx = 0; lineIdx < rawLines.length; lineIdx += 1) {
    const originalLine = rawLines[lineIdx];

    if (inMultilineDelimiter) {
      outputLines.push(originalLine.trimEnd());
      // Scan line for closing delimiter
      let scan = 0;
      while (scan < originalLine.length) {
        if (originalLine[scan] === '\\') {
          scan += 2;
          continue;
        }
        if (originalLine.startsWith(inMultilineDelimiter, scan)) {
          inMultilineDelimiter = null;
          scan += 3;
          break;
        }
        scan += 1;
      }
      blankRun = 0;
      continue;
    }

    const { rawWidth, trimmed } = expandLeadingWhitespaceToWidth(originalLine);
    if (!trimmed) {
      blankRun += 1;
      const maxBlank = indentStack[indentStack.length - 1].target === 0 ? 2 : 1;
      if (outputLines.length > 0 && blankRun <= maxBlank) {
        outputLines.push('');
      }
      continue;
    }
    blankRun = 0;

    // Check if this line opens an unclosed multi-line triple-quoted string
    let tripleQuoteToggle: string | null = null;
    for (let k = 0; k < trimmed.length; k += 1) {
      if (trimmed[k] === '\\') {
        k += 1;
        continue;
      }
      if (trimmed.startsWith('"""', k) || trimmed.startsWith("'''", k)) {
        const d = trimmed.slice(k, k + 3);
        if (tripleQuoteToggle === d) {
          tripleQuoteToggle = null;
        } else if (!tripleQuoteToggle) {
          tripleQuoteToggle = d;
        }
        k += 2;
      } else if (trimmed[k] === '#' && !tripleQuoteToggle) {
        break;
      }
    }

    // Determine target indentation level
    let targetLevel = indentStack[indentStack.length - 1].target;
    const isCommentOnly = trimmed.startsWith('#');
    const isSiblingClause = /^(elif\b|else\s*:|except\b|finally\s*:)/.test(trimmed);

    if (parenDepth > 0) {
      // Continuation lines inside open `(...)`, `[...]`, `{...}` stay aligned at base level + 1
      targetLevel = indentStack[indentStack.length - 1].target + 1;
    } else if (expectSuiteIndentFromRaw !== null) {
      if (rawWidth > expectSuiteIndentFromRaw) {
        indentStack.push({ raw: rawWidth, target: expectSuiteTargetLevel });
        targetLevel = expectSuiteTargetLevel;
      } else if (!isCommentOnly && !isSiblingClause) {
        // Recover missing indentation immediately after a `:` block header (e.g. `def f():\nreturn 1`)
        indentStack.push({ raw: expectSuiteIndentFromRaw + 4, target: expectSuiteTargetLevel });
        targetLevel = expectSuiteTargetLevel;
      } else {
        while (indentStack.length > 1 && rawWidth < indentStack[indentStack.length - 1].raw) {
          indentStack.pop();
        }
        targetLevel = indentStack[indentStack.length - 1].target;
      }
      expectSuiteIndentFromRaw = null;
    } else {
      while (indentStack.length > 1 && rawWidth < indentStack[indentStack.length - 1].raw) {
        indentStack.pop();
      }
      targetLevel = indentStack[indentStack.length - 1].target;
    }

    const prevParenDepth = parenDepth;
    const { formattedLine, endParenDepth, endsWithBlockColon } = formatPythonLineSpacing(
      trimmed,
      prevParenDepth
    );
    parenDepth = endParenDepth;

    outputLines.push(`${repeatIndent(targetLevel)}${formattedLine}`);

    if (tripleQuoteToggle) {
      inMultilineDelimiter = tripleQuoteToggle;
    }

    if (endsWithBlockColon && !inMultilineDelimiter) {
      expectSuiteIndentFromRaw = rawWidth;
      expectSuiteTargetLevel = targetLevel + 1;
    }
  }

  while (outputLines.length > 0 && outputLines[outputLines.length - 1] === '') {
    outputLines.pop();
  }

  const trailingNewline = normalizedNewlines.endsWith('\n') && outputLines.length > 0 ? '\n' : '';
  return `${outputLines.join('\n')}${trailingNewline}`;
}

/**
 * Formats Java source code while preserving strings, chars, text blocks, comments,
 * generic `<...>` angle brackets, annotations, and incomplete/work-in-progress snippets.
 */
export function formatJavaCode(source: string): string {
  const normalized = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  type Token =
    | { kind: 'newline' }
    | { kind: 'lineComment'; text: string }
    | { kind: 'blockComment'; text: string }
    | { kind: 'string'; text: string }
    | { kind: 'lbrace' }
    | { kind: 'rbrace' }
    | { kind: 'semi' }
    | { kind: 'code'; text: string };

  const tokens: Token[] = [];
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];

    if (ch === '\n') {
      tokens.push({ kind: 'newline' });
      i += 1;
      continue;
    }

    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }

    if (normalized.startsWith('//', i)) {
      const nl = normalized.indexOf('\n', i);
      const end = nl === -1 ? normalized.length : nl;
      tokens.push({ kind: 'lineComment', text: normalized.slice(i, end).trimEnd() });
      i = end;
      continue;
    }

    if (normalized.startsWith('/*', i)) {
      const closeIdx = normalized.indexOf('*/', i + 2);
      const end = closeIdx === -1 ? normalized.length : closeIdx + 2;
      tokens.push({ kind: 'blockComment', text: normalized.slice(i, end) });
      i = end;
      continue;
    }

    // Java text blocks `"""..."""`
    if (normalized.startsWith('"""', i)) {
      let j = i + 3;
      while (j < normalized.length) {
        if (normalized[j] === '\\') {
          j += 2;
          continue;
        }
        if (normalized.startsWith('"""', j)) {
          j += 3;
          break;
        }
        j += 1;
      }
      tokens.push({ kind: 'string', text: normalized.slice(i, j) });
      i = j;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      let j = i + 1;
      while (j < normalized.length) {
        if (normalized[j] === '\\') {
          j += 2;
          continue;
        }
        if (normalized[j] === quote || normalized[j] === '\n') {
          if (normalized[j] === quote) j += 1;
          break;
        }
        j += 1;
      }
      tokens.push({ kind: 'string', text: normalized.slice(i, j) });
      i = j;
      continue;
    }

    if (ch === '{') {
      tokens.push({ kind: 'lbrace' });
      i += 1;
      continue;
    }

    if (ch === '}') {
      tokens.push({ kind: 'rbrace' });
      i += 1;
      continue;
    }

    if (ch === ';') {
      tokens.push({ kind: 'semi' });
      i += 1;
      continue;
    }

    // Collect contiguous code fragment until whitespace/comment/string/brace/semi/newline
    let j = i;
    while (j < normalized.length) {
      const c = normalized[j];
      if (
        c === '\n' ||
        c === ' ' ||
        c === '\t' ||
        c === '{' ||
        c === '}' ||
        c === ';' ||
        c === '"' ||
        c === "'" ||
        normalized.startsWith('//', j) ||
        normalized.startsWith('/*', j)
      ) {
        break;
      }
      j += 1;
    }
    tokens.push({ kind: 'code', text: normalized.slice(i, j) });
    i = j;
  }

  const lines: string[] = [];
  let currentLine = '';
  let braceDepth = 0;
  let parenDepth = 0;
  let genericAngleDepth = 0;
  let consecutiveNewlines = 0;

  const isJavaControlKeyword = (word: string) =>
    word === 'if' ||
    word === 'for' ||
    word === 'while' ||
    word === 'switch' ||
    word === 'catch' ||
    word === 'synchronized';

  const appendCodeSpacing = (existing: string, fragment: string): string => {
    let out = existing;
    for (let k = 0; k < fragment.length; k += 1) {
      const ch = fragment[k];
      if (ch === '(') {
        const lastWordMatch = out.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
        if (lastWordMatch && isJavaControlKeyword(lastWordMatch[1])) {
          out += ' (';
        } else {
          out += '(';
        }
        parenDepth += 1;
      } else if (ch === ')') {
        out = out.trimEnd() + ')';
        parenDepth = Math.max(0, parenDepth - 1);
      } else if (ch === ',') {
        out = out.trimEnd() + ', ';
      } else if (ch === '[' || ch === ']') {
        if (ch === '[') out = out.trimEnd();
        out += ch;
      } else {
        // Multi-char operators inside compact token fragments (e.g., `x=1+2` or `i<n` or `i++`)
        const two = fragment.slice(k, k + 2);
        const three = fragment.slice(k, k + 3);
        if (three === '>>>' || three === '<<=' || three === '>>=') {
          out = `${out.trimEnd()} ${three} `;
          k += 2;
        } else if (
          two === '++' ||
          two === '--' ||
          two === '::' ||
          two === '->'
        ) {
          out += two === '->' ? ` -> ` : two;
          k += 1;
        } else if (two === '>>') {
          if (genericAngleDepth > 0 || /[A-Za-z_>?]$/.test(out.trimEnd())) {
            genericAngleDepth = Math.max(0, genericAngleDepth - 2);
            out = `${out.trimEnd()}>>`;
          } else {
            out = `${out.trimEnd()} >> `;
          }
          k += 1;
        } else if (
          two === '==' ||
          two === '!=' ||
          two === '<=' ||
          two === '>=' ||
          two === '&&' ||
          two === '||' ||
          two === '+=' ||
          two === '-=' ||
          two === '*=' ||
          two === '/=' ||
          two === '%=' ||
          two === '<<'
        ) {
          out = `${out.trimEnd()} ${two} `;
          k += 1;
        } else if (ch === '<') {
          const beforeLt = out.trimEnd();
          const isGenericStart =
            genericAngleDepth > 0 ||
            /(?:[A-Z][A-Za-z0-9_]*|\.|extends|super)$/.test(beforeLt);
          if (isGenericStart) {
            genericAngleDepth += 1;
            out += '<';
          } else {
            out = `${beforeLt} < `;
          }
        } else if (ch === '>') {
          if (genericAngleDepth > 0) {
            genericAngleDepth = Math.max(0, genericAngleDepth - 1);
            out += '>';
          } else {
            out = `${out.trimEnd()} > `;
          }
        } else if (ch === '=' || ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%') {
          const prevChar = out.trimEnd().slice(-1);
          const nextChar = fragment[k + 1] || '';
          const isExponent =
            (ch === '+' || ch === '-') &&
            (prevChar === 'e' || prevChar === 'E') &&
            /[0-9.]/.test(out.trimEnd().slice(-2, -1));
          const isUnarySign =
            (ch === '+' || ch === '-') &&
            !isExponent &&
            (prevChar === '' ||
              prevChar === '(' ||
              prevChar === '[' ||
              prevChar === ',' ||
              prevChar === '=' ||
              prevChar === ':' ||
              prevChar === '?' ||
              prevChar === '!' ||
              prevChar === '<' ||
              prevChar === '>' ||
              /[+\-*/%&|^]/.test(prevChar));
          const isImportWildcard = ch === '*' && prevChar === '.';

          if (isExponent || isUnarySign || isImportWildcard) {
            out += ch;
          } else {
            out = `${out.trimEnd()} ${ch} `;
            if (nextChar === ' ') k += 1;
          }
        } else {
          out += ch;
        }
      }
    }
    return out;
  };

  const flushLine = (depthOverride?: number) => {
    const trimmed = currentLine.trim();
    currentLine = '';
    genericAngleDepth = 0;
    if (!trimmed) return;
    const indentLevel = depthOverride !== undefined ? depthOverride : braceDepth;
    lines.push(`${repeatIndent(indentLevel)}${trimmed}`);
  };

  for (let idx = 0; idx < tokens.length; idx += 1) {
    const tok = tokens[idx];
    const nextTok = tokens[idx + 1];

    if (tok.kind === 'newline') {
      if (currentLine.trim().length > 0) {
        flushLine();
        consecutiveNewlines = 1;
      } else {
        consecutiveNewlines += 1;
        // Preserve a single intentional blank line inside code
        if (consecutiveNewlines === 2 && lines.length > 0 && lines[lines.length - 1] !== '') {
          lines.push('');
        }
      }
      continue;
    }

    consecutiveNewlines = 0;

    if (tok.kind === 'lbrace') {
      const trimmed = currentLine.trimEnd();
      currentLine = trimmed ? `${trimmed} {` : '{';
      flushLine(braceDepth);
      braceDepth += 1;
      continue;
    }

    if (tok.kind === 'rbrace') {
      if (currentLine.trim().length > 0) {
        flushLine(braceDepth);
      }
      braceDepth = Math.max(0, braceDepth - 1);
      // Keep `} else`, `} catch`, `} finally`, `};` cleanly attached on the same line
      if (
        nextTok &&
        ((nextTok.kind === 'code' && /^(else|catch|finally|while)\b/.test(nextTok.text)) ||
          nextTok.kind === 'semi')
      ) {
        currentLine = '}';
      } else {
        currentLine = '}';
        flushLine(braceDepth);
      }
      continue;
    }

    if (tok.kind === 'semi') {
      currentLine = `${currentLine.trimEnd()};`;
      if (parenDepth === 0) {
        // Keep trailing same-line `// comment` attached if directly following `;` before newline
        if (nextTok && nextTok.kind === 'lineComment') {
          currentLine += ` ${nextTok.text}`;
          idx += 1;
        }
        flushLine(braceDepth);
      } else {
        currentLine += ' ';
      }
      continue;
    }

    if (tok.kind === 'lineComment') {
      if (currentLine.trim().length > 0) {
        currentLine = `${currentLine.trimEnd()}  ${tok.text}`;
      } else {
        currentLine = tok.text;
      }
      flushLine(braceDepth);
      continue;
    }

    if (tok.kind === 'blockComment') {
      if (currentLine.trim().length > 0 && !currentLine.endsWith(' ')) {
        currentLine += ' ';
      }
      currentLine += tok.text;
      if (tok.text.includes('\n')) {
        flushLine(braceDepth);
      }
      continue;
    }

    if (tok.kind === 'string') {
      if (currentLine.length > 0 && !/[([=+\-*/%,:!&|^<> ]$/.test(currentLine)) {
        currentLine += ' ';
      }
      currentLine += tok.text;
      continue;
    }

    // Normal code fragment
    const needsSpace =
      currentLine.length > 0 &&
      !/[([.@!\s]$/.test(currentLine) &&
      !/^[)\],;.([]/.test(tok.text);

    if (needsSpace && !currentLine.endsWith(' ')) {
      currentLine += ' ';
    }
    currentLine = appendCodeSpacing(currentLine, tok.text);
  }

  if (currentLine.trim().length > 0) {
    flushLine(braceDepth);
  }

  while (lines.length > 0 && lines[0] === '') {
    lines.shift();
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const cleanLines = lines.map((line) => line.replace(/[ \t]+$/g, ''));
  const trailingNewline = normalized.endsWith('\n') && cleanLines.length > 0 ? '\n' : '';
  return `${cleanLines.join('\n')}${trailingNewline}`;
}

export function formatSourceCode(source: string, canonicalLanguage: string): CodeFormatResult {
  if (!source || !source.trim()) {
    return {
      formatted: source,
      changed: false,
      supported: canonicalLanguage === 'python' || canonicalLanguage === 'java',
      empty: true,
    };
  }

  if (canonicalLanguage === 'python') {
    const formatted = formatPythonCode(source);
    return {
      formatted,
      changed: formatted !== source,
      supported: true,
      empty: false,
    };
  }

  if (canonicalLanguage === 'java') {
    const formatted = formatJavaCode(source);
    return {
      formatted,
      changed: formatted !== source,
      supported: true,
      empty: false,
    };
  }

  return {
    formatted: source,
    changed: false,
    supported: false,
    empty: false,
  };
}
