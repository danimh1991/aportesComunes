import {test} from "node:test";
import assert from "node:assert/strict";
import {groupMovements,resolveGroup,palette,applyRules,cutoff,withoutDuplicates,empty,importSummary,migrateLedger,resolvePending,classify,detect,extract,merchant,parseMoney,parseDate} from "../src/bank.ts";
import {build} from "esbuild";
import * as xlsx from "@e965/xlsx";
const result=await build({entryPoints:["src/readBank.ts"],bundle:true,format:"esm",write:false,
  external:["pdfjs-dist","pdfjs-dist/*"],platform:"node"});
const {readBank,pdfRow} = await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
const parse=rows=>extract(rows,detect(rows),2026,new Map());
test("Moneda y fechas",()=>{
  for(const s of ["1.234,56 €","1,234.56","1234,56","1 234,56 EUR"]) assert.equal(parseMoney(s),123456);
  for(const s of ["(4,50)","−4.50","4,50-"]) assert.equal(parseMoney(s),-450);
  assert.ok(isNaN(parseMoney("4,50 2,35")));
  assert.equal(parseDate("31/02/2026"),"");
  assert.equal(parseDate("1-2-26"),"2026-02-01");
});
test("CSV con prólogo, campos entre comillas, abonos y cargos coincidentes",async()=>{
  const text='Cuenta\nFecha;Descripción;Importe;Saldo\n02/04/26;"Lidl; Madrid";-20,50;800\n02/04/26;"Lidl; Madrid";-20,50;779,50\n02/04/26;Ingreso;100;879,50\n02/04/25;Otro;-3;123';
  const [{rows}]=await readBank(new File([text],"banco.csv"));
  const r=parse(rows);
  assert.equal(r.items.length,2);
  assert.equal(r.credits,1);
  assert.equal(r.outside,1);
  assert.equal(r.items[0].sub,"Lidl");
  assert.equal(importSummary(empty,r.items,false).summaries[0].count,2);
});
for(const bookType of ["xls","xlsx"])test("Excel "+bookType+" con debe y haber",async()=>{
  const book=xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book,xlsx.utils.aoa_to_sheet([["Fecha","Concepto","Debe","Haber"],[new Date(2026,1,1),"Farmacia",14.95,null],["01/02/26","Ingreso",null,300]]),"Cuenta");
  const file=new File([xlsx.write(book,{type:"buffer",bookType})],"banco."+bookType);
  const [{rows}]=await readBank(file);
  const r=parse(rows);
  assert.equal(r.credits,1);
  assert.equal(r.items[0].date,"2026-02-01");
  assert.equal(r.items[0].cents,1495);
});
test("PDF con fecha valor y saldo",()=>{
  const row=pdfRow("03/02/2026 04/02/2026 Cines Plaza -15,20 1.230,45");
  const m=parse([row]).items[0];
  assert.equal(m.cents,1520);
  assert.equal(m.sub,"Cine");
});
test("Las correcciones prevalecen para el comercio",()=>{
  const label={category:"Ocio",sub:"Juegos"};
  assert.deepEqual(classify("Pago tarjeta Tienda 345",new Map([[merchant("Tienda 123"),label]])),label);
  assert.equal(classify("Uber Eats",new Map()).category,"Restaurantes");
});

