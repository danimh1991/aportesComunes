import {useEffect,useMemo,useRef,useState} from "react";
import {ChartPie,Upload,X,Trash2} from "lucide-react";
import {detect,extract,normalize,palette,applyRules,empty,importSummary,migrateLedger,resolveGroup,groupMovements,merchant,withoutDuplicates,type Summary,type Ledger,type Movement,type Label,type Category,type Columns} from "./bank";
import {readBank} from "./readBank";
import type {Bootstrap} from "./GrossPanel";
import "./balance.css";

const euro = new Intl.NumberFormat("es-ES",{style:"currency",currency:"EUR"});
const money = (n:number)=>euro.format(n/100);
const total = (list:{cents:number}[])=>list.reduce((sum,m)=>sum+m.cents,0);
const formatDate = (s:string)=>s.split("-").reverse().join("/");
const categories = Object.keys(palette) as Category[];
function Breakdown({rows}:{rows:Summary[]}) {
  const sum = total(rows);
  const groups = categories.map(category=>{
    const list = rows.filter(m=>m.category===category);
    const subs = new Map<string,Summary[]>();
    for (const m of list) {
      if (!subs.has(m.sub)) subs.set(m.sub,[]);
      subs.get(m.sub)!.push(m);
    }
    return {category,subs,amount:total(list)};
  }).filter(g=>g.amount).sort((a,b)=>b.amount-a.amount);
  let percent = 0;
  const stops = groups.map(g=>{
    const from = percent;
    percent += 100*g.amount/sum;
    return palette[g.category]+" "+from+"% "+percent+"%";
  });
  return <div className="distribution">
    <div className="ring" aria-hidden="true" style={{background:"conic-gradient("+stops.join(",")+")"}}>
      <div><small>Clasificados</small><strong>{money(sum)}</strong><small>{rows.reduce((n,r)=>n+r.count,0)} cargos</small></div>
    </div>
    <div>{groups.map(({category,amount,subs})=><details key={category}>
      <summary><i style={{background:palette[category]}}/>{category} <small>{(100*amount/sum).toLocaleString("es-ES",{maximumFractionDigits:1})} %</small><b>{money(amount)}</b></summary>
      {[...subs].sort((a,b)=>total(b[1])-total(a[1])).map(([sub,list])=>
        <div className="bank-sub" key={sub}>
          <div>{sub}<b>{money(total(list))}</b></div>
          <div className="bank-track"><div style={{width:100*total(list)/amount+"%",background:palette[category]}}/></div>
        </div>)}
    </details>)}</div>
  </div>
}

type Resolve = (rows:Movement[],label:Label|undefined,learn:boolean)=>Promise<void>;
type ReviewProps = {group:Movement[];matches:Movement[];resolve:Resolve;disabled:boolean;individual?:boolean};

function Review({group,matches,resolve,disabled,individual=false}:ReviewProps) {
  const m=group[0];
  const [category,setCategory] = useState<Category>(m.category);
  const [sub,setSub] = useState(m.sub==="Sin clasificar"?"":m.sub);
  const [all,setAll] = useState(!individual);
  const [learn,setLearn] = useState(true);
  const selected=all?matches:group;
  const other=matches.filter(row=>!group.includes(row));
  const scope=group.length===1?"Solo este cargo":"Solo estos "+group.length+" pendientes";
  return <div className="bank-item">
    {group.length>1 && <div className="bank-lines">{group.map((row,i)=>
      <div key={i}><small>{formatDate(row.date)}</small><span>{row.concept}</span><b>{money(row.cents)}</b></div>)}</div>}
    <div><select aria-label="Categoría" value={category} onChange={e=>{setCategory(e.target.value as Category);setSub("")}}>
      {categories.map(c=><option key={c}>{c}</option>)}</select>
      <input aria-label="Subcategoría" placeholder="Subcategoría" value={sub} maxLength={60}
        onChange={e=>setSub(e.target.value)}/></div>
    <label className="bank-scope"><input type="checkbox" checked={learn} onChange={e=>setLearn(e.target.checked)}/>
      Recordar para futuras importaciones</label>
    {!!other.length && <label className="bank-scope"><input type="checkbox" checked={all} onChange={e=>setAll(e.target.checked)}/>
      Aplicar a los {matches.length} cargos similares ya guardados</label>}
    {!all && !!other.length && <small>{scope} en el historial.</small>}
    {all && !!other.length && <details>
      <summary>También se modificarán otros {other.length} cargos, incluso de otros periodos</summary>
      <div className="bank-lines">{other.map((row,i)=>
        <div key={i}><small>{formatDate(row.date)}</small><span>{row.concept} · {row.sub}</span><b>{money(row.cents)}</b></div>)}</div>
    </details>}
    <div>
      <button disabled={disabled} onClick={()=>{
        if(confirm("¿Excluir del balance "+group.length+" cargo(s) por "+money(total(group))+"?")) void resolve(group,undefined,false);
      }}><Trash2 size={14}/> Excluir {group.length>1?group.length:""}</button>
      <button className="bank-save" disabled={disabled || sub.trim()==="Sin clasificar"}
        onClick={()=>void resolve(selected,{category,sub:sub.trim()||category},learn)}>
        Clasificar {selected.length} · {money(total(selected))}
      </button>
    </div>
  </div>
}

