import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { build } from "esbuild";
import { calculate } from "../src/calculation.ts";

const people = [{id:1},{id:2}];
const destinations = [{id:1},{id:2}];
const rules = destinations.map(({id}) => ({
  destination_id:id, date_from:"2026-01-01", date_to:"2026-12-31", rate_bps:id===1?2000:1000
}));
const gross = {id:1,year:2026,payroll_date:"2026-02-01",concept:"Guardería",
  person_id:1,destination_id:1,amount_cents:50000,saving_bps:3000};
function run(a,b,rows) {
  const net = [a,b].map((amount_cents,i)=>({id:i+1,person_id:i+1,income_date:"2026-02-01",amount_cents}));
  return calculate(net,rules,destinations,people,rows);
}

test("El ahorro se queda en el destino y el esfuerzo del pagador se mantiene",()=>{
  const result = run(265000,200000,[gross]);
  assert.deepEqual(result.summary.people.map(p=>p.reference),[3000,2000]);
  assert.deepEqual(result.entries.map(p=>p.amount),[2650,2000]);
  assert.deepEqual(result.entries.map(p=>p.allocations[1]),[250,400]);
  assert.deepEqual(result.entries.map(p=>p.allocations[2]),[300,200]);
  const other = run(300000,165000,[{...gross,person_id:2}]);
  assert.deepEqual(other.entries.map(p=>p.allocations[1]),[600,50]);
  assert.equal(other.summary.total,run(300000,200000,[]).summary.total-350);
});

test("El destino del beneficio cambia el reparto, sin alterar la transferencia total",()=>{
  const first = {...gross,amount_cents:41300,saving_bps:4300};
  const here = run(250000,250000,[first]);
  const there = run(250000,250000,[{...first,saving_destination_id:2}]);
  assert.equal(here.entries[0].allocations[1],311.67);
  assert.equal(there.entries[0].allocations[1],134.08);
  assert.equal(there.entries[0].allocations[2],451.13);
  assert.equal(here.summary.total,there.summary.total);
  assert.deepEqual(here.entries[1],there.entries[1]);
  const mixed = run(250000,250000,[first,{...gross,id:2,saving_destination_id:2}]);
  assert.deepEqual(mixed.entries[0].grossIds,[1,2]);
  assert.equal(mixed.entries[0].reference,3085.41);
  assert.ok(mixed.entries[0].allocations[1]<0);
});

test("Si hay dos ingresos en el mismo mes, se puede elegir la nómina",()=>{
  const rows=[1,2].map(id=>({id,person_id:1,income_date:"2026-02-16",amount_cents:100000}));
  const pending=calculate(rows,rules,destinations,people,[gross]);
  assert.equal(pending.adjustments.length,1);
  const linked=calculate(rows,rules,destinations,people,[{...gross,income_id:2}]);
  assert.equal(linked.adjustments.length,0);
  assert.deepEqual(linked.entries.map(e=>e.reference),[1000,1350]);
});
const parking = {id:1,year:2026,date_from:"2026-02-01",date_to:"2026-03-01",person_id:1,destination_id:1,
  concept:"Parking",amount_cents:2500};
