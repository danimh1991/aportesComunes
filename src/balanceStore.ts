import {cutoff, palette, parseDate, type Ledger, type Label, type Movement, type Summary} from "./bank";

const kinds = ["summaries","pending","recent","rules"] as const;
const response = (value:unknown,status=200)=>Response.json(value,{status,headers:{"Cache-Control":"no-store"}});
const positive = (n:number)=>Number.isSafeInteger(n) && n>0;
const text = (s:string,max:number)=>typeof s==="string" && s.trim().length>0 && s.length<=max;
const label = (l:Label)=>l && typeof l.category==="string" && Object.hasOwn(palette,l.category) && text(l.sub,60);
const movement = (m:Movement)=>label(m) && text(m.concept,2000) && positive(m.cents)
  && text(m.date,10) && parseDate(m.date)===m.date && Object.keys(m).length===5;
const summaryKey = (s:Summary)=>JSON.stringify([s.month,s.category,s.sub]);

function valid(ledger:Ledger) {
  if (!ledger || !kinds.every(k=>Array.isArray(ledger[k]))) return false;
  const totals=new Map<string,{count:number;cents:number}>();
  for (const s of ledger.summaries) {
    if (!label(s) || Object.keys(s).length!==5 || !/^\d{4}-(0[1-9]|1[012])$/.test(s.month)
        || !positive(s.cents) || !positive(s.count) || totals.has(summaryKey(s))) return false;
    totals.set(summaryKey(s),{count:s.count,cents:s.cents});
  }
  for (const m of ledger.recent) {
    if (!movement(m)) return false;
    const group=totals.get(summaryKey({...m,month:m.date.slice(0,7),count:1}));
    if (!group || --group.count<0 || (group.cents-=m.cents)<0 || (!group.count && group.cents!==0)) return false;
  }
  return ledger.pending.every(m=>movement(m) && m.category==="Otros" && m.sub==="Sin clasificar")
    && ledger.rules.every(r=>Array.isArray(r) && r.length===2 && /^[a-f0-9]{64}$/.test(r[0])
      && label(r[1]) && Object.keys(r[1]).length===2);
}

export function prune(db:D1Database,since=cutoff()) {
  return db.prepare("DELETE FROM balance_records WHERE kind='recent' AND json_extract(payload,'$.date') < ?").bind(since).run();
}

export async function balanceApi(request:Request,db:D1Database) {
  const since=cutoff();
  if (request.method==="GET") {
    await prune(db,since);
    const [version,records]=await db.batch([
      db.prepare("SELECT revision FROM balance_version WHERE id=1"),
      db.prepare("SELECT kind,payload FROM balance_records ORDER BY rowid"),
    ]);
    const ledger:Ledger={summaries:[],pending:[],recent:[],rules:[]};
    for (const row of records.results as {kind:keyof Ledger;payload:string}[]) {
      ledger[row.kind].push(JSON.parse(row.payload));
    }
    return response({ledger,revision:(version.results[0] as {revision:string}).revision,since});
  }
  if (request.method!=="PUT") return response({error:"Método no permitido."},405);
  const body=await request.json<{ledger:Ledger;revision:string}>().catch(()=>null);
  if (!body || !text(body.revision,64) || !valid(body.ledger)) return response({error:"Revisa los datos del balance."},400);
  const {ledger}=body;
  ledger.recent=ledger.recent.filter(m=>m.date>=since);
  // D1 executes the batch atomically. Only the writer that won the revision check can modify records.
  const revision=crypto.randomUUID();
  const guard="(SELECT revision FROM balance_version WHERE id=1)=?";
  const statements=[
    db.prepare("UPDATE balance_version SET revision=? WHERE id=1 AND revision=? RETURNING revision").bind(revision,body.revision),
    db.prepare("DELETE FROM balance_records WHERE "+guard).bind(revision),
  ];
  for (const kind of kinds) {
    const records=ledger[kind];
    for (let i=0;i<records.length;i+=200) {
      statements.push(db.prepare("INSERT INTO balance_records(kind,payload) SELECT ?,value FROM json_each(?) WHERE "+guard)
        .bind(kind,JSON.stringify(records.slice(i,i+200)),revision));
    }
  }
  const [result]=await db.batch(statements);
  if (!result.results.length) return response({error:"El balance cambió en otro dispositivo. Vuelve a abrirlo antes de guardar."},409);
  return response({ledger,revision,since});
}