type ListProps={groups:Map<string,Movement[]>;disabled:boolean;resolve:Resolve};
function PendingList({rows,groups,disabled,resolve}:ListProps & {rows:Movement[]}) {
  const pendingGroups=groupMovements(rows);
  return <details className="bank-review">
    <summary>Por revisar ({rows.length})<b>{money(total(rows))}</b></summary>
    <p>{pendingGroups.size} conceptos. Abre un grupo para clasificarlo. Los pendientes ya cuentan en el balance.</p>
    {[...pendingGroups].sort((a,b)=>total(b[1])-total(a[1])).map(([name,group])=>
      <details className="bank-entry" key={name}>
        <summary><span>{group.length>1?name[0].toUpperCase()+name.slice(1):group[0].concept}
          <small>{group.length>1?group.length+" cargos":formatDate(group[0].date)}</small></span><b>{money(total(group))}</b></summary>
        <Review group={group} matches={groups.get(name)!} disabled={disabled} resolve={resolve}/>
      </details>)}
  </details>
}

function RecentList({rows,groups,disabled,resolve}:ListProps & {rows:Movement[]}) {
  const [query,setQuery]=useState("");
  const [filter,setFilter]=useState("");
  const [sort,setSort]=useState("latest");
  const filtered=rows.filter(m=>(!filter || (filter==="pending"?m.sub==="Sin clasificar":m.category===filter && m.sub!=="Sin clasificar"))
    && normalize([m.concept,m.category,m.sub,merchant(m.concept)].join(" ")).includes(normalize(query)))
    .sort((a,b)=>sort==="amount"?b.cents-a.cents:sort==="oldest"?a.date.localeCompare(b.date):b.date.localeCompare(a.date));
  return <details className="bank-review bank-recent">
    <summary>Movimientos recientes ({rows.length})</summary>
    <p>Cargos de los últimos tres meses dentro del periodo elegido. Abre cualquiera para corregirlo o excluirlo.</p>
    <div className="bank-tools">
      <label>Buscar<input type="search" placeholder="Concepto o subcategoría" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <label>Filtrar por categoría<select value={filter} onChange={e=>setFilter(e.target.value)}>
        <option value="">Todas</option><option value="pending">Por revisar</option>
        {categories.map(c=><option key={c}>{c}</option>)}</select></label>
      <label>Ordenar<select value={sort} onChange={e=>setSort(e.target.value)}>
        <option value="latest">Más recientes</option><option value="oldest">Más antiguos</option><option value="amount">Mayor gasto</option></select></label>
    </div>
    <div className="bank-tools" role="status">{filtered.length} de {rows.length} cargos<b>{money(total(filtered))}</b></div>
    {filtered.map((m,i)=><details className="bank-entry" key={JSON.stringify([m.date,m.concept,m.cents,m.category,m.sub,i])}>
      <summary><span>{m.concept}<small>{formatDate(m.date)} · {m.sub==="Sin clasificar"?"Por revisar":m.category+(m.category===m.sub?"":" · "+m.sub)}</small></span>
        <b>{money(m.cents)}</b></summary>
      <Review group={[m]} matches={groups.get(merchant(m.concept))!} disabled={disabled} resolve={resolve} individual/>
    </details>)}
  </details>
}