test("El parking reduce solo la transferencia del pagador a Común después del bruto",()=>{
  const rows = [265000,200000].map((amount_cents,i)=>({id:i+1,year:2026,person_id:i+1,
    income_date:"2026-02-01",amount_cents}));
  const before = calculate(rows,rules,destinations,people,[gross]);
  const after = calculate(before.entries,rules,destinations,people,[gross],[],[parking]);
  assert.deepEqual(after.entries[1],before.entries[1]);
  assert.deepEqual(after.entries[0].allocations,{1:225,2:300});
  assert.equal(after.entries[0].reference,3000);
  assert.equal(after.summary.total,before.summary.total-25);
  assert.equal(after.direct[0].remaining,0);
});
test("El saldo directo pendiente se descuenta una sola vez en orden de fecha",()=>{
  const rows = [3,2,1].map(id=>({id,year:2026,person_id:1,income_date:"2026-0"+id+"-01",amount_cents:10000}));
  const apply = (entries,d)=>calculate(entries,rules,destinations,people,[],[],[d]);
  const first = apply(rows.slice(1),parking);
  assert.equal(first.direct[0].remaining,500);
  const next = apply([rows[0],...first.entries],first.direct[0]);
  assert.deepEqual(next.entries.map(e=>e.allocations[1]),[15,0,20]);
  assert.equal(next.direct[0].remaining,0);
  const limited = apply(rows,{...parking,date_to:"2026-02-01"});
  assert.deepEqual(limited.entries.map(e=>e.allocations[1]),[20,0,20]);
  assert.equal(limited.direct[0].remaining,500);
});
test("Los aportes que caducan antes tienen prioridad al solaparse",()=>{
  const rows = [2,3].map(id=>({id,year:2026,person_id:1,income_date:"2026-0"+id+"-01",amount_cents:10000}));
  const short = {...parking,id:2,date_to:"2026-02-28",amount_cents:1500};
  const result = calculate(rows,rules,destinations,people,[],[],[parking,short]);
  assert.deepEqual(result.direct.map(d=>d.remaining),[0,0]);
  assert.deepEqual(result.entries.map(e=>e.allocations[1]),[0,0]);
});
test("Migraciones y API sobre SQLite en memoria",async()=>{
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations").sort()) db.exec(readFileSync("migrations/"+file,"utf8"));
  const bundle = await build({entryPoints:["src/worker.ts"],bundle:true,format:"esm",write:false});
  const {default:worker} = await import("data:text/javascript;base64,"+Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
  const DB = {
    prepare(sql) {
      const stmt=db.prepare(sql);
      let params=[];
      return {
        bind(...args){params=args;return this;},
        first(){return stmt.get(...params);},
        all(){return {results:stmt.all(...params)};},
        run(){const r=stmt.run(...params);return {meta:{changes:r.changes,last_row_id:r.lastInsertRowid}};}
      };
    },
    batch(stmts){return stmts.map(stmt=>stmt.all());}
  };
  async function api(path,method="GET",body,status=200) {
    const response=await worker.fetch(new Request("http://localhost/api/"+path,{
      method,headers:{Cookie:"aportes_session=test"},body:JSON.stringify(body)
    }),{DB,APP_PIN:"test"});
    const json=await response.json();
    assert.equal(response.status,status,JSON.stringify(json.error));
    return json;
  }
  const original=await api("bootstrap?year=2026");
  const direct = await api("direct","POST",parking,201);
  const path = "direct/"+direct.id;
  await api(path,"PUT",{...parking,amount_cents:-1},400);
  for (const invalid of [{date_from:"2026-02-30"},{date_to:"2026-02-29"},{date_to:"2026-01-31"},
    {date_to:"2027-01-01"},{date_to:null}]) await api(path,"PUT",{...parking,...invalid},400);
  await api(path,"PUT",{...parking,amount_cents:1234,date_to:"2026-02-28"});
  const edited = (await api("bootstrap?year=2026")).direct[0];
  assert.equal(edited.amount_cents,1234);
  assert.equal(edited.date_from,parking.date_from);
  assert.equal(edited.date_to,"2026-02-28");
  assert.equal((await api("bootstrap?year=2025")).direct.length,0);
  await api(path,"DELETE");
  assert.deepEqual(await api("bootstrap?year=2026"),original);
  const legacy = db.prepare(`INSERT INTO direct_contributions(year,payment_date,concept,person_id,destination_id,amount_cents)
    VALUES(2026,'2026-04-02','Parking',1,1,2500)`).run();
  const old = (await api("bootstrap?year=2026")).direct[0];
  assert.equal(old.date_from,"2026-04-02");
  assert.equal(old.date_to,"2026-12-31");
  await api("direct/"+legacy.lastInsertRowid,"DELETE");
  const first=await api("balance");
  const row={category:"Viajes",sub:"Vuelos",date:"2001-02-01",concept:"Vuelo antiguo",cents:1000};
  const pending={...row,concept:"Sin datos",category:"Otros",sub:"Sin clasificar"};
  const recent={...row,date:first.since,concept:"Vuelo reciente"};
  const summaries=[row,recent].map(m=>({month:m.date.slice(0,7),cents:1000,category:m.category,sub:m.sub,count:1}));
  const ledger={summaries,pending:[pending],recent:[row,recent],rules:[]};
  const saved=await api("balance","PUT",{revision:first.revision,ledger});
  assert.deepEqual(saved.ledger.recent,[recent]);
  await api("balance","PUT",first,409);
  assert.deepEqual(await api("balance"),saved);
  await api("balance","PUT",{...saved,ledger:{...ledger,summaries:[]}},400);
  db.prepare("INSERT INTO balance_records VALUES ('recent',?)").run(JSON.stringify(row));
  await worker.scheduled({}, {DB});
  assert.equal(db.prepare("SELECT count(*) AS n FROM balance_records WHERE kind='recent'").get().n,1);
  assert.deepEqual(await api("balance"),saved);
  const denied=await worker.fetch(new Request("http://localhost/api/balance"),{DB,APP_PIN:"test"});
  assert.equal(denied.status,401);
  const {id}=await api("gross","POST",gross,201);
  await api("gross/"+id,"PUT",{...gross,saving_bps:4300,saving_destination_id:2});
  await api("gross/"+id,"PUT",{...gross,saving_destination_id:99999},400);
  await api("gross/"+id,"PUT",{...gross,saving_bps:10001},400);
  const updated=await api("bootstrap?year=2026");
  assert.equal(updated.gross[0].saving_bps,4300);
  assert.equal(updated.gross[0].saving_destination_id,2);
  assert.deepEqual(updated.entries.map(e=>e.amount),original.entries.map(e=>e.amount));
  assert.equal((await api("bootstrap?year=2025")).gross.length,0);
  await api("gross/"+id,"PUT",{...gross,saving_destination_id:null});
  const personal=await api("bootstrap?year=2026");
  assert.equal(personal.gross[0].saving_destination_id,null);
  assert.equal(personal.personal.length,1);
  await api("gross/"+id,"DELETE");
  assert.deepEqual(await api("bootstrap?year=2026"),original);
  const period={...gross,payroll_date:"2026-12-01",date_to:"2027-01-31"};
  await api("gross","POST",{...period,date_to:"2026-11-30"},400);
  await api("gross","POST",{...period,date_to:"2027-02-29"},400);
  await api("gross","POST",{...period,income_id:1},400);
  const series=await api("gross","POST",period,201);
  const january={date:"2027-01-25",personId:1,concept:"Nómina",amount:2000};
  const income=await api("incomes","POST",{...january,applyGross:false},201);
  const next=()=>api("bootstrap?year=2027");
  assert.equal((await next()).entries[0].reference,2000);
  await api("incomes/"+income.id,"PUT",{...january,applyGross:true});
  assert.equal((await next()).entries[0].reference,2350);
  await api("incomes/import","POST",{year:2027,entries:[{...january,concept:"Bonus",applyGross:true},
    {...january,concept:"Nómina especial",applyGross:false}]},201);
  assert.deepEqual((await next()).entries.map(e=>e.reference),[2000,2350,2350]);
  await api("gross/"+series.id,"PUT",{...period,date_to:"2026-12-31"});
  assert.equal((await next()).gross.length,0);
  assert.equal((await next()).entries[0].reference,2000);
  const active = (await next()).previousRules;
  assert.deepEqual(active.map(r=>[r.destination_id,r.rate_bps,r.person_id]),[[1,2700,null],[2,700,null],[3,100,null]]);
  const periods = active.map(r=>({id:r.id,start:"2027-01-01",end:"2027-12-31"}));
  periods[0].start="2027-02-01";
  const copy = (rows,status)=>api("rules/copy","POST",{year:2027,periods:rows},status);
  await copy(periods.slice(1),409);
  await copy([...periods,periods[0]],400);
  for (const end of ["2027-01-31","2027-02-29","2028-01-01"])
    await copy([{...periods[0],end},...periods.slice(1)],400);
  assert.equal((await next()).rules.length,0);
  assert.equal((await copy(periods,201)).count,3);
  await copy(periods,409);
  const copied = await next();
  assert.equal(copied.rules.length,3);
  assert.deepEqual(copied.previousRules,[]);
  assert.equal(copied.rules.find(r=>r.destination_id===1).date_from,"2027-02-01");
  assert.equal(copied.entries[0].allocations[1],0);
  assert.equal(copied.entries[0].allocations[2],140);
  assert.deepEqual((await api("bootstrap?year=2026")).rules,original.rules);
  await api("years","POST",{year:2028},201);
  await api("years","POST",{year:2029},201);
  await api("rules","POST",{year:2028,destinationId:1,percentage:12.34,dateFrom:"2028-02-29",dateTo:"2028-10-31",personId:2},201);
  const previous = (await api("bootstrap?year=2029")).previousRules;
  assert.equal(previous.length,1);
  await api("rules/copy","POST",{year:2029,periods:[{id:previous[0].id,start:"2029-01-01",end:"2029-12-31"}]},201);
  const personalRule = (await api("bootstrap?year=2029")).rules[0];
  assert.equal(personalRule.rate_bps,1234);
  assert.equal(personalRule.person_id,2);
  db.close();
});

test("Periodo inclusivo, excepciones por ingreso y meses sin nómina",()=>{
  const series={...gross,date_to:"2026-04-30"};
  const entries=["01-31","02-01","02-01","03-15","04-30","05-01"].map((date,id)=>({
    id:id+1,person_id:1,concept:id===2?"Bonus":"Nómina",income_date:"2026-"+date,amount_cents:200000,
  }));
  const project=()=>calculate(entries,rules,destinations,people,[series]);
  assert.deepEqual(project().entries.map(e=>e.reference),[2000,2350,2000,2350,2350,2000]);
  entries[1].apply_gross=0;
  entries[2].apply_gross=1;
  entries[3].apply_gross=0;
  assert.deepEqual(project().entries.map(e=>e.reference),[2000,2000,2350,2000,2350,2000]);
  assert.equal(calculate([],rules,destinations,people,[series]).summary.total,0);
});

test("El ahorro personal se distribuye una vez por cada nómina del periodo",()=>{
  const series={...gross,date_to:"2026-04-30",saving_destination_id:null};
  const entries=[2,3,4].flatMap(m=>[1,2].map(person_id=>({
    id:m*10+person_id,person_id,concept:"Nómina",income_date:"2026-0"+m+"-25",
    amount_cents:person_id===1?265000:200000,
  })));
  const data=calculate(entries,rules,destinations,people,[series]);
  assert.equal(data.personal.length,3);
  assert.deepEqual(data.entries.map(e=>e.allocations[1]),[160,340,160,340,160,340]);
  assert.deepEqual(data.entries.map(e=>e.discounts.length),[1,1,1,1,1,1]);
});

test("Ahorro personal proporcional 60/40 y cambio de pagador",()=>{
  const personal={...gross,saving_destination_id:null};
  const result=run(265000,200000,[personal]);
  assert.deepEqual(result.entries.map(e=>e.allocations[1]),[160,340]);
  assert.deepEqual(result.entries.map(e=>e.allocations[2]),[300,200]);
  assert.deepEqual(result.personal[0].shares.map(s=>s.cents),[9000,6000]);
  const other=run(300000,165000,[{...personal,person_id:2}]);
  assert.deepEqual(other.entries.map(e=>e.allocations[1]),[510,-10]);
  assert.equal(result.summary.total,other.summary.total);
});

test("El céntimo sobrante se reparte una vez y se respetan los demás aportes",()=>{
  const personal={...gross,amount_cents:41300,saving_bps:4300,saving_destination_id:null};
  const result=run(250000,250000,[personal,{...gross,id:2,saving_destination_id:2}]);
  assert.equal(result.personal[0].shares.reduce((a,b)=>a+b.cents,0),17759);
  assert.equal(result.entries[1].allocations[2],250);
});
import { estimate, payrolls } from "../src/calculation.ts";

test("Las cinco nóminas más recientes excluyen extras y bonus",()=>{
  const rows=["Nómina","Nomina marzo","Salario","Sueldo","NÓMINA","Nómina","Nómina extra","Bonus","SS"].map((concept,id)=>({
    concept,id,person_id:1,income_date:"2026-02-0"+(id+1)
  }));
  assert.deepEqual(payrolls(rows,1).map(r=>r.id),[5,4,3,2,1]);
  assert.deepEqual(payrolls(rows,2),[]);
});

test("Objetivo conjunto con bruto, sin duplicar coste, y destino individual",()=>{
  const result=run(265000,200000,[gross]);
  const data={...result,people,destinations,rules};
  const samples=data.entries.map(e=>[e]);
  const simulate=(rows,only,include,goal)=>estimate(data,samples,rows,"2026-02-15",1,only,include,goal);
  const a=simulate([gross],false,false,150000);
  assert.equal(a.current.bank,115000);
  assert.equal(a.proposal.rows[0].rate,2700);
  assert.equal(a.proposal.bank,150000);
  assert.equal(simulate([gross],false,true,165000).proposal.rows[0].rate,2000);
  assert.equal(simulate([gross],true,false,65001).proposal.rows[0].rate,2001);
  assert.equal(simulate([],false,false,150000).current.bank,150000);
  assert.equal(simulate([gross],false,false,500000).proposal,null);
  assert.equal(simulate([{...gross,saving_destination_id:2}],true,false,50000).current.bank,50000);
  const b=simulate([{...gross,saving_destination_id:null}],false,false,150000);
  assert.deepEqual(b.current.rows.map(r=>r.bank),[46000,54000]);
  assert.equal(b.proposal.rows[0].rate,3000);
  assert.equal(estimate(data,[[],samples[1]],[],"2026-02-15",1,false,false,1),null);
});
