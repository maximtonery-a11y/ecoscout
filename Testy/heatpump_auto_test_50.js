// EcoScout heat pump auto-test
// Spustenie:
// node heatpump_auto_test_50.js
//
// Výstupy:
// heatpump_test_results_50.csv
// heatpump_test_results_50.json

const fs = require("fs");

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

function round(n, d = 1) {
  return Number(n.toFixed(d));
}

function euro(n) {
  return Math.round(n);
}

function estimateCo2Before(annualHeatKwh, source) {
  const factors = {
    gas: 0.202,
    electric: 0.18,
    solid: 0.34,
    oil: 0.267,
    oldhp: 0.18,
    unknown: 0.22,
  };
  return (annualHeatKwh * (factors[source] || 0.22)) / 1000;
}

function paybackLabel(years) {
  if (!Number.isFinite(years) || years >= 80) return "ekonomicky nevychádza";
  if (years > 30) return "viac ako 30 rokov";
  return `${round(years, 1)} roka`;
}

function economyBand(paybackAfterGrant) {
  if (!Number.isFinite(paybackAfterGrant) || paybackAfterGrant >= 80) return "individuálne posúdenie";
  if (paybackAfterGrant <= 10) return "výborné";
  if (paybackAfterGrant <= 15) return "dobré";
  if (paybackAfterGrant <= 20) return "priemerné";
  if (paybackAfterGrant <= 30) return "slabšie";
  return "individuálne posúdenie";
}

function recommendedPowerBand(heatLossKw) {
  const reserve = 1.12;
  const recommended = heatLossKw * reserve;
  const low = recommended * 0.94;
  const high = recommended * 1.06;
  return {
    recommendedKw: round(recommended, 1),
    lowKw: round(low, 1),
    highKw: round(high, 1),
    reservePct: 12,
  };
}

function componentBreakdown(e, answers) {
  const power = e.heatLossKw;
  const heatPump = clamp(5200 + power * 430, 6500, 14500);
  const dhwCylinder = answers.hotWater === "yes" || answers.hotWater === "unknown"
    ? (answers.currentBoiler === "instant" ? 1500 : 1100)
    : 0;
  const hydraulics =
    answers.emitters === "floor" ? 700 :
    answers.emitters === "largeRadiators" ? 900 :
    answers.emitters === "radiators" ? 1200 :
    answers.emitters === "smallRadiators" ? 1600 : 1200;
  const electro =
    answers.phase === "1f" ? 900 :
    answers.breaker === "1low" ? 700 :
    answers.phase === "unknown" || answers.breaker === "unknown" ? 600 : 350;
  const mounting =
    answers.outdoorSpace === "far" ? 2600 :
    answers.outdoorSpace === "wall" ? 2300 :
    answers.distanceNeighbors === "near" ? 2400 : 2100;
  const heatingChanges =
    answers.emitters === "smallRadiators" ? 2200 :
    answers.emitters === "radiators" ? 1200 :
    answers.radiatorUpgrade === "yes" ? 1000 :
    answers.radiatorUpgrade === "maybe" ? 700 : 0;
  const other = 700 + (answers.condensate === "maybe" ? 250 : 0) + (answers.techRoom === "limited" ? 400 : 0);

  const subtotal =
    heatPump + dhwCylinder + hydraulics + electro + mounting + heatingChanges + other;

  // Jemná kalibrácia na pôvodný výpočet investície, aby sedel výsledný rámec.
  const calibration = e.investment / subtotal;

  const rows = {
    heatPump: euro(heatPump * calibration),
    dhwCylinder: euro(dhwCylinder * calibration),
    hydraulics: euro(hydraulics * calibration),
    electro: euro(electro * calibration),
    mounting: euro(mounting * calibration),
    heatingChanges: euro(heatingChanges * calibration),
    other: euro(other * calibration),
  };

  rows.total = Object.values(rows).reduce((a, b) => a + b, 0);
  return rows;
}

