// Reads a forwarded broker load message. Returns null if it doesn't look like a load.
const num = (s) => (s == null ? null : parseFloat(String(s).replace(/,/g, "")));

function stop(text, tag) {
  // "1️⃣PU:  12-06-2026 asap \n\n📍80 COUNTY RD JERSEY CITY, NJ 07097"
  const re = new RegExp(tag + ":\\s*([^\\n]*)\\n+\\s*📍\\s*([^\\n]+)", "i");
  const m = text.match(re);
  if (!m) return { when: null, address: null, zip: null };
  const address = m[2].trim();
  const z = address.match(/\b(\d{5})(?:-\d{4})?\s*$/);
  return { when: m[1].trim() || null, address, zip: z ? z[1] : null };
}

export function parseLoad(text) {
  const loadNo = (text.match(/Load\s*#\s*:?\s*([A-Za-z0-9-]+)/i) || [])[1] || null;
  const broker = (text.match(/Broker:\s*([^\n]+)/i) || [])[1]?.trim() || null;
  const pu = stop(text, "PU");
  const del = stop(text, "DEL");
  if (!loadNo && !(pu.address && del.address)) return null;
  const dh = num((text.match(/DH:\s*([\d,.]+)\s*miles?/i) || [])[1]);
  const loaded = num((text.match(/Loaded:\s*([\d,.]+)\s*miles?/i) || [])[1]);
  let overall = num((text.match(/Overall:\s*([\d,.]+)\s*miles?/i) || [])[1]);
  if (overall == null && loaded != null) overall = loaded + (dh || 0);
  return { loadNo, broker, pu, del, dh, loaded, miles: overall };
}
