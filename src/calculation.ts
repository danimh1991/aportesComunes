export type Person = { id: number; name: string };
export type Destination = { id: number; name: string; color: string; sort_order: number };
export type RuleRow = { id: number; year: number; destination_id: number; destination_name: string; rate_bps: number; date_from: string; date_to: string; person_id: number | null; person_name: string | null };
export type IncomeRow = { id: number; year: number; income_date: string; concept: string; person_id: number; person_name: string; amount_cents: number; apply_gross?:number|null };

export type Direct = {
  id:number;
  year:number;
  date_from:string;
  date_to:string;
  concept:string;
  person_id:number;
  destination_id:number;
  amount_cents:number;
  legacy_income_id?:number|null;
};

export type Gross = {
  id: number;
  year: number;
  payroll_date: string;
  date_to?: string | null;
  concept: string;
  person_id: number;
  destination_id: number;
  amount_cents: number;
  saving_bps: number;
  saving_destination_id: number | null; // null distributes the saving to personal budgets
  income_id: number | null;
};

export function saving(row: Gross) {
  return Math.round(row.amount_cents * row.saving_bps / 10000);
}

export function isPayroll(concept: string) {
  const name = (concept ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
  return /\b(nominas?|sueldos?|salarios?)\b/.test(name)
    && !/\b(extras?|bonus|extraordinari[oa]s?)\b/.test(name);
}

export function appliesGross(e: Pick<IncomeRow,"concept"|"apply_gross">) {
  return e.apply_gross == null ? isPayroll(e.concept) : e.apply_gross === 1;
}

export function activeOn(g: Gross, date: string) {
  return !!g.date_to && g.payroll_date <= date && date <= g.date_to;
}

// Keep one persisted definition, expanding it only for recorded ordinary paychecks.
function occurrences(rows: Gross[], incomes: IncomeRow[]) {
  return rows.flatMap(row => {
    if (!row.date_to) return [row];
    return incomes.filter(i => i.person_id === row.person_id && activeOn(row,i.income_date) && appliesGross(i))
      .map(i=>({...row, payroll_date:i.income_date, income_id:i.id}));
  });
}

export function matchingIncome(row: Gross, incomes: IncomeRow[]) {
  const month = incomes.filter(i => i.person_id === row.person_id &&
    i.income_date.slice(0,7) === row.payroll_date.slice(0,7));
  if (row.income_id) return month.find(i => i.id === row.income_id);
  const sameDay = month.filter(i => i.income_date === row.payroll_date);
  if (sameDay.length === 1) return sameDay[0];
  return month.length === 1 ? month[0] : undefined;
}

export function calculate(incomes: IncomeRow[], rules: RuleRow[], destinations: Destination[], people: Person[], gross: Gross[], prior: {person_id:number; targets:Record<number,number>}[] = [], direct:Direct[] = []) {
  const groups = new Map<number,Gross[]>();
  const pending: IncomeRow[] = [];
  const applied = occurrences(gross,incomes);
  for (const row of applied) {
    const income = matchingIncome(row, incomes);
    const id = income?.id ?? -row.id;
    if (!income) pending.push({
      id, year:row.year, income_date:row.payroll_date, concept:row.concept,
      person_id:row.person_id, person_name:people.find(p=>p.id===row.person_id)!.name, amount_cents:0,
    });
    groups.set(id, [...(groups.get(id) ?? []),row]);
  }

  function movement(income: IncomeRow) {
    const linked = groups.get(income.id) ?? [];
    const reference = income.amount_cents + linked.reduce((sum,g) => sum + g.amount_cents - saving(g),0);
    const cents: Record<number,number> = {};
    const rates: Record<number,number> = {};
    for (const d of destinations) {
      const rate = rules.filter(r => r.destination_id === d.id &&
        r.date_from <= income.income_date && r.date_to >= income.income_date &&
        (!r.person_id || r.person_id === income.person_id)).reduce((sum,r)=>sum+r.rate_bps,0);
      rates[d.id] = rate;
      cents[d.id] = reference * rate / 10000;
      if (linked.length) cents[d.id] = Math.round(cents[d.id]);
    }
    const targets = {...cents};
    for (const g of linked) {
      if (g.saving_destination_id === null) {
        cents[g.destination_id] -= g.amount_cents - saving(g);
        continue;
      }
      cents[g.destination_id] -= g.amount_cents;
      cents[g.saving_destination_id ?? g.destination_id] += saving(g);
    }
    const allocations = Object.fromEntries(Object.entries(cents).map(([id,value])=>[id,value/100]));
    return {...income, amount:income.amount_cents/100, reference:reference/100, allocations, targets, rates,
      directPayments: [] as {id:number; cents:number}[],
      discounts: [] as {grossId:number; cents:number}[],
      grossIds:linked.map(g=>g.id), contribution:Object.values(cents).reduce((a,b)=>a+b,0)/100};
  }
  const entries = incomes.map(movement);
  const adjustments = pending.map(movement);
  const all = [...entries, ...adjustments];
  let creditId = Math.min(0,...adjustments.map(e=>e.id))-1;
  const personal = applied.filter(g=>g.saving_destination_id === null).map(g=>{
    const id = g.destination_id;
    const payer = all.find(e=>e.grossIds.includes(g.id) && (!g.date_to || e.id===g.income_id))!;
    // Annual weights use the original targets, independent of all discounts.
    const weights = people.map(p=>[...prior,...all].reduce((sum,e)=>sum+(e.person_id===p.id ? e.targets[id] : 0),0));
    const sum = weights.reduce((a,b)=>a+b,0);
    const exact = weights.map(w=>sum ? saving(g)*w/sum : 0);
    const amounts = exact.map(Math.floor);
    const residual = saving(g)-amounts.reduce((a,b)=>a+b,0);
    const order = exact.map((x,i)=>({i,fraction:x-amounts[i]})).sort((a,b)=>b.fraction-a.fraction);
    if (sum) for (const {i} of order.slice(0,residual)) amounts[i]++;
    const shares = people.map((p,i)=>{
      const cents = amounts[i];
      let entry = p.id === g.person_id ? payer : entries.filter(e=>e.person_id===p.id && (!g.date_to || appliesGross(e)) &&
        e.income_date.slice(0,7)===g.payroll_date.slice(0,7) && e.targets[id]>0)
        .sort((a,b)=>Number(b.income_date===payer.income_date)-Number(a.income_date===payer.income_date)
          || b.targets[id]-a.targets[id] || b.id-a.id)[0];
      if (!entry && cents) {
        entry = movement({id:creditId--,year:g.year,income_date:g.payroll_date,
          person_id:p.id,person_name:p.name,concept:"Ahorro personal · "+g.concept,amount_cents:0});
        adjustments.push(entry);
        all.push(entry);
      }
      if (entry && cents) {
        entry.discounts.push({grossId:g.id,cents});
        entry.allocations[id] -= cents/100;
        entry.contribution -= cents/100;
      }
      return {...p,cents,entryId:entry?.id ?? null};
    });
    return {grossId:g.id,payerId:payer.id,shares,unallocated:sum ? 0 : saving(g)};
  });
  // Apply out-of-pocket payments after all percentage and payroll calculations.
  const ordered = [...entries].sort((a,b)=>a.income_date.localeCompare(b.income_date) || a.id-b.id);
  // Use credits that expire sooner first when periods overlap.
  const payments = [...direct].sort((a,b)=>a.date_to.localeCompare(b.date_to) ||
    a.date_from.localeCompare(b.date_from) || a.id-b.id).map(row=>{
    let remaining = row.amount_cents;
    for (const entry of ordered) {
      if (entry.person_id!==row.person_id || entry.year!==row.year ||
          entry.income_date<row.date_from || entry.income_date>row.date_to) continue;
      if (row.legacy_income_id && entry.income_date===row.date_from && entry.id<row.legacy_income_id) continue;
      const available = entry.allocations[row.destination_id];
      const cents = Math.min(remaining, Math.round(available*100));
      if (!(cents>0)) continue;
      entry.directPayments.push({id:row.id,cents});
      entry.allocations[row.destination_id] = (Math.round(available*100)-cents)/100;
      entry.contribution = Object.values(entry.allocations).reduce((a,b)=>a+b,0);
      remaining -= cents;
      if (!remaining) break;
    }
    return {...row,remaining};
  });
  const total = all.reduce((sum,e)=>sum+e.contribution,0);
  return {
    entries, adjustments, gross, personal, direct:payments,
    summary: {
      total,
      destinations: destinations.map(d => ({...d, total:all.reduce((sum,e)=>sum+e.allocations[d.id],0)})),
      people: people.map(p => {
        const rows = all.filter(e=>e.person_id===p.id);
        const transfer = rows.reduce((sum,e)=>sum+e.contribution,0);
        return {...p, total:transfer, income:rows.reduce((sum,e)=>sum+e.amount,0),
          reference:rows.reduce((sum,e)=>sum+e.reference,0), share:total ? transfer/total : 0};
      }),
    },
  };
}

type History = ReturnType<typeof calculate>;
export type Payroll = History["entries"][number];

export function payrolls(entries: Payroll[], personId: number) {
  return entries.filter(e => e.person_id === personId && isPayroll(e.concept))
    .sort((a,b)=>b.income_date.localeCompare(a.income_date) || b.id-a.id).slice(0,5);
}

export function estimate(data: History & {rules:RuleRow[]; destinations:Destination[]; people:Person[]},
  samples: Payroll[][], repeat: Gross[], date: string, destination: number,
  onlyDestination: boolean, includeGross: boolean, goal: number | null) {
  if (samples.some(rows=>!rows.length) || !samples.length || !destination) return null;
  const year = Number(date.slice(0,4));
  const incomes = data.people.map((p,i)=>{
    const rows = samples[i];
    const reference = Math.round(rows.reduce((sum,e)=>sum+Math.round(e.reference*100),0)/rows.length);
    const cost = repeat.filter(g=>g.person_id===p.id).reduce((sum,g)=>sum+g.amount_cents-saving(g),0);
    return {id:p.id, year, income_date:date, concept:"Nómina estimada", person_id:p.id,
      person_name:p.name, amount_cents:reference-cost};
  });
  const gross = repeat.map(g=>({...g,year,payroll_date:date,date_to:null,income_id:g.person_id}));
  const paid = gross.filter(g=>!onlyDestination || g.destination_id===destination)
    .reduce((sum,g)=>sum+g.amount_cents,0);
  const prior = [...data.entries,...data.adjustments].filter(e=>e.income_date<=date);
  const otherRules = data.rules.filter(r=>r.destination_id!==destination);
  function project(rate?:number) {
    const rules = rate===undefined ? data.rules : [...otherRules, {
      id:0, year, destination_id:destination, destination_name:"", rate_bps:rate,
      date_from:date, date_to:date, person_id:null, person_name:null,
    }];
    const result = calculate(incomes,rules,data.destinations,data.people,gross,prior);
    const rows = result.entries.map(e=>{
      const bank = Math.round((onlyDestination ? e.allocations[destination] : e.contribution)*100);
      return {...e, bank, rate:e.rates[destination],
        totalRate:Object.values(e.rates).reduce((a,b)=>a+b,0)};
    });
    const bank = rows.reduce((sum,e)=>sum+e.bank,0);
    return {rows, bank, total:bank+(includeGross ? paid : 0),
      pending:result.personal.some(s=>s.unallocated>0)};
  }
  const current = project();
  const maxRate = Math.min(...current.rows.map(r=>10000-r.totalRate+r.rate));
  const base = {current, paid, maxRate};
  if (goal===null || maxRate<0 || project(maxRate).total<goal)
    return {...base,proposal:null};
  // Locate the lowest rate supported by the rule editor that reaches the goal.
  let low = 0, high = maxRate;
  if (project(0).pending) low=1;
  while (low<high) {
    const mid = Math.floor((low+high)/2);
    if (project(mid).total>=goal) high=mid;
    else low=mid+1;
  }
  return {...base,proposal:low<=maxRate ? project(low) : null};
}
