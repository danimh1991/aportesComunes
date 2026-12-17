export const palette = {
  Supermercados:"#11967c", Facturas:"#477ae2", Farmacia:"#a06ad6", Restaurantes:"#e68a35",
  Ocio:"#d65e91", Suscripciones:"#21a5c4", Vivienda:"#6054be", Transporte:"#9c762b",
  Salud:"#c64b53", Seguros:"#557a42", Viajes:"#007caa", Gonzalo:"#b54b86", Otros:"#718497",
};
export type Category = keyof typeof palette;
export type Label = {category:Category; sub:string};
export type Movement = Label & {date:string; concept:string; cents:number};
export type Columns = {date:number; concept:number; amount:number; credit:number; start:number; reverse:boolean};
export const normalize = (s:string) => s.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase()
  .replace(/[^a-z0-9]+/g," ").trim();
const previousMerchant = (s:string) => normalize(s).replace(/^(?:(?:pago|con|tarjeta|compra|tpv|en|recibo) )+/,"")
  .replace(/\b\d+\b/g,"").replace(/\s+/g," ").trim() || normalize(s);

// Keep meaningful words (e.g. Uber vs Uber Eats). Only strip bank metadata.
export function merchant(s:string) {
  const raw=normalize(s);
  const name=raw
    .replace(/\b(?:ref(?:erencia)?|factura|fra|nro|num(?:ero)?|mandato|id|n)\s+(?:n\s+)?(?=\w*\d)[a-z0-9]+\b/g," ")
    .replace(/\b(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\s+\d{4}\b/g," ")
    .replace(/\b\d+\b/g," ").replace(/\s+/g," ").trim()
    .replace(/^(?:(?:pago|con|tarjeta|compra|tpv|en|recibo|domiciliado|domiciliacion|sepa|adeudo|de) )+/,"")
    .replace(/ (?:s [la](?: u)?|slu|sl|sa|sau)$/,"").trim()
    .replace(/^octopp?us(?: energy(?: espana)?)?$/,"octopus");
  return name.length>=3 && !/^(?:recibo|pago|transferencia|bizum|tarjeta|compra|adeudo|factura)$/.test(name)
    ? name : raw || s.trim();
}

export function groupMovements(rows:Movement[]) {
  const groups=new Map<string,Movement[]>();
  for (const row of rows) {
    const key=merchant(row.concept);
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key)!.push(row);
  }
  return groups;
}

