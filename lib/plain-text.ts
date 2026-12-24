// Record text comes from third-party institutions through DigitalNZ, and some of it is HTML
// (`<p>…&nbsp;</p>`), sometimes escaped twice (`&lt;p&gt;`). The page shows it as plain text, so
// tags and entities are cleaned here.

// Tags that can sit inside a word, so they are removed without leaving a space.
const INLINE_TAGS = new Set(
  "a abbr b bdi bdo cite code del dfn em font i ins kbd mark q s samp small span strong sub sup u var wbr".split(" "),
);
// Every other HTML tag a record is likely to hold. They separate words, so they leave a space.
// `o:p` is the paragraph tag Microsoft Word leaves in pasted text. `script` and `style` are here for
// a stray closing tag, since a whole element goes with its contents first.
const BLOCK_TAGS = new Set(
  (
    "address area article aside audio base blockquote body br button canvas caption center col colgroup " +
    "dd details dialog div dl dt embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header " +
    "hr html iframe img input label legend li link main map meta nav noscript o:p object ol option p param " +
    "picture pre script section select source style summary svg table tbody td textarea tfoot th thead time " +
    "title tr track ul video"
  ).split(" "),
);
// Anything shaped like a tag: `<name>`, `</name>`, `<name/>`, or `<name ...>` whose attribute text
// has an `=`. Only known names are removed, so text such as `<jane@example.org>`,
// `<Untitled photograph>` or `<a collection donated 1950>` stays.
const TAG = /<\/?([a-z][a-z0-9]*(?::[a-z]+)?)(?:\s[^<>=]*=[^<>]*|\s*)\/?>/gi;
// Script and style elements are removed with what is inside them. An opening tag with no closing
// tag after it is removed on its own, as a block tag, so the text after it stays.
const SCRIPT = /<script\b[^<>]*>[\s\S]*?<\/script\s*>/gi;
const SCRIPT_END = /<\/script\s*>/gi;
const STYLE = /<style\b[^<>]*>[\s\S]*?<\/style\s*>/gi;
const STYLE_END = /<\/style\s*>/gi;
// Comments, with their contents. A `<!--` with no `-->` after it is removed on its own.
const COMMENT = /<!--[\s\S]*?-->/g;
// Markers whose contents stay: an unclosed comment, CDATA, and a doctype.
const MARKER = /<!--|<!\[CDATA\[|\]\]>|<!doctype[^<>]*>/gi;
// Some records lost the `&` of `&nbsp;` upstream, or escaped it again.
const BROKEN_NBSP = /&(?:amp;)*nbsp;|nbsp;/gi;
// Something shaped like an entity. Anything else after an `&` is kept as written.
const ENTITY = /&(?:#[0-9]+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi;
// Text escaped several times upstream (`&amp;amp;lt;`) is decoded up to this many times.
const DECODE_PASSES = 3;

/** End of the last match of `pattern` in `text`, or 0. Lazy matches run only up to there,
 * because one from an opening tag with no end after it would scan to the end of the text. */
function endOfLast(text: string, pattern: RegExp): number {
  let end = 0;
  for (const match of text.matchAll(pattern)) end = match.index + match[0].length;
  return end;
}

/** Applies `replace` to `text` up to the last `closing` match, and leaves the rest as it is. */
function upToLast(text: string, closing: RegExp, replace: (head: string) => string): string {
  const end = endOfLast(text, closing);
  return end === 0 ? text : replace(text.slice(0, end)) + text.slice(end);
}

let parser: DOMParser | undefined;
const decoded = new Map<string, string>();

/** Decodes one entity such as `&amp;`, or returns it unchanged if HTML has no such entity. */
function decodeEntity(entity: string): string {
  let text = decoded.get(entity);
  if (text === undefined) {
    // Only `&`, `#`, letters, digits and `;` reach the parser, so it can only make text.
    parser ??= new DOMParser();
    text = parser.parseFromString(entity, "text/html").body.textContent ?? entity;
    // HTML reads a few names without their `;`, so `&notes;` would become `¬es;`. A real entity
    // takes the `;` with it.
    if (text.endsWith(";") && entity !== "&semi;") text = entity;
    if (decoded.size >= 1000) decoded.clear();
    decoded.set(entity, text);
  }
  return text;
}

function stripTags(text: string): string {
  // Removing one tag can join the pieces of another (`<p<em>>`), so repeat until none is left.
  // The pass limit keeps deliberately nested text from taking long. Leftovers show as text.
  for (let before = "", pass = 0; before !== text && pass < 10; pass++) {
    before = text;
    text = upToLast(text, /-->/g, (head) => head.replace(COMMENT, ""));
    text = upToLast(text, SCRIPT_END, (head) => head.replace(SCRIPT, " "));
    text = upToLast(text, STYLE_END, (head) => head.replace(STYLE, " "));
    text = text
      .replace(MARKER, " ")
      .replace(TAG, (tag, name: string) => {
        const lower = name.toLowerCase();
        if (INLINE_TAGS.has(lower)) return "";
        return BLOCK_TAGS.has(lower) ? " " : tag;
      });
  }
  return text;
}

/** Turns record text that may hold HTML into one line of plain text. */
export function plainText(raw: string): string {
  let text = stripTags(raw);
  // Decoded text can hold markup that was escaped upstream, so strip again after each pass. The
  // result is only ever shown as text, never parsed as HTML.
  for (let pass = 0; pass < DECODE_PASSES; pass++) {
    text = text.replace(BROKEN_NBSP, " ");
    const next = text.replace(ENTITY, decodeEntity);
    if (next === text) break;
    text = stripTags(next);
  }
  return text.replace(/\s+/g, " ").trim();
}
