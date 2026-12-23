// Three way merge of whole top level blocks.
// It returns null whenever the result could surprise someone, so the caller must not offer it.

// Limit for the comparison table (cells), so a huge change cannot freeze the page.
const MAX_CELLS = 1_000_000;

export function combine(base, saved, mine) {
  if (![base, saved, mine].every(Array.isArray)) return null;

  const idOf = blockIds();
  const [baseIds, savedIds, mineIds] = [base, saved, mine].map((blocks) => blocks.map(idOf));
  if (sameList(baseIds, savedIds)) return [...mine];
  if (sameList(baseIds, mineIds)) return [...saved];

  const savedChanges = findChanges(baseIds, savedIds, saved);
  const mineChanges = findChanges(baseIds, mineIds, mine);
  if (!savedChanges || !mineChanges) return null;
  if (savedChanges.some((a) => mineChanges.some((b) => clash(a, b)))) return null;

  const result = applyChanges(base, [...savedChanges, ...mineChanges]);
  // The editor needs at least one block, and two people emptying a document together is odd.
  return result.length ? result : null;
}

// Equal blocks get the same number, whatever the order of their keys.
function blockIds() {
  const seen = new Map();
  return (block) => {
    const key = JSON.stringify(block, sortKeys);
    if (!seen.has(key)) seen.set(key, seen.size);
    return seen.get(key);
  };
}

function sortKeys(_key, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)));
}

function sameList(a, b) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

// Lists the regions of base that one side changed, or null if they are not certain.
// Each region is { start, end, blocks }: base[start..end) was replaced by blocks.
function findChanges(baseIds, sideIds, side) {
  let start = 0;
  let baseEnd = baseIds.length;
  let sideEnd = sideIds.length;
  while (start < baseEnd && start < sideEnd && baseIds[start] === sideIds[start]) start++;
  while (baseEnd > start && sideEnd > start && baseIds[baseEnd - 1] === sideIds[sideEnd - 1]) {
    baseEnd--;
    sideEnd--;
  }

  const rows = baseEnd - start;
  const width = sideEnd - start + 1;
  if ((rows + 1) * width > MAX_CELLS) return null;

  // common[i * width + j] is the longest common sequence from those two positions to the end.
  const common = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = width - 2; j >= 0; j--) {
      const cell = i * width + j;
      common[cell] =
        baseIds[start + i] === sideIds[start + j]
          ? common[cell + width + 1] + 1
          : Math.max(common[cell + width], common[cell + 1]);
    }
  }

  if (!isOnlyAlignment(baseIds, sideIds, start, rows, width, common)) return null;

  const changes = [];
  const removed = new Set();
  const inserted = new Set();
  let i = 0;
  let j = 0;
  while (i < rows || j < width - 1) {
    const [fromBase, fromSide] = [i, j];
    while (i < rows || j < width - 1) {
      if (i < rows && j < width - 1 && baseIds[start + i] === sideIds[start + j]) break;
      const cell = i * width + j;
      if (j === width - 1 || (i < rows && common[cell + width] >= common[cell + 1])) i++;
      else j++;
    }
    if (i > fromBase || j > fromSide) {
      const change = {
        start: start + fromBase,
        end: start + i,
        blocks: side.slice(start + fromSide, start + j),
      };
      const gone = baseIds.slice(change.start, change.end);
      const added = sideIds.slice(start + fromSide, start + j);
      // If a kept neighbor also appears inside the change, the change could sit in two places.
      const neighbors = [baseIds[change.start - 1], baseIds[change.end]];
      if ([...gone, ...added].some((id) => neighbors.includes(id))) return null;
      gone.forEach((id) => removed.add(id));
      added.forEach((id) => inserted.add(id));
      changes.push(change);
    }
    // Skip the blocks that both versions share.
    while (i < rows && j < width - 1 && baseIds[start + i] === sideIds[start + j]) {
      i++;
      j++;
    }
  }

  // Removed in one place and inserted in another means that the block was moved.
  for (const id of removed) if (inserted.has(id)) return null;
  return changes;
}

// True when there is a single way to line up the two versions.
// Every pair of equal blocks that belongs to some best alignment is counted. If there are more
// pairs than the length of one alignment, another one exists and the change is ambiguous.
function isOnlyAlignment(baseIds, sideIds, start, rows, width, common) {
  let pairs = 0;
  let above = new Uint32Array(width); // longest common sequence before each position
  for (let i = 0; i < rows; i++) {
    const current = new Uint32Array(width);
    for (let j = 0; j < width - 1; j++) {
      const equal = baseIds[start + i] === sideIds[start + j];
      if (equal && above[j] + 1 + common[(i + 1) * width + j + 1] === common[0]) pairs++;
      current[j + 1] = equal ? above[j] + 1 : Math.max(above[j + 1], current[j]);
    }
    above = current;
  }
  return pairs === common[0];
}

function clash(a, b) {
  const [first, second] = a.start < b.start || (a.start === b.start && a.end <= b.end) ? [a, b] : [b, a];
  if (first.end !== second.start) return first.end > second.start;
  // They touch. The order is only clear when both replace blocks and neither adds extra ones.
  return [first, second].some((c) => c.start === c.end || c.blocks.length > c.end - c.start);
}

function applyChanges(base, changes) {
  const result = [];
  let position = 0;
  for (const change of changes.sort((a, b) => a.start - b.start)) {
    result.push(...base.slice(position, change.start), ...change.blocks);
    position = change.end;
  }
  return [...result, ...base.slice(position)];
}