const rules:[Category,string,RegExp][] = [
  ["Viajes","Vuelos",/\b(ryanair|vueling|iberia|easyjet|air europa|air france|lufthansa|volotea|wizz air|vuelos?|airlines)\b/],
  ["Viajes","Alojamiento",/\b(airbnb|booking|hoteles?|hotel|hostal|hostel|parador|apartahotel|camping|alojamiento)\b/],
  ["Viajes","Alquiler de vehículos",/\b(alquiler de (coche|vehiculo)s?|rent a car|europcar|sixt|hertz|goldcar)\b/],
  ["Viajes","Trenes de larga distancia",/\b(ouigo|iryo|renfe ave|avlo)\b/],
  ["Viajes","Agencias y paquetes",/\b(viajes|expedia|edreams|atrapalo|lastminute)\b/],
  ["Supermercados","",/\b(carrefour|lidl|aldi|mercadona|alcampo|eroski|consum|hipercor|ahorramas|bonpreu|supercor|dia)\b/],
  ["Supermercados","Alimentación",/\b(supermercados?|hipermercado|fruteria|panaderia|carniceria)\b/],
  ["Farmacia","Farmacia",/\b(para)?farmacia\w*/],
  ["Suscripciones","",/\b(netflix|spotify|disney|hbo|max streaming|amazon prime|youtube premium|apple tv|filmin|audible|icloud|prime video)\b/],
  ["Restaurantes","Comida rápida",/\b(mcdonald\w*|mc donald\w*|burger king|kfc|telepizza|domino\w*|taco bell|five guys)\b/],
  ["Restaurantes","A domicilio",/\b(glovo|just eat|uber eats|deliveroo)\b/],
  ["Restaurantes","Bares y cafeterías",/\b(bar|cafe|cafeteria|starbucks|cerveceria)\b/],
  ["Restaurantes","Restaurante",/\b(restaurante\w*|restauracion|rest|pizzeria|asador|sushi|trattoria)\b/],
  ["Ocio","Cine",/\b(cine\w*|yelmo|kinepolis)\b/],
  ["Ocio","Museos",/\b(museo\w*|museum)\b/],
  ["Ocio","Espectáculos",/\b(ticketmaster|concierto|teatro|festival)\b/],
  ["Ocio","Deporte",/\b(gym|gimnasio|basic fit)\b/],
  ["Facturas","Energía",/\b(iberdrola|endesa|naturgy|electricidad|gas natural|energia|totalenergies)\b/],
  ["Facturas","Agua",/\b(agua|aguas|aqualia|canal de isabel)\b/],
  ["Facturas","Telefonía e internet",/\b(movistar|telefonica|orange|vodafone|digi|o2|jazztel|masmovil|internet)\b/],
  ["Vivienda","Alquiler",/\balquiler\b/], ["Vivienda","Hipoteca",/\bhipotec\w*/],
  ["Vivienda","Comunidad",/\b(comunidad|administracion de fincas)\b/],
  ["Transporte","Combustible",/\b(gasolinera|repsol|cepsa|bp|galp|ballenoil)\b/],
  ["Transporte","Transporte público",/\b(metro|emt|renfe|autobus|abono transporte|tmb)\b/],
  ["Transporte","Taxi y VTC",/\b(uber|taxi|cabify|bolt)\b/],
  ["Transporte","Aparcamiento y peajes",/\b(parking|aparcamiento|peaje)\b/],
  ["Seguros","Pólizas",/\b(seguro\w*|mapfre|allianz|mutua madrilena)\b/],
  ["Salud","Consultas",/\b(clinica|hospital|dentista|dental|medico|fisioterapia|optica)\b/],
];

export function classify(concept:string, learned:Map<string,Label>):Label {
  const prior = learned.get(merchant(concept));
  if (prior) return prior;
  const text = normalize(concept);
  for (const [category,sub,pattern] of rules) {
    const match = pattern.exec(text);
    if (match) return {category,sub:sub || match[0][0].toUpperCase()+match[0].slice(1)};
  }
  return {category:"Otros",sub:"Sin clasificar"};
}

export function parseDate(value:string) {
  const parts = value.trim().match(/^(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})(?:[ T]\d{1,2}:\d{2}.*)?$/);
  if (!parts) return "";
  const [,a,b,c] = parts;
  const [year,day] = a.length===4 ? [a,c] : [c,a];
  const iso = [year.length===2?"20"+year:year,b.padStart(2,"0"),day.padStart(2,"0")].join("-");
  const date = new Date(iso);
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(iso) ? iso : "";
}

export function parseMoney(value:string) {
  const s = value.replace(/EUR|€|\s/gi,"").replace(/[−–]/g,"-");
  if (!/^(?:[+-]?\d[\d.,]*|\(\d[\d.,]*\)|\d[\d.,]*-)$/.test(s)) return NaN;
  const n = s.replace(/[()+-]/g,"");
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(n) &&
      !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(n)) return NaN;
  const cents = Math.round(Number(n.replace(/[.,](?=\d{3}(?:[.,]|$))/g,"").replace(",","."))*100);
  return Number.isSafeInteger(cents) ? (/[(-]/.test(s)?-cents:cents) : NaN;
}

