// Fastest nested JSON flattener to dotted CSV.
//
// One JSON.parse, then a walk over the rows that interns every dotted
// column path in a trie: each trie node stands for one key on the way
// down, so a leaf's column name is built once, the first time its path
// is seen, and every later row reaches its column index by property
// lookups alone. A dotted key and the same nested path land on
// different trie nodes but share one column through the name map.
// Cells are stored flat (column index + finished CSV text) and emitted
// through one reusable dense row array, in chunks.
//
// This lives in main.mjs behind a one-line main.ts shim: Node's type
// stripping for .ts files costs far more startup CPU than loading a
// plain .mjs module, and least CPU time wins.
import { readFileSync, readdirSync, openSync, writeSync, closeSync } from 'node:fs';

const inDir = process.argv[2] || '/input';
const outDir = process.argv[3] || '/output';
const file = readdirSync(inDir)[0];
const id = file.endsWith('.in') ? file.slice(0, -3) : file;
const rows = JSON.parse(readFileSync(inDir + '/' + file, 'utf8'));

// A field is quoted exactly when it holds a comma, a double quote, a
// line feed or a carriage return; inner quotes are doubled. Four
// indexOf scans beat a regex test on the short strings that dominate.
function quote(s) {
  return s.indexOf(',') >= 0 || s.indexOf('"') >= 0 ||
      s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0
    ? '"' + s.replaceAll('"', '""') + '"'
    : s;
}

// Trie node: c = provisional column index (-1 until a leaf names it),
// k = children by key (null-prototype, so __proto__ is an ordinary
// key), n = the dotted column name of this path.
const root = { c: -1, k: Object.create(null), n: '' };
const names = [];
const byName = Object.create(null);
const colOf = [];
const cellOf = [];
const rowStart = [0];

function walk(obj, node) {
  for (const key in obj) {
    const v = obj[key];
    let child = node.k[key];
    if (child === undefined) {
      child = { c: -1, k: null, n: node.n === '' ? key : node.n + '.' + key };
      node.k[key] = child;
    }
    const t = typeof v;
    if (t === 'object' && v !== null && !Array.isArray(v)) {
      if (child.k === null) child.k = Object.create(null);
      walk(v, child);
    } else {
      if (child.c < 0) {
        let c = byName[child.n];
        if (c === undefined) {
          c = names.length;
          byName[child.n] = c;
          names.push(child.n);
        }
        child.c = c;
      }
      let cell;
      if (t === 'string') cell = quote(v);
      else if (t === 'number') cell = '' + v;
      else if (t === 'boolean') cell = v ? 'true' : 'false';
      else if (v === null) cell = '';
      else {
        // Array: compact JSON text. It can hold a comma or a quote,
        // never a literal line break (JSON escapes those), so those
        // two are the only quoting triggers to check.
        const s = JSON.stringify(v);
        cell = s.indexOf(',') >= 0 || s.indexOf('"') >= 0
          ? '"' + s.replaceAll('"', '""') + '"'
          : s;
      }
      colOf.push(child.c);
      cellOf.push(cell);
    }
  }
}

for (let r = 0; r < rows.length; r++) {
  walk(rows[r], root);
  rowStart.push(colOf.length);
}

// Header order is JavaScript's default string sort (UTF-16 units).
const sorted = names.slice().sort();
const remap = new Int32Array(names.length);
for (let pos = 0; pos < sorted.length; pos++) remap[byName[sorted[pos]]] = pos;

const fd = openSync(outDir + '/' + id + '.out', 'w');
const parts = [sorted.map(quote).join(',')];
const dense = new Array(names.length).fill('');
for (let r = 0; r < rows.length; r++) {
  const from = rowStart[r];
  const to = rowStart[r + 1];
  for (let j = from; j < to; j++) {
    const p = remap[colOf[j]];
    colOf[j] = p;
    dense[p] = cellOf[j];
  }
  parts.push(dense.join(','));
  for (let j = from; j < to; j++) dense[colOf[j]] = '';
  // Flush in chunks: one giant output string costs more to build and
  // encode than a few hundred-row pieces written as they fill.
  if (parts.length >= 512) {
    writeSync(fd, parts.join('\n') + '\n');
    parts.length = 0;
  }
}
if (parts.length > 0) writeSync(fd, parts.join('\n') + '\n');
closeSync(fd);
