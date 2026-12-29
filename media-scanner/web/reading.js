// What Claude is asked when it looks at a frame, and how its answer is checked.
// Shared by the hosted page and the server.

export const KINDS = ['book', 'cd', 'dvd', 'bluray', 'vinyl', 'game', 'other'];

export const readingPrompt = (width, height) => `This is one frame from a live camera held over someone's books, CDs, DVDs, games or records. It shows front covers, spines, or both. The image is ${width} x ${height} pixels.

First find every cover and spine, left to right, then top to bottom. Then look at each one in turn for its title and name, including small print, hand-drawn or decorative lettering, and lettering that runs sideways or upside down. If only part of a title is legible, use the name, the cover art and what is legible to work out which published work it is. Leave an item out only when you cannot tell what it is, or the work you have in mind does not fit the letters you can see.

For each item give:
- title: the published title, without format or edition words
- creator: the author, artist or director. Fill it in when you know the work; otherwise use ""
- kind: ${KINDS.join(', ')}. Judge by the case: records are large and square, CD cases small and square, DVD and Blu-ray cases tall
- box: the edges of that item's cover or spine, in pixels of this image`;

/** For the hosted page, which has no schema option. */
export const READING_FORMAT = `

Reply with only JSON in this shape, and {"items": []} when nothing is readable:
{"items": [{"title": "Dummy", "creator": "Portishead", "kind": "cd", "box": {"left": 40, "top": 60, "right": 400, "bottom": 410}}]}`;

const object = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const integer = { type: 'integer' }, string = { type: 'string' };
export const READING_SCHEMA = object({
  items: {
    type: 'array',
    items: object({
      title: string, creator: string, kind: { type: 'string', enum: KINDS },
      box: object({ left: integer, top: integer, right: integer, bottom: integer }),
    }),
  },
});

export const cleanText = (s, max = 200) => (typeof s === 'string' ? s.trim().slice(0, max) : '');
export const cleanKind = (k) => (KINDS.includes(k) ? k : 'other');

/** Keep only well-formed items, with a box inside the image or none at all. */
export function cleanReading(raw, width, height) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : [];
  return list.slice(0, 80).map((r) => {
    const clamp = (n, max) => Math.min(Math.max(Math.round(Number(n)), 0), max);
    const b = r?.box ?? {};
    const box = { left: clamp(b.left, width), top: clamp(b.top, height), right: clamp(b.right, width), bottom: clamp(b.bottom, height) };
    const usable = box.right - box.left >= 12 && box.bottom - box.top >= 12; // false for NaN too
    return { title: cleanText(r?.title), creator: cleanText(r?.creator), kind: cleanKind(r?.kind), box: usable ? box : null };
  }).filter((r) => r.title);
}