type Sheets = Awaited<ReturnType<typeof readBank>>;
function Preview({sheets,ledger,year,save,cancel,pdf,since,busy}:{since:string;busy:boolean;sheets:Sheets;ledger:Ledger;year:number;save:(ledger:Ledger)=>void;cancel:()=>void;pdf:boolean}) {
  const [index,setIndex] = useState(0);
  const rows = sheets[index].rows;
  const [cols,setCols] = useState(()=>detect(rows));
  const [mode,setMode] = useState("");
  function reset(next:Columns) {setCols(next);setMode("")}
  const {items,invalid,credits,outside} = useMemo(()=>extract(rows,cols,year,new Map()),[cols,rows,year]);
  const [matched,setMatched] = useState<{source:Movement[];rows:Movement[]}|null>(null);
  const [failed,setFailed] = useState(false);
  useEffect(()=>{
    let active=true;
    applyRules(items,ledger.rules).then(result=>{
      if(active)setMatched({source:items,rows:result});
    }).catch(()=>{if(active)setFailed(true)});
    return ()=>{active=false};
  },[items,ledger]);
  const ready = matched?.source===items;
  const candidates = ready?matched.rows:[];
  const unique = withoutDuplicates(candidates,ledger);
  const selected = mode==="merge"?unique:candidates;
  const incoming = importSummary(empty,selected,false,since);
  const savedMonths = new Set([...ledger.summaries.map(s=>s.month),...ledger.pending.map(m=>m.date.slice(0,7))]);
  const overlaps = [...new Set(items.map(m=>m.date.slice(0,7)))].filter(month=>savedMonths.has(month)).sort();
  const keys = ["date","concept","amount","credit"] as const;
  const valid = keys.slice(0,3).every(k=>cols[k]>=0) && new Set(keys.map(k=>cols[k])).size===4;
  const sample = rows[cols.start]||[];
  const count = Math.max(...rows.slice(cols.start,cols.start+30).map(r=>r.length),0);
  return <>
    <div className="bank-tools"><strong>Revisa el extracto de {year}</strong><button className="secondary-button" onClick={cancel}>Cancelar</button></div>
    {pdf && <p>Lectura aproximada del PDF. Solo se buscan líneas que empiezan por fecha. Comprueba los importes y el total con tu banco.</p>}
    {sheets.length>1 && <select aria-label="Hoja" value={index} onChange={e=>{const n=Number(e.target.value); setIndex(n);reset(detect(sheets[n].rows))}}>
      {sheets.map((s,i)=><option key={i} value={i}>{s.name}</option>)}</select>}
    <details open={!valid || !items.length}><summary>Columnas y formato</summary><div className="bank-cols">{keys.map((k,i)=><label key={k}>{["Fecha","Concepto","Importe / debe","Haber (opcional)"][i]}
      <select value={cols[k]} onChange={e=>reset({...cols,[k]:Number(e.target.value)})}>
        <option value={-1}>{i===3?"Sin columna":"Elegir"}</option>
        {Array.from({length:count},(_,n)=><option key={n} value={n}>{n+1} · {sample[n]?.slice(0,40)}</option>)}
      </select></label>)}
      <label>Primera fila de datos<input type="number" min={1} max={rows.length} value={cols.start+1} onChange={e=>reset({...cols,start:Math.min(rows.length-1,Math.max(0,Number(e.target.value)-1))})}/></label>
      {cols.credit<0 && <label>Gastos<select value={Number(cols.reverse)} onChange={e=>reset({...cols,reverse:!!Number(e.target.value)})}><option value={0}>Negativos</option><option value={1}>Positivos</option></select></label>}
    </div></details>
    {!valid ? <p>Selecciona columnas distintas para fecha, concepto, importe y, si existe, haber.</p> : <>
    <p>{credits} abonos omitidos · {outside} de otros años · {invalid} filas sin leer. Las devoluciones no se descuentan.</p>
    {failed ? <p role="alert">No se pudieron consultar las reglas guardadas.</p> : !ready ? <p>Clasificando…</p> :
      !items.length ? <p>No se han detectado cargos. Revisa las columnas, el año y el signo del importe.</p> : <>
      {!!incoming.summaries.length && <Breakdown rows={incoming.summaries}/>}
      {!!incoming.pending.length && <p>{incoming.pending.length} por revisar · {money(total(incoming.pending))}. Podrás clasificarlos o excluirlos al guardar.</p>}
      {!!overlaps.length && <label>Ya hay datos en {overlaps.join(", ")}.
        <select aria-label="Meses coincidentes" value={mode} onChange={e=>setMode(e.target.value)}>
          <option value="">Elige cómo combinar los datos</option>
          <option value="replace">Sustituir los meses coincidentes y sus pendientes</option>
          <option value="merge">Sumar y omitir {candidates.length-unique.length} coincidencias</option>
          <option value="add">Sumar todos, incluidas las coincidencias</option>
        </select>
      </label>}
      <p>Se guardarán los totales, los pendientes y el detalle desde el {formatDate(since)}. Solo se detectan coincidencias con los movimientos conservados.</p>
      <button className="secondary-button bank-main" disabled={busy || !selected.length || (!!overlaps.length && !mode)}
        onClick={()=>save(importSummary(ledger,selected,mode==="replace",since))}>
        Guardar resumen · {money(total(selected))}
      </button>
    </>}
    </>}
  </>
}