function estimate(a) {
  const climateMap = { south: 0.95, west: 1.0, center: 1.08, north: 1.18, unknown: 1.08 };
  const objectFactorMap = { house: 1, newbuild: 0.8, oldhouse: 1.15, business: 1, cottage: 1.1 };
  const ageFactorMap = { new: 0.75, renovated: 0.9, middle: 1.1, old: 1.3, unknown: 1.15 };
  const insulationFactorMap = { good: 0.8, partial: 1.05, none: 1.4, unknown: 1.15 };
  const wallsFactorMap = {
    woodSandwich: 0.82,
    modernMasonry: 0.9,
    renovatedMasonry: 1,
    prefab: 1.03,
    oldPartial: 1.15,
    oldNoInsulation: 1.35,
    stoneMixed: 1.3,
    unknown: 1.08,
  };
  const windowsFactorMap = { triple: 0.92, double: 1, old: 1.2, unknown: 1.08 };
  const currentCostFactorMap = { gas: 1, electric: 1.65, solid: 0.75, oil: 1.45, oldhp: 0.85, unknown: 1 };
  const flowTempMap = { floor: 35, largeRadiators: 45, radiators: 55, smallRadiators: 60, dry: 60, unknown: 55 };
  const flowBonusMap = { good: 0.25, medium: 0.1, bad: -0.25, unknown: 0 };
  const pvBonusMap = { yes: 0.08, planned: 0.05, no: 0, unknown: 0 };
  const dhwDemandMap = { "1-2": 0.85, "3-4": 1, "5plus": 1.2, unknown: 1 };

  const factor =
    climateMap[a.region] *
    objectFactorMap[a.objectType] *
    ageFactorMap[a.age] *
    insulationFactorMap[a.insulation] *
    wallsFactorMap[a.walls] *
    windowsFactorMap[a.windows];

  let heatLossKw = a.knownLossValue > 0 ? a.knownLossValue : (a.area * 55 * factor) / 1000;
  heatLossKw = clamp(heatLossKw, 3, 24);

  const annualHeatKwh = heatLossKw * 1450 * dhwDemandMap[a.householdSize];
  const flowTemp = flowTempMap[a.emitters];

  let scop =
    4.4 -
    (flowTemp - 35) * 0.045 -
    (climateMap[a.region] - 1) * 0.9 +
    flowBonusMap[a.lowTempTest] +
    pvBonusMap[a.pv];

  scop = clamp(scop, 2.1, 4.7);

  const electricityPrice = 0.23;
  const currentCost =
    a.annualHeatingCost > 0
      ? a.annualHeatingCost
      : annualHeatKwh * 0.1 * currentCostFactorMap[a.currentHeating];

  const hpRunningCost = (annualHeatKwh / scop) * electricityPrice;

  const upgradeCost =
    a.radiatorUpgrade === "yes" ? 1800 :
    a.radiatorUpgrade === "maybe" ? 1000 : 0;

  const cylinderCost =
    a.hotWater === "no" ? 0 :
    a.currentBoiler === "gasCylinder" ? 900 :
    a.currentBoiler === "instant" ? 1500 : 1200;

  const indoorCost =
    a.techRoom === "good" ? 0 :
    a.techRoom === "limited" ? 600 : 900;

  const outdoorCost =
    a.outdoorSpace === "ground" ? 0 :
    a.outdoorSpace === "wall" ? 400 :
    a.outdoorSpace === "far" ? 1000 : 800;

  const condensateCost = a.condensate === "maybe" ? 250 : 0;

  const baseInstall = 7600 + heatLossKw * 520;
  const investment = Math.round(baseInstall + upgradeCost + cylinderCost + indoorCost + outdoorCost + condensateCost + 900);

  const standardGrant = Math.min(3800, heatLossKw * 380);
  const bonusGrant = Math.min(4370, heatLossKw * 437);
  const municipalityBonus = a.municipalityBonus === true;
  const solidBonus = a.solidReplacement === "yes" || a.currentHeating === "solid";
  const hasGrantBonus = municipalityBonus || solidBonus;
  const subsidy = hasGrantBonus ? bonusGrant : standardGrant;

  const investmentAfterSubsidy = investment - subsidy;
  const annualSaving = currentCost - hpRunningCost;
  const paybackNoGrant = annualSaving > 0 ? investment / annualSaving : 99;
  const payback = annualSaving > 0 ? investmentAfterSubsidy / annualSaving : 99;

  const co2Before = estimateCo2Before(annualHeatKwh, a.currentHeating);
  const co2After = ((annualHeatKwh / scop) * 0.18) / 1000;
  const co2Saving = Math.max(0, co2Before - co2After);

  const fifteenCurrent = currentCost * 15;
  const fifteenHpNoGrant = investment + hpRunningCost * 15;
  const fifteenHpWithGrant = investmentAfterSubsidy + hpRunningCost * 15;

  const power = recommendedPowerBand(heatLossKw);

  const result = {
    id: a.id,
    scenarioName: a.name,
    area: a.area,
    currentHeating: a.currentHeating,
    emitters: a.emitters,
    region: a.region,
    heatLossKw: round(heatLossKw, 1),
    recommendedKw: power.recommendedKw,
    recommendedRange: `${power.lowKw} – ${power.highKw} kW`,
    scop: round(scop, 2),
    currentCost: euro(currentCost),
    hpRunningCost: euro(hpRunningCost),
    annualSaving: euro(annualSaving),
    monthlySaving: euro(annualSaving / 12),
    investmentNoGrant: euro(investment),
    subsidy: euro(subsidy),
    investmentWithGrant: euro(investmentAfterSubsidy),
    paybackNoGrant: round(paybackNoGrant, 1),
    paybackWithGrant: round(payback, 1),
    paybackNoGrantLabel: paybackLabel(paybackNoGrant),
    paybackWithGrantLabel: paybackLabel(payback),
    economyBand: economyBand(payback),
    co2SavingYear: round(co2Saving, 1),
    co2Saving15y: round(co2Saving * 15, 1),
    treeEquivalent: Math.round(co2Saving * 15 * 45),
    fifteenCurrent: euro(fifteenCurrent),
    fifteenHpNoGrant: euro(fifteenHpNoGrant),
    fifteenHpWithGrant: euro(fifteenHpWithGrant),
    grantType: hasGrantBonus ? "zvýhodnená" : "štandardná",
  };

  result.components = componentBreakdown({ heatLossKw, investment }, a);
  return result;
}

