// Words and characters of a document, or of a part of it

const segmenter = (granularity) => (globalThis.Intl?.Segmenter ? new Intl.Segmenter(undefined, { granularity }) : null);
const words = segmenter("word");
const letters = segmenter("grapheme");

function countWords(text) {
  if (!words) return text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{M}\p{N}]+)*/gu)?.length ?? 0;
  let total = 0;
  for (const part of words.segment(text)) if (part.isWordLike) total++;
  return total;
}

// An accent or an emoji can use several codes and still be one visible letter
function countLetters(text) {
  if (!/[^\u0000-\u02ff]/.test(text)) return text.length; // fast path, here each code is one letter
  if (!letters) return [...text.normalize("NFC")].length;
  let total = 0;
  for (const _ of letters.segment(text)) total++;
  return total;
}

export function countText(doc, from = 0, to = doc.content.size) {
  const total = { words: 0, characters: 0 };
  let text = "";
  const add = () => {
    if (!text) return;
    total.words += countWords(text);
    total.characters += countLetters(text);
    text = "";
  };
  doc.nodesBetween(Math.max(0, from), Math.min(to, doc.content.size), (node, position) => {
    // blocks and line breaks separate words, a change of format does not
    if (node.isText) text += node.text.slice(Math.max(0, from - position), Math.max(0, to - position));
    else add();
  });
  add();
  return total;
}