type Snapshot = {ledger:Ledger;revision:string;since:string};
type Props = {data:Bootstrap;close:()=>void;request:(path:string,init?:RequestInit)=>Promise<Snapshot>};

export function Balance({data,close,request}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const key = "aportes.balance.v1";
  const [snapshot,setSnapshot] = useState<Snapshot|null>(null);
  const ledger = snapshot?.ledger;
  const [legacy,setLegacy] = useState<string|null>(null);
  useEffect(()=>{
    let active=true;
    request("/balance").then(result=>{
      if (!active) return;
      setSnapshot(result);
      try {setLegacy(localStorage.getItem(key))} catch { /* Local storage may be disabled. */ }
    }).catch(()=>{if(active)setError("No se pudo cargar Balance. Comprueba la conexión y la migración de D1.")});
    return ()=>{active=false};
  },[request]);
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [sheets,setSheets] = useState<Sheets>([]);
  const [pdf,setPdf] = useState(false);
  const [month,setMonth] = useState("");
  const {year,destinations} = data;
  const [destination,setDestination] = useState(()=>destinations.find(d=>normalize(d.name)==="gastos comunes")?.id ??
    destinations.find(d=>normalize(d.name).includes("comun"))?.id ?? destinations[0]?.id);
  useEffect(()=>{
    const el = dialog.current!;
    el.showModal();
    return ()=>el.close();
  },[]);
  const period = year+month;
  const pending = ledger?.pending.filter(m=>m.date.startsWith(period))||[];
  const rows = ledger?.summaries.filter(s=>s.month.startsWith(period))||[];
  const available = useMemo(()=>ledger?[...ledger.pending,...ledger.recent]:[],[ledger]);
  const groups = useMemo(()=>groupMovements(available),[available]);
  const recent = available.filter(m=>m.date.startsWith(period) && snapshot && m.date>=snapshot.since);
  const expenses = total(rows)+total(pending);
  const contributions = [...data.entries,...data.adjustments].filter(e=>e.income_date.startsWith(period))
    .reduce((n,e)=>n+Math.round((e.allocations[destination]||0)*100),0);
  const difference = contributions-expenses;
  async function persist(next:Ledger) {
    if (!snapshot) return false;
    setBusy(true);
    try {
      const result=await request("/balance",{method:"PUT",body:JSON.stringify({revision:snapshot.revision,ledger:next})});
      setSnapshot(result);setError("");setSheets([]);
      return true;
    } catch(e) {
      setError(e instanceof Error?e.message:"No se pudo guardar el balance.");
      return false;
    } finally {setBusy(false)}
  }
  async function transfer() {
    if (!legacy || !snapshot || !ledger) return;
    setBusy(true);
    try {
      const stored=JSON.parse(legacy);
      const local:Ledger=stored.rows?await migrateLedger(stored,snapshot.since):{...empty,...stored};
      const months=new Set([...local.summaries.map(s=>s.month),...local.pending.map(m=>m.date.slice(0,7))]);
      const keep=(date:string)=>!months.has(date.slice(0,7));
      const overlap=ledger.summaries.some(s=>!keep(s.month)) || ledger.pending.some(m=>!keep(m.date));
      if (overlap && !confirm("¿Sustituir los meses coincidentes en la cuenta compartida con los datos locales?")) return;
      const saved=await persist({
        summaries:[...ledger.summaries.filter(s=>keep(s.month)),...local.summaries],
        pending:[...ledger.pending.filter(m=>keep(m.date)),...local.pending],
        recent:[...ledger.recent.filter(m=>keep(m.date)),...local.recent.filter(m=>m.date>=snapshot.since)],
        rules:[...new Map([...ledger.rules,...local.rules])],
      });
      if (saved && localStorage.getItem(key)===legacy) {localStorage.removeItem(key);setLegacy(null)}
    } catch {setError("No se pudo completar el traslado de los datos locales.")}
    finally {setBusy(false)}
  }
  const resolve:Resolve = async (selected,label,learn)=>{
    if (!ledger || !snapshot) return;
    setBusy(true);
    try {await persist(await resolveGroup(ledger,selected,label,snapshot.since,learn))}
    catch {setError("No se pudo actualizar el resumen.")}
    finally {setBusy(false)}
  };
  async function load(f:File) {
    setBusy(true);setError("");
    try {
      const result = await readBank(f);
      if (!result[0]?.rows.length) throw Error("El archivo está vacío.");
      setPdf(/\.pdf$/i.test(f.name));setSheets(result);
    } catch(e) {setError(e instanceof Error?e.message:"No se pudo leer el archivo.")}
    finally {setBusy(false)}
  }
  return <dialog ref={dialog} className="modal estimate balance" aria-labelledby="balance-title"
    onCancel={e=>{e.preventDefault();close()}} onClick={e=>{if(e.target===dialog.current) close()}}>
    <div className="estimate-content">
      <header><div><p className="eyebrow">Cuenta común · {year}</p><h2 id="balance-title">Balance de gastos</h2></div>
        <button className="modal-close" aria-label="Cerrar" onClick={close}><X size={18}/></button></header>
      {error && <p role="alert">{error}</p>}
      {!ledger || !snapshot ? (error?null:<p>Preparando resumen…</p>) : sheets.length ?
        <Preview since={snapshot.since} busy={busy} sheets={sheets} year={year} ledger={ledger} pdf={pdf} cancel={()=>{setSheets([]);setError("")}}
          save={async next=>{if(await persist(next))setMonth("")}}/> :
      <>
        {legacy && <div className="bank-tools">
          <p>Hay datos de la versión local. Puedes trasladarlos a la cuenta compartida y eliminar la copia local.</p>
          <button className="secondary-button" disabled={busy} onClick={transfer}>Trasladar a la cuenta común</button>
          <button disabled={busy} onClick={()=>{if(confirm("¿Borrar solo la copia local de Balance?") && localStorage.getItem(key)===legacy){localStorage.removeItem(key);setLegacy(null)}}}>Borrar copia local</button>
        </div>}
        <input hidden ref={file} type="file" accept=".csv,.xls,.xlsx,.pdf" onChange={e=>{
          const f=e.target.files?.[0];e.target.value="";if(f)void load(f)
        }}/>
        <div className="bank-tools">
          <label>Aportaciones a<select value={destination} onChange={e=>setDestination(Number(e.target.value))}>
            {destinations.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
          <label>Periodo<select value={month} onChange={e=>setMonth(e.target.value)}>
            <option value="">Todo {year}</option>{Array.from({length:12},(_,i)=><option key={i} value={"-"+String(i+1).padStart(2,"0")}>{new Date(year,i,1).toLocaleString("es-ES",{month:"long"})}</option>)}
          </select></label>
          <button className="secondary-button bank-main" disabled={busy} onClick={()=>file.current?.click()}><Upload size={17}/>{busy?"Leyendo…":"Importar extracto"}</button>
        </div>
        {expenses ? <>
          <div className="bank-stats"><div>Aportes calculados<strong>{money(contributions)}</strong></div><div>Gastos importados<strong>{money(expenses)}</strong></div>
            <div className={difference<0?"short":"covered"}>{difference<0?"Faltan":difference?"Sobran":"Cubierto"}<strong>{money(Math.abs(difference))}</strong></div>
          </div>
          <p>Si faltan extractos, el balance del periodo es parcial.</p>
          {!!rows.length && <Breakdown rows={rows}/>}
          {!!pending.length && <PendingList key={period} rows={pending} groups={groups} disabled={busy} resolve={resolve}/>}
          {!!recent.length && <RecentList key={"recent-"+period} rows={recent} groups={groups} disabled={busy} resolve={resolve}/>}
        </> : <div className="bank-empty"><ChartPie size={38}/><h3>Sin cargos en este periodo</h3>
          Aportes calculados de {money(contributions)}. Importa los gastos de la cuenta común para ver el reparto.</div>}
        <footer>Excel (.xls, .xlsx), CSV o PDF con texto. La cuenta compartida conserva los resúmenes y las reglas. Cada cargo se guarda tres meses desde su fecha o hasta resolverlo si queda pendiente.
          {!!ledger.summaries.length || !!ledger.pending.length || !!ledger.rules.length ? <button disabled={busy} onClick={()=>{if(confirm("¿Borrar todos los datos de Balance de todos los años para todos los dispositivos?"))void persist(empty)}}>Borrar Balance de la cuenta compartida</button>:null}
        </footer>
      </>}
    </div>
  </dialog>
}