export function detect(rows:string[][]):Columns {
  for (const [i,row] of rows.slice(0,60).entries()) {
    const names = row.map(normalize);
    const date = names.findIndex(x=>/^(fecha|date|f oper|booking date|transaction date)/.test(x));
    const concept = names.findIndex(x=>/^(concept|descripcion|description|detalle|comercio|beneficiario|movimiento|texto|merchant|narrative)/.test(x));
    const debit = names.findIndex(x=>/^(?:(?:importe|amount) )?(cargo|debe|debit|salida|retirada|gasto)/.test(x));
    const creditIndex = names.findIndex(x=>/^(?:(?:importe|amount) )?(abono|haber|credit|entrada|ingreso)/.test(x));
    const amount = names.findIndex((x,n)=>n!==debit && n!==creditIndex && /^(importe|cantidad|amount|valor operacion)/.test(x));
    if (date>=0 && (concept>=0 || amount>=0 || debit>=0)) {
      const credit = amount<0 && debit>=0 ? creditIndex : -1;
      return {start:i+1,date,concept,amount:amount>=0?amount:debit,credit,reverse:debit>=0 && amount<0};
    }
  }
  const start = rows.findIndex(row=>row.some(v=>parseDate(v)));
  const row = rows[start] || [];
  const date = row.findIndex(v=>parseDate(v));
  return {start:Math.max(start,0),date,concept:row.findIndex((v,i)=>i!==date && /\p{L}/u.test(v) && isNaN(parseMoney(v))),
    amount:row.findIndex(v=>Number.isFinite(parseMoney(v))),credit:-1,reverse:false};
}

export function extract(rows:string[][], c:Columns, year:number, learned:Map<string,Label>) {
  const items:Movement[] = [];
  let outside=0, invalid=0, credits=0;
  for (const row of rows.slice(c.start)) {
    const date = parseDate(row[c.date]||"");
    const concept = row[c.concept]?.trim();
    const raw = row[c.amount]?.trim();
    const credit = row[c.credit]?.trim();
    const cents = c.credit>=0 ? Math.abs(parseMoney(raw||"0"))-Math.abs(parseMoney(credit||"0"))
      : parseMoney(raw||"")*(c.reverse?1:-1);
    if (!date || !concept || !Number.isFinite(cents) || !cents ||
        (c.credit>=0 && parseMoney(raw||"0") && parseMoney(credit||"0"))) {invalid++; continue}
    if (!date.startsWith(year+"-")) {outside++; continue}
    if (cents<0) {credits++; continue}
    items.push({date,concept,cents,...classify(concept,learned)});
  }
  return {items,outside,invalid,credits};
}

export type Summary = Label & {month:string; cents:number; count:number};
export type Ledger = {summaries:Summary[]; pending:Movement[]; recent:Movement[]; rules:[string,Label][]};
export const empty:Ledger = {summaries:[],pending:[],recent:[],rules:[]};

// Keep a charge through the day before its third monthly anniversary, clamped to month end.
export function cutoff(now=new Date()) {
  const [year,month,day] = new Intl.DateTimeFormat("sv-SE",{timeZone:"Europe/Madrid"})
    .format(now).split("-").map(Number);
  const last = new Date(Date.UTC(year,month,0)).getUTCDate();
  const priorLast = new Date(Date.UTC(year,month-3,0)).getUTCDate();
  return new Date(Date.UTC(year,month-4,(day===last?priorLast:Math.min(day,priorLast))+1))
    .toISOString().slice(0,10);
}

export function withoutDuplicates(items:Movement[],ledger:Ledger) {
  const counts = new Map<string,number>();
  const key = (m:Movement)=>JSON.stringify([m.date,normalize(m.concept),m.cents]);
  for (const m of [...ledger.recent,...ledger.pending]) counts.set(key(m),(counts.get(key(m))||0)+1);
  return items.filter(m=>{
    const n=counts.get(key(m))||0;
    if (!n) return true;
    counts.set(key(m),n-1);
    return false;
  });
}