test("Viajes y gastos mensuales sin guardar conceptos ni fechas completas",()=>{
  const items=parse([["Fecha","Concepto","Importe"],["02/03/26","Vueling vuelo privado","-12"],["04/03/26","Ryanair","-24"],["01/04/26","Airbnb","-34"]]).items;
  const ledger=importSummary(empty,items,false,"2026-07-01");
  assert.deepEqual(ledger.summaries,[
    {month:"2026-03",category:"Viajes",sub:"Vuelos",count:2,cents:3600},
    {month:"2026-04",category:"Viajes",sub:"Alojamiento",count:1,cents:3400},
  ]);
  assert.equal(JSON.stringify(ledger).includes("privado"),false);
  assert.deepEqual(importSummary(ledger,items.slice(0,2),true).summaries.sort((a,b)=>a.month.localeCompare(b.month)),ledger.summaries);
  assert.equal(importSummary(ledger,items,false).summaries[0].cents,7200);
});
test("Migración y resolución de pendientes sin conservar descripciones",async()=>{
  const rows=parse([["Fecha","Concepto","Importe"],["02/03/26","Lidl Madrid","-12"],["04/03/26","Tienda desconocida","-24"]]).items;
  const ledger=await migrateLedger({rows,rules:[["otra tienda",{category:"Salud",sub:"Consultas"}]]},"2026-07-01");
  assert.equal(ledger.pending.length,1);
  assert.doesNotMatch(JSON.stringify(ledger),/Madrid|otra tienda/);
  const label={category:"Viajes",sub:"Excursiones"};
  const done=await resolvePending(ledger,ledger.pending[0],label,"2026-07-01");
  assert.equal(done.pending.length,0);
  assert.equal(done.summaries[1].cents,2400);
  assert.doesNotMatch(JSON.stringify(done),/desconocida|2026-03-04/);
  assert.equal((await applyRules(rows,done.rules))[1].sub,"Excursiones");
  const ignored=await resolvePending(ledger,ledger.pending[0]);
  assert.equal(ignored.pending.length,0);
  assert.equal(ignored.summaries.length,1);
});
test("Caducidad en Madrid al cumplir tres meses y al final de febrero",()=>{
  assert.equal(cutoff(new Date("2026-12-16T23:10:00Z")),"2026-09-18");
  assert.equal(cutoff(new Date("2026-02-28T12:00:00Z")),"2025-12-01");
  assert.equal(cutoff(new Date("2024-02-28T12:00:00Z")),"2023-11-29");
});
test("Reclasificar y excluir recientes actualiza el total una sola vez",async()=>{
  const since="2026-03-02";
  const items=parse([["Fecha","Concepto","Importe"],["01/03/26","Lidl","-12"],["02/03/26","Lidl","-24"]]).items;
  const ledger=importSummary(empty,items,false,since);
  assert.equal(ledger.recent.length,1);
  assert.deepEqual(withoutDuplicates([items[1],items[1]],ledger),[items[1]]);
  const edited=await resolvePending(ledger,ledger.recent[0],{category:"Viajes",sub:"Hotel"},since);
  assert.deepEqual(edited.summaries.map(s=>s.cents),[1200,2400]);
  const excluded=await resolvePending(edited,edited.recent[0],undefined,since);
  assert.equal(excluded.summaries.length,1);
  assert.equal(excluded.recent.length,0);
});

test("Agrupar recibos, corregir recientes y aprender para el siguiente mes",async()=>{
  const since="2026-09-18";
  const items=parse([["Fecha","Concepto","Importe"],
    ["12/04/26","Octoppus","-20"],["02/11/26","Recibo Octopus Energy España S.L. Ref AB123","-25"],
    ["03/12/26","Adeudo SEPA OCTOPPUS factura 90210","-30"],["05/12/26","Octopus Bar","-8"]]).items;
  const ledger=importSummary(empty,items,false,since);
  const groups=groupMovements([...ledger.pending,...ledger.recent]);
  assert.equal(groups.size,2);
  assert.equal(groups.get("octopus").length,3);
  const label={category:"Facturas",sub:"Luz"};
  const done=await resolveGroup(ledger,groups.get("octopus"),label,since,true);
  assert.equal(done.pending.length,0);
  assert.equal(done.recent.length,3);
  assert.equal(done.summaries.filter(s=>s.sub==="Luz").reduce((n,s)=>n+s.cents,0),7500);
  const next=await applyRules([{...items[0],concept:"Domiciliación Octopus Energy diciembre 2026"},items[3]],done.rules);
  assert.equal(next[0].sub,"Luz");
  assert.notEqual(next[1].sub,"Luz");
  const exception=await resolveGroup(done,[done.recent.find(m=>m.sub==="Luz")],{category:"Gonzalo",sub:"Casa"},since,false);
  assert.ok(palette.Gonzalo);
  assert.deepEqual(exception.rules,done.rules);
  assert.equal(exception.summaries.filter(s=>s.category==="Gonzalo").length,1);
  assert.equal(exception.summaries.reduce((n,s)=>n+s.cents,0),8300);
});
test("Conceptos de comercios distintos mantienen su identidad",()=>{
  assert.equal(merchant("Recibo domiciliado Clínica Ñandú ref 00231"),merchant("CLINICA NANDU 9876"));
  assert.notEqual(merchant("Uber Eats"),merchant("Uber"));
  assert.notEqual(merchant("Recibo 123"),merchant("Recibo 456"));
});
test("Una edición individual se aprende para la próxima importación sin cambiar el resto del historial",async()=>{
  const since="2026-09-01";
  const items=parse([["Fecha","Concepto","Importe"],["01/10/26","Lidl Madrid","-4"],["02/10/26","Lidl Madrid","-5"]]).items;
  const ledger=importSummary(empty,items,false,since);
  const label={category:"Gonzalo",sub:"Merienda"};
  const edited=await resolveGroup(ledger,[items[0]],label,since,true);
  assert.equal(edited.recent[0].category,"Supermercados");
  const persisted=JSON.parse(JSON.stringify(edited));
  const next=await applyRules([{...items[1],concept:"Pago tarjeta LIDL MADRID 123"}],persisted.rules);
  assert.equal(next[0].category,"Gonzalo");
  assert.equal(next[0].sub,"Merienda");
});
