// Spreadsheet formula injection: text that starts with = + - @ tab or CR is prefixed with an apostrophe.
const guard = (s) => (/^[=+\-@\t\r]/.test(s) ? "'" + s : s);
export function cell(v, { text = true } = {}) {
  if (v == null) return "";
  let s = String(v);
  if (text) s = guard(s);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export function toCsv(header, rows) {
  const lines = [header.map((h) => cell(h)).join(",")];
  for (const r of rows) lines.push(r.map((v) => (typeof v === "number" ? cell(v, { text: false }) : cell(v))).join(","));
  return lines.join("\r\n") + "\r\n";
}