export function summarize(rows:Movement[], previous:Summary[]=[]):Summary[] {
  const groups = new Map<string,Summary>();
  function add(month:string,{category,sub}:Label,cents:number,count:number) {
    const key = JSON.stringify([month,category,sub]);
    const group = groups.get(key);
    if (group) {
      group.cents+=cents;
      group.count+=count;
    } else groups.set(key,{month,category,sub,cents,count});
  }
  for (const s of previous) add(s.month,s,s.cents,s.count);
  for (const m of rows) add(m.date.slice(0,7),m,m.cents,1);
  return [...groups.values()];
}

export function importSummary(ledger:Ledger,items:Movement[],replace:boolean,since=cutoff()):Ledger {
  const months = new Set(items.map(m=>m.date.slice(0,7)));
  const summaries = ledger.summaries.filter(s=>!replace || !months.has(s.month));
  const pending = ledger.pending.filter(m=>!replace || !months.has(m.date.slice(0,7)));
  const classified:Movement[] = [];
  for (const m of items) {
    if (m.category==="Otros" && m.sub==="Sin clasificar") pending.push(m);
    else classified.push(m);
  }
  const retained = ledger.recent.filter(m=>!replace || !months.has(m.date.slice(0,7)));
  const recent = [...retained,...classified].filter(m=>m.date>=since);
  return {summaries:summarize(classified,summaries),pending,recent,rules:ledger.rules};
}

// Only manually taught merchants need a lookup key. Never persist the bank description as a rule.
async function ruleKey(name:string) {
  const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(name));
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,"0")).join("");
}

export async function applyRules(items:Movement[],rules:Ledger["rules"]) {
  if (!rules.length) return items;
  const labels = new Map(rules);
  const names = new Set(items.flatMap(m=>[merchant(m.concept),previousMerchant(m.concept)]));
  const known = new Map<string,Label>();
  await Promise.all([...names].map(async name=>{
    const label = labels.get(await ruleKey(name));
    if (label) known.set(name,label);
  }));
  return items.map(m=>({...m,...(known.get(merchant(m.concept)) ?? known.get(previousMerchant(m.concept)))}));
}

export async function resolvePending(ledger:Ledger,m:Movement,label?:Label,since=cutoff()):Promise<Ledger> {
  return resolveGroup(ledger,[m],label,since,true);
}

export async function resolveGroup(ledger:Ledger,rows:Movement[],label:Label|undefined,since:string,learn:boolean):Promise<Ledger> {
  const selected=new Set(rows);
  const pending=ledger.pending.filter(m=>!selected.has(m));
  const recent=ledger.recent.filter(m=>!selected.has(m));
  if (!rows.length || selected.size!==rows.length ||
      ledger.pending.length+ledger.recent.length-pending.length-recent.length!==rows.length ||
      groupMovements(rows).size!==1) throw Error("Revisa los movimientos seleccionados.");
  // Only previously classified charges are included in the monthly totals.
  const deductions=summarize(ledger.recent.filter(m=>selected.has(m)));
  const summaries=ledger.summaries.map(s=>{
    const d=deductions.find(r=>s.month===r.month && s.category===r.category && s.sub===r.sub);
    return d?{...s,cents:s.cents-d.cents,count:s.count-d.count}:s;
  }).filter(s=>s.count>0);
  if (!label) return {summaries,pending,recent,rules:ledger.rules};
  const rules = new Map(ledger.rules);
  if (learn) rules.set(await ruleKey(merchant(rows[0].concept)),label);
  return importSummary({summaries,pending,recent,rules:[...rules]},rows.map(m=>({...m,...label})),false,since);
}

export async function migrateLedger(old:{rows:Movement[];rules:[string,Label][]},since=cutoff()):Promise<Ledger> {
  const rules:Ledger["rules"] = [];
  for (const [name,label] of old.rules) rules.push([await ruleKey(name),label]);
  const learned = new Map(old.rules);
  const items = old.rows.map(m=>m.category==="Otros" && m.sub==="Sin clasificar"
    ? {...m,...classify(m.concept,learned)} : m);
  return importSummary({...empty,rules},items,false,since);
}
