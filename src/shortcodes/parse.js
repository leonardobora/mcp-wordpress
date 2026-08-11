// @ts-check

/**
 * Tokenize WordPress shortcodes without treating escaped [[tags]] as real and
 * without terminating an opening tag on ] inside a quoted attribute.
 * Nested shortcodes are returned individually in source order.
 * @param {string} content
 * @param {string} [filterTag]
 */
export function parseShortcodes(content, filterTag) {
  const tokens = tokenize(content);
  /** @type {any[]} */
  const stack = [];
  /** @type {any[]} */
  const results = [];
  for (const token of tokens) {
    if (token.closing) {
      const stackIndex = findOpening(stack, token.tag);
      if (stackIndex === -1) continue;
      const opening = stack[stackIndex];
      stack.splice(stackIndex, 1);
      results.push(toResult(content, opening, token));
      continue;
    }
    if (token.selfClosing) results.push(toResult(content, token, null));
    else stack.push(token);
  }
  for (const opening of stack) results.push(toResult(content, opening, null));
  return results
    .filter((shortcode) => !filterTag || shortcode.tag.toLowerCase() === filterTag.toLowerCase())
    .sort((left, right) => left.index - right.index);
}

/** Parse named shortcode attributes, including hyphenated keys. */
/** @param {string} source */
export function parseAttrs(source) {
  /** @type {Record<string,string>} */
  const attrs = {};
  let cursor = 0;
  while (cursor < source.length) {
    while (/\s|\//.test(source[cursor] ?? "")) cursor += 1;
    if (cursor >= source.length) break;
    const start = cursor;
    while (cursor < source.length && !/[\s=]/.test(source[cursor])) cursor += 1;
    const key = source.slice(start, cursor);
    if (!/^[A-Za-z_:][A-Za-z0-9_:.-]*$/.test(key)) {
      cursor += 1;
      continue;
    }
    while (/\s/.test(source[cursor] ?? "")) cursor += 1;
    if (source[cursor] !== "=") {
      attrs[key] = "";
      continue;
    }
    cursor += 1;
    while (/\s/.test(source[cursor] ?? "")) cursor += 1;
    const quote = source[cursor] === '"' || source[cursor] === "'" ? source[cursor++] : null;
    const valueStart = cursor;
    if (quote) {
      while (cursor < source.length && source[cursor] !== quote) cursor += 1;
      attrs[key] = source.slice(valueStart, cursor);
      if (source[cursor] === quote) cursor += 1;
    } else {
      while (cursor < source.length && !/\s/.test(source[cursor])) cursor += 1;
      attrs[key] = source.slice(valueStart, cursor).replace(/\/$/, "");
    }
  }
  return attrs;
}

/** @param {string} content */
function tokenize(content) {
  /** @type {any[]} */
  const tokens = [];
  let cursor = 0;
  while (cursor < content.length) {
    const start = content.indexOf("[", cursor);
    if (start === -1) break;
    if (content[start + 1] === "[") {
      const escapedEnd = content.indexOf("]]", start + 2);
      cursor = escapedEnd === -1 ? start + 2 : escapedEnd + 2;
      continue;
    }
    const end = findClosingBracket(content, start + 1);
    if (end === -1) break;
    const body = content.slice(start + 1, end);
    const match = body.match(/^\s*(\/)?([A-Za-z_][A-Za-z0-9_-]*)([\s\S]*?)\s*$/);
    if (match) {
      const closing = Boolean(match[1]);
      const remainder = match[3] ?? "";
      tokens.push({
        tag: match[2], start, end: end + 1, closing,
        selfClosing: !closing && /\/\s*$/.test(remainder),
        attrsSource: closing ? "" : remainder.replace(/\/\s*$/, ""),
      });
    }
    cursor = end + 1;
  }
  return tokens;
}

/** @param {string} content @param {number} cursor */
function findClosingBracket(content, cursor) {
  /** @type {string|null} */
  let quote = null;
  for (; cursor < content.length; cursor += 1) {
    const char = content[cursor];
    if (quote) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") quote = char;
    else if (char === "]") return cursor;
  }
  return -1;
}

/** @param {any[]} stack @param {string} tag */
function findOpening(stack, tag) {
  for (let index = stack.length - 1; index >= 0; index -= 1) {
    if (stack[index].tag.toLowerCase() === tag.toLowerCase()) return index;
  }
  return -1;
}

/** @param {string} content @param {any} opening @param {any|null} closing */
function toResult(content, opening, closing) {
  const end = closing?.end ?? opening.end;
  return {
    tag: opening.tag,
    attrs: parseAttrs(opening.attrsSource),
    innerContent: closing ? content.slice(opening.end, closing.start) : null,
    raw: content.slice(opening.start, end),
    index: opening.start,
    end,
    enclosing: Boolean(closing),
    selfClosing: opening.selfClosing,
  };
}
