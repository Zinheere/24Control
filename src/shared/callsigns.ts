const SPOKEN_CALLSIGNS: Record<string, string> = {
  // North America
  AAL: "American", ACA: "Air Canada", ASA: "Alaska", DAL: "Delta", FFT: "Frontier Flight",
  HAL: "Hawaiian", JBU: "JetBlue", NKS: "Spirit Wings", SWA: "Southwest", UAL: "United",
  AAY: "Allegiant", SCX: "Sun Country", VXP: "Avelo", WJA: "WestJet", POE: "Porter",
  JZA: "Jazz", SKW: "Skywest", ENY: "Envoy", RPA: "Brickyard", JIA: "Blue Streak",
  EDV: "Endeavor", ASH: "Air Shuttle", GJS: "Lindbergh", SJX: "Starwalker",

  // Cargo
  FDX: "FedEx", UPS: "UPS", GTI: "Giant", ABX: "ABEX", CKS: "Connie", PAC: "Polar",
  DHK: "World Express", CJT: "Cargojet", CLX: "Cargolux", NCA: "Nippon Cargo",

  // Latin America
  AMX: "Aeromexico", VOI: "Volaris", VIV: "Viva", AVA: "Avianca", CMP: "Copa",
  LAN: "Lan", LPE: "Lan Peru", GLO: "Gol Transportes", AZU: "Azul", ARG: "Argentina",

  // Europe
  AEA: "Europa", AEE: "Aegean", AFR: "Air France", AUA: "Austrian", BAW: "Speedbird",
  BAV: "Bamboo", BEL: "Beeline", BTI: "Airbaltic", CFG: "Condor", CSA: "CSA Lines",
  CTN: "Croatia", DLH: "Lufthansa", EDW: "Edelweiss", EIN: "Shamrock", ELY: "El Al",
  EWG: "Eurowings", EXS: "Channex", EZY: "Easy", FIN: "Finnair", IBE: "Iberia",
  IBS: "Iberexpress", ICE: "Iceair", ITY: "Itarrow", KLM: "KLM", LOT: "LOT",
  NAX: "Nor Shuttle", PGT: "Sunturk", RYR: "Ryanair", SAS: "Scandinavian", SWR: "Swiss",
  TAP: "Air Portugal", THY: "Turkish", TOM: "Tomjet", TRA: "Transavia", VIR: "Virgin",
  VLG: "Vueling", WIF: "Wideroe", WZZ: "Wizzair", ASL: "Air Serbia", ROT: "Tarom",
  AFL: "Aeroflot", SBI: "Siberian Airlines",

  // Middle East & Africa
  ETD: "Etihad", UAE: "Emirates", QTR: "Qatari", GFA: "Gulf Air", SVA: "Saudia",
  OMA: "Oman", KAC: "Kuwait", RJA: "Royal Jordanian", MEA: "Cedar Jet", MSR: "Egyptair",
  ETH: "Ethiopian", SAA: "Springbok", KQA: "Kenya", RAM: "Royalair Maroc",
  DAH: "Air Algerie", TAR: "Tunair",

  // South Asia
  AIC: "Air India", AXB: "Express India", IGO: "Ifly", SEJ: "Spicejet", AKJ: "Akasa Air",
  PIA: "Pakistan",

  // East & Southeast Asia
  ANA: "All Nippon", JAL: "Japan Air", APJ: "Air Peach", KAL: "Korean Air",
  AAR: "Asiana", JNA: "Air Jin", TWB: "Tway Air", CCA: "Air China", CES: "China Eastern",
  CSN: "China Southern", CHH: "Hainan", CSZ: "Shenzhen Air", CXA: "Xiamen Air",
  CSC: "Sichuan", CAL: "Dynasty", EVA: "EVA", CPA: "Cathay", HKE: "Express",
  CRK: "Bauhinia", SIA: "Singapore", MAS: "Malaysian", AXM: "Wild Orchid", THA: "Thai",
  AIQ: "Thai Asia", VJC: "Vietjet", HVN: "Vietnam Airlines", GIA: "Indonesia",
  LNI: "Lion Inter", CEB: "Cebu", PAL: "Philippine", RBA: "Brunei", MGL: "Mongol Air",

  // Oceania
  QFA: "Qantas", JST: "Jetstar", VOZ: "Velocity", ANZ: "New Zealand", FJI: "Fiji",
};

export function spokenCallsign(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim() || value.trim() === "N/A") return null;
  const raw = value.trim();
  const coded = /^([A-Z]{3})[\s-]?(\d[\dA-Z]*)$/i.exec(raw);
  if (coded) {
    const name = SPOKEN_CALLSIGNS[coded[1].toUpperCase()];
    return name ? `${name} ${coded[2]}` : null;
  }
  return raw.replace(/[-_]\s*(?=\d)/g, " ").replace(/\s+/g, " ");
}
