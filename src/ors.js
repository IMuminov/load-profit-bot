// Fallback only: zip -> zip truck distance via OpenRouteService (free key).
// Used when a load message states no miles. Not exercised against the live API yet.
async function zipPoint(key, zip) {
  const u = `https://api.openrouteservice.org/geocode/search?api_key=${key}&text=${zip}&boundary.country=US&layers=postalcode&size=1`;
  const r = await fetch(u);
  if (!r.ok) throw new Error("geocode " + r.status);
  const j = await r.json();
  const c = j.features?.[0]?.geometry?.coordinates;
  if (!c) throw new Error("zip not found " + zip);
  return c; // [lon, lat]
}

export async function zipMiles(key, fromZip, toZip) {
  const [a, b] = await Promise.all([zipPoint(key, fromZip), zipPoint(key, toZip)]);
  const r = await fetch("https://api.openrouteservice.org/v2/directions/driving-hgv", {
    method: "POST",
    headers: { Authorization: key, "Content-Type": "application/json" },
    body: JSON.stringify({ coordinates: [a, b] }),
  });
  if (!r.ok) throw new Error("route " + r.status);
  const j = await r.json();
  const m = j.routes?.[0]?.summary?.distance;
  if (m == null) throw new Error("no route");
  return Math.round(m / 1609.344);
}