const scenarios = [
  { name: "Novostavba, podlahovka, plyn", region: "west", objectType: "newbuild", area: 140, knownLossValue: 0, age: "new", insulation: "good", walls: "modernMasonry", windows: "triple", currentHeating: "gas", annualHeatingCost: 1400, emitters: "floor", lowTempTest: "good", coldRoom: "no", radiatorUpgrade: "no", hotWater: "yes", currentBoiler: "gasCylinder", householdSize: "3-4", techRoom: "good", outdoorSpace: "ground", distanceNeighbors: "far", condensate: "yes", phase: "3f", breaker: "3x25", pv: "planned", subsidy: "unknown", solidReplacement: "no", municipalityBonus: false },
  { name: "Starší dom, radiátory, plyn", region: "center", objectType: "oldhouse", area: 150, knownLossValue: 0, age: "old", insulation: "partial", walls: "oldPartial", windows: "double", currentHeating: "gas", annualHeatingCost: 1900, emitters: "radiators", lowTempTest: "medium", coldRoom: "one", radiatorUpgrade: "maybe", hotWater: "yes", currentBoiler: "gasCylinder", householdSize: "3-4", techRoom: "good", outdoorSpace: "ground", distanceNeighbors: "medium", condensate: "maybe", phase: "3f", breaker: "3x25", pv: "no", subsidy: "unknown", solidReplacement: "no", municipalityBonus: false },
  { name: "Elektrické kúrenie, dobrý dom", region: "south", objectType: "house", area: 120, knownLossValue: 0, age: "renovated", insulation: "good", walls: "renovatedMasonry", windows: "double", currentHeating: "electric", annualHeatingCost: 2600, emitters: "largeRadiators", lowTempTest: "good", coldRoom: "no", radiatorUpgrade: "no", hotWater: "yes", currentBoiler: "electricBoiler", householdSize: "3-4", techRoom: "good", outdoorSpace: "ground", distanceNeighbors: "far", condensate: "yes", phase: "3f", breaker: "3x25", pv: "yes", subsidy: "unknown", solidReplacement: "no", municipalityBonus: false },
  { name: "Drevo/uhlie, starší dom", region: "north", objectType: "oldhouse", area: 180, knownLossValue: 0, age: "old", insulation: "partial", walls: "oldPartial", windows: "double", currentHeating: "solid", annualHeatingCost: 1100, emitters: "radiators", lowTempTest: "bad", coldRoom: "many", radiatorUpgrade: "yes", hotWater: "yes", currentBoiler: "electricBoiler", householdSize: "5plus", techRoom: "limited", outdoorSpace: "far", distanceNeighbors: "medium", condensate: "maybe", phase: "3f", breaker: "3x25", pv: "no", subsidy: "unknown", solidReplacement: "yes", municipalityBonus: true },
  { name: "Olej/LPG, väčší dom", region: "center", objectType: "house", area: 220, knownLossValue: 0, age: "middle", insulation: "partial", walls: "renovatedMasonry", windows: "double", currentHeating: "oil", annualHeatingCost: 3600, emitters: "largeRadiators", lowTempTest: "medium", coldRoom: "one", radiatorUpgrade: "maybe", hotWater: "yes", currentBoiler: "instant", householdSize: "5plus", techRoom: "limited", outdoorSpace: "ground", distanceNeighbors: "far", condensate: "yes", phase: "3f", breaker: "3x32", pv: "planned", subsidy: "unknown", solidReplacement: "no", municipalityBonus: false },
];

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

