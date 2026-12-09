// Reads a rate confirmation PDF: load number and total rate (gross).
// Light reader (no PDF library): inflates the page streams and collects the text
// drawn with Tj/TJ. Fast enough for Cloudflare's free CPU limit. PDFs that store
// text differently (scans, embedded CID fonts) give no text: the bot then asks.

const money = (s) => parseFloat(String(s).replace(/,/g, ""));

export function findRate(text) {
  const t = text.replace(/ /g, " ");
  const pick = (re) => {
    const vals = [...t.matchAll(re)].map((m) => money(m[1])).filter((v) => v >= 100 && v < 100000);
    return vals.length ? Math.max(...vals) : null;
  };
  // 1) a "Total ..." amount (Total USD, Total Rate, Total Carrier Pay, Total Charges ...)
  const total = pick(/\btotal\b\s*(?:carrier\s*)?(?:pay|rate|amount|charges?|cost|due|usd|freight)?\s*(?:usd)?\s*:?\s*(?:usd)?\s*\$\s?([\d,]+(?:\.\d{1,2})?)/gi);
  if (total) return total;
  // 2) line haul / freight / flat rate / carrier pay
  return pick(/\b(?:line\s?haul|freight(?:\scharges?)?|flat\srate|carrier\spay|agreed\srate|rate)\b\s*:?\s*\$\s?([\d,]+(?:\.\d{1,2})?)/gi);
}

export function findLoadNo(text) {
  const m = text.match(/\bload\s*(?:#|no\.?|number|id)\s*:?\s*([A-Z0-9][A-Z0-9-]{3,})/i);
  return m ? m[1] : null;
}

async function inflate(bytes) {
  const ds = new DecompressionStream("deflate");
  const w = ds.writable.getWriter();
  w.write(bytes).catch(() => {});
  w.close().catch(() => {});
  const buf = await new Response(ds.readable).arrayBuffer();
  return new Uint8Array(buf);
}
// One character per byte (indices match byte offsets). Native decoder when available.
let dec = null;
// (TextDecoder("latin1") measured slower here; manual conversion is used.)
const latin1 = (u8) => {
  if (dec) return dec.decode(u8);
  let s = ""; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return s;
};

// Text shown by a content stream: literal strings of Tj / TJ / ' / ", one line per text position change.
export function contentText(c) {
  let out = "", line = "", pending = [], i = 0;
  const flush = () => { if (line.trim()) out += line.trim() + "\n"; line = ""; };
  while (i < c.length) {
    const ch = c[i];
    if (ch === "(") {
      let depth = 1, s = ""; i++;
      while (i < c.length && depth) {
        const x = c[i];
        if (x === "\\") {
          const n = c[i + 1];
          if (/[0-7]/.test(n)) { const o = c.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0]; s += String.fromCharCode(parseInt(o, 8)); i += 1 + o.length; continue; }
          s += { n: "\n", r: "", t: " ", b: "", f: "" }[n] ?? n; i += 2; continue;
        }
        if (x === "(") depth++;
        if (x === ")" && --depth === 0) { i++; break; }
        s += x; i++;
      }
      pending.push(s);
      continue;
    }
    if (ch === "-" || /[0-9.]/.test(ch)) { // TJ spacing: big negative gap = a space
      const m = c.slice(i, i + 12).match(/^-?[0-9.]+/);
      if (m) { if (pending.length && parseFloat(m[0]) < -200) pending.push(" "); i += m[0].length; continue; }
    }
    if (/[A-Za-z'"*]/.test(ch)) {
      const m = c.slice(i, i + 3).match(/^(?:Tj|TJ|Td|TD|Tm|T\*|ET|BT|'|")/);
      if (m) {
        const op = m[0];
        if (op === "Tj" || op === "TJ" || op === "'" || op === '"') { if (op !== "Tj" && op !== "TJ") flush(); line += (line && !line.endsWith(" ") ? " " : "") + pending.join(""); pending = []; }
        else { flush(); pending = []; }
        i += op.length; continue;
      }
    }
    i++;
  }
  flush();
  return out;
}

// Byte search (no full-file string: PDFs carry megabytes of images).
const STREAM = [115, 116, 114, 101, 97, 109]; // "stream"
function findStream(b, from) {
  for (let i = b.indexOf(115, from); i >= 0 && i < b.length - 6; i = b.indexOf(115, i + 1)) {
    let ok = true;
    for (let k = 1; k < 6; k++) if (b[i + k] !== STREAM[k]) { ok = false; break; }
    if (!ok) continue;
    if (i >= 3 && b[i - 3] === 101 && b[i - 2] === 110 && b[i - 1] === 100) continue; // "endstream"
    let start = i + 6;
    if (b[start] === 13) start++;
    if (b[start] !== 10) continue;
    return { at: i, start: start + 1 };
  }
  return null;
}
function findEnd(b, from) { // "endstream"
  const E = [101, 110, 100, 115, 116, 114, 101, 97, 109];
  for (let i = b.indexOf(101, from); i >= 0; i = b.indexOf(101, i + 1)) {
    let ok = true;
    for (let k = 1; k < 9; k++) if (b[i + k] !== E[k]) { ok = false; break; }
    if (ok) return i;
  }
  return -1;
}

export async function pdfText(bytes) {
  const b = new Uint8Array(bytes);
  let text = "", pos = 0, f;
  while ((f = findStream(b, pos))) {
    const head = latin1(b.subarray(Math.max(0, f.at - 2000), f.at));
    const dict = head.slice(Math.max(0, head.lastIndexOf("endobj"), head.lastIndexOf("endstream")));
    const len = dict.match(/\/Length\s+(\d+)(?!\s+\d+\s+R)/);
    // Jump over the body by its Length (no scanning through images); else find endstream.
    let end = len ? f.start + +len[1] : findEnd(b, f.start);
    if (end < 0 || end > b.length) break;
    pos = end;
    if (/\/Subtype\s*\/Image|\/Length1|\/FontFile|\/N\s+[134]\b/.test(dict)) continue; // images, fonts, colour profiles
    if (/\/Filter\s*\/(?!FlateDecode)/.test(dict)) continue; // DCT/JPX etc.: pictures
    if (!len) while (end > f.start && (b[end - 1] === 10 || b[end - 1] === 13)) end--;
    let body = b.subarray(f.start, end);
    if (/\/FlateDecode/.test(dict)) {
      try { body = await inflate(body); } catch { continue; }
    } else if (/\/Filter/.test(dict)) continue;
    const c = latin1(body);
    if (/\bBT\b/.test(c) && /\bT[jJ]\b/.test(c)) text += contentText(c);
  }
  return text;
}

export async function readRateCon(bytes) {
  const text = await pdfText(bytes);
  return { loadNo: findLoadNo(text), rate: findRate(text), chars: text.length };
}
