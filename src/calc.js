// Same math as the web calculator (index.html). One place for money rules.
export const DEFAULT_SETTINGS = {
  mpg: 8.5, fuel: 4.3, share: 12, rate: 0.09, dep: 250, cap: 2500, paid: 0, home: "", tz: "America/New_York", weekby: "pickup",
  fixed: [
    ["Insurance", 350, 1], ["IFTA", 30, 0], ["ELD logbook", 30, 0], ["Prepass", 5, 0],
    ["Samsara", 5, 0], ["HOS monitoring", 25, 0], ["Trailer rental", 300, 1],
    ["Truck rental (leasing)", 1250, 1], ["Tablet rental", 15, 0],
  ],
};

export function calcWeek(settings, week) {
  const S = settings;
  const loads = week.loads;
  const gross = loads.reduce((a, l) => a + (l.rate || 0), 0);
  const miles = loads.reduce((a, l) => a + (l.miles || 0), 0);
  const days = week.days || 7;
  const share = (gross * S.share) / 100;
  const truck = miles * S.rate;
  const gallons = S.mpg > 0 ? miles / S.mpg : 0;
  const fuel = gallons * S.fuel;
  const left = Math.max(0, S.cap - S.paid);
  const deposit = week.depositOn ? Math.min(S.dep, left) : 0;
  const fixedFull = S.fixed.reduce((a, f) => a + f[1], 0);
  const fixed = S.fixed.reduce((a, f) => a + f[1] * (f[2] ? days / 7 : 1), 0);
  const costs = share + truck + fuel + deposit + fixed;
  const net = gross - costs;
  return {
    loads: loads.length, gross, miles, days, share, truck, gallons, fuel, deposit,
    fixed, fixedFull, costs, net,
    costPerMile: miles > 0 ? costs / miles : null,
    grossPerMile: miles > 0 ? gross / miles : null,
    netPerDay: net / days,
    grossPerDay: gross / days,
  };
}