const randomScenarios = [];
for (let i = 6; i <= 50; i++) {
  const region = pick(["south", "west", "center", "north"]);
  const objectType = pick(["house", "newbuild", "oldhouse"]);
  const age = objectType === "newbuild" ? "new" : pick(["renovated", "middle", "old"]);
  const insulation = age === "new" ? "good" : pick(["good", "partial", "none"]);
  const walls = insulation === "good"
    ? pick(["woodSandwich", "modernMasonry", "renovatedMasonry"])
    : pick(["renovatedMasonry", "oldPartial", "oldNoInsulation", "stoneMixed"]);
  const windows = insulation === "good" ? pick(["triple", "double"]) : pick(["double", "old"]);
  const currentHeating = pick(["gas", "electric", "solid", "oil"]);
  const emitters = pick(["floor", "largeRadiators", "radiators", "smallRadiators"]);
  const area = pick([90, 110, 130, 150, 170, 190, 220, 260]);
  const baseCost = currentHeating === "electric" ? 2600 : currentHeating === "oil" ? 3400 : currentHeating === "solid" ? 1200 : 1900;

  randomScenarios.push({
    name: `Model ${i}`,
    region,
    objectType,
    area,
    knownLossValue: 0,
    age,
    insulation,
    walls,
    windows,
    currentHeating,
    annualHeatingCost: Math.round(baseCost * (area / 150) * (insulation === "none" ? 1.35 : insulation === "partial" ? 1.1 : 0.9)),
    emitters,
    lowTempTest: emitters === "floor" ? "good" : pick(["good", "medium", "bad"]),
    coldRoom: pick(["no", "one", "many"]),
    radiatorUpgrade: emitters === "floor" ? "no" : pick(["yes", "maybe", "no"]),
    hotWater: pick(["yes", "yes", "yes", "no"]),
    currentBoiler: pick(["electricBoiler", "gasCylinder", "instant"]),
    householdSize: pick(["1-2", "3-4", "5plus"]),
    techRoom: pick(["good", "good", "limited", "unknown"]),
    outdoorSpace: pick(["ground", "ground", "wall", "far", "unknown"]),
    distanceNeighbors: pick(["far", "medium", "near"]),
    condensate: pick(["yes", "maybe", "unknown"]),
    phase: pick(["3f", "3f", "1f", "unknown"]),
    breaker: pick(["3x20", "3x25", "3x32", "1low", "unknown"]),
    pv: pick(["yes", "planned", "no", "unknown"]),
    subsidy: "unknown",
    solidReplacement: currentHeating === "solid" ? "yes" : pick(["no", "unknown"]),
    municipalityBonus: pick([false, false, false, true]),
  });
}

const all = scenarios.concat(randomScenarios).map((s, idx) => ({ ...s, id: idx + 1 }));
const results = all.map(estimate);

const headers = [
  "id",
  "scenarioName",
  "region",
  "area",
  "currentHeating",
  "emitters",
  "heatLossKw",
  "recommendedKw",
  "recommendedRange",
  "scop",
  "currentCost",
  "hpRunningCost",
  "annualSaving",
  "monthlySaving",
  "investmentNoGrant",
  "subsidy",
  "investmentWithGrant",
  "paybackNoGrant",
  "paybackWithGrant",
  "paybackNoGrantLabel",
  "paybackWithGrantLabel",
  "economyBand",
  "co2SavingYear",
  "co2Saving15y",
  "treeEquivalent",
  "fifteenCurrent",
  "fifteenHpNoGrant",
  "fifteenHpWithGrant",
  "grantType",
  "component_heatPump",
  "component_dhwCylinder",
  "component_hydraulics",
  "component_electro",
  "component_mounting",
  "component_heatingChanges",
  "component_other",
  "component_total",
];

function csvEscape(v) {
  const s = String(v ?? "");
  if (s.includes(";") || s.includes('"') || s.includes("\n")) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

const csv = [
  headers.join(";"),
  ...results.map((r) =>
    headers
      .map((h) => {
        if (h.startsWith("component_")) {
          const key = h.replace("component_", "");
          return csvEscape(r.components[key]);
        }
        return csvEscape(r[h]);
      })
      .join(";")
  ),
].join("\n");

fs.writeFileSync("heatpump_test_results_50.csv", csv, "utf8");
fs.writeFileSync("heatpump_test_results_50.json", JSON.stringify(results, null, 2), "utf8");

const summary = {
  count: results.length,
  economyBands: results.reduce((acc, r) => {
    acc[r.economyBand] = (acc[r.economyBand] || 0) + 1;
    return acc;
  }, {}),
  minPaybackWithGrant: Math.min(...results.map((r) => r.paybackWithGrant).filter(Number.isFinite)),
  maxPaybackWithGrant: Math.max(...results.map((r) => r.paybackWithGrant).filter(Number.isFinite)),
  avgInvestmentWithGrant: Math.round(results.reduce((a, r) => a + r.investmentWithGrant, 0) / results.length),
  avgAnnualSaving: Math.round(results.reduce((a, r) => a + r.annualSaving, 0) / results.length),
};

console.log("Hotovo.");
console.log(summary);
console.log("Vytvorené: heatpump_test_results_50.csv");
console.log("Vytvorené: heatpump_test_results_50.json");
