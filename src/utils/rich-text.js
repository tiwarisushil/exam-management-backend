/**
 * Allowlist sanitizer for the question editor's HTML.
 *
 * Question text is authored by teachers but rendered to every student, so it
 * is treated as untrusted. Only formatting tags survive, and they survive with
 * no attributes at all: no `style`, `href`, `src` or event handlers can get
 * through. Everything else is either dropped (tags) or escaped (stray `<`, `>`
 * and `&`). The same algorithm runs in the browser
 * (frontend/src/lib/rich-text.js); this copy is the authority.
 */

const INLINE_TAGS = new Set(['b', 'strong', 'i', 'em', 'u', 'sub', 'sup', 'br']);
const BLOCK_TAGS = new Set(['p', 'ul', 'ol', 'li']);
const VOID_TAGS = new Set(['br']);

// Editors emit <div> for new lines; store them as paragraphs.
const RENAME = new Map([['div', 'p']]);

const DROP_WITH_CONTENT = /<(script|style|template|iframe|object|svg|math)\b[\s\S]*?<\/\1\s*>/gi;
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g;
const ENTITY = /&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#\d{1,7}|#x[0-9a-fA-F]{1,6});/y;

/**
 * @param {string} input   HTML from the editor
 * @param {{ inline?: boolean }} options  inline: no paragraphs or lists (options, captions)
 * @returns {{ html: string, text: string }}
 */
export function sanitizeRichText(input, { inline = false } = {}) {
  const source = String(input ?? '')
    .replace(DROP_WITH_CONTENT, '')
    .replace(/<!--[\s\S]*?-->/g, '');

  const allowed = (name) => INLINE_TAGS.has(name) || (!inline && BLOCK_TAGS.has(name));
  const open = [];
  let html = '';
  let last = 0;

  for (const match of source.matchAll(TAG)) {
    html += escapeText(source.slice(last, match.index));
    last = match.index + match[0].length;

    const closing = match[1] === '/';
    const raw = match[2].toLowerCase();
    const name = RENAME.get(raw) ?? raw;

    if (inline && (raw === 'div' || raw === 'p') && closing) {
      // Inline fields flatten line breaks into spaces.
      html += ' ';
      continue;
    }
    if (!allowed(name)) continue;

    if (VOID_TAGS.has(name)) {
      if (!closing) html += inline ? ' ' : '<br>';
      continue;
    }

    if (!closing) {
      open.push(name);
      html += `<${name}>`;
    } else {
      // Close only what is open, innermost first, so the output is always balanced.
      const index = open.lastIndexOf(name);
      if (index === -1) continue;
      while (open.length > index) html += `</${open.pop()}>`;
    }
  }

  html += escapeText(source.slice(last));
  while (open.length > 0) html += `</${open.pop()}>`;

  html = tidy(html);
  return { html, text: toPlainText(html) };
}

/** Readable text for search, previews and emptiness checks. */
export function toPlainText(html) {
  return decodeEntities(
    String(html ?? '')
      .replace(/<(br|\/p|\/li)\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeText(text) {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '<') out += '&lt;';
    else if (char === '>') out += '&gt;';
    else if (char === '&') {
      ENTITY.lastIndex = index;
      out += ENTITY.test(text) ? '&' : '&amp;';
    } else out += char;
  }
  return out;
}

/** Drops formatting wrappers left empty by the editor, e.g. <b></b> or <p><br></p>. */
function tidy(html) {
  let previous;
  let current = html;
  do {
    previous = current;
    current = current
      .replace(/<(b|strong|i|em|u|sub|sup|li)><\/\1>/g, '')
      .replace(/<p>(\s|&nbsp;|<br>)*<\/p>/g, '')
      .replace(/<(ul|ol)><\/\1>/g, '');
  } while (current !== previous);
  return current.replace(/(<br>)+$/g, '').trim();
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body) => {
    if (body[0] === '#') {
      const code =
        body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : Number(body.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED[body.toLowerCase()] ?? whole;
  });
}
