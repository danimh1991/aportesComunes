import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { activeOn, estimate, payrolls, saving } from "./calculation";
import type { Bootstrap } from "./GrossPanel";

const euro = new Intl.NumberFormat("es-ES",{style:"currency",currency:"EUR"});
const money = (value:number) => euro.format(value/100);
const percent = (bps:number) => (bps/100).toLocaleString("es-ES")+" %";
const day = (date:string) => date.split("-").reverse().join("/");
type Props = { data:Bootstrap; today:string; request:(path:string)=>Promise<Bootstrap>; open:boolean; close:()=>void };

export function EstimatePanel({data,today,request,open,close}:Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const element = dialog.current;
    if (!element || !open) return;
    element.showModal();
    return ()=>element.close();
  },[open]);
  const [older,setOlder] = useState<Bootstrap[]>([]);
  const [status,setStatus] = useState("");
  const [destination,setDestination] = useState(data.destinations[0]?.id);
  const [date,setDate] = useState(today.startsWith(String(data.year)) ? today : data.year+"-12-31");
  const [scope,setScope] = useState("all");
  const [includeGross,setIncludeGross] = useState(false);
  const [amount,setAmount] = useState("");
  const [choices,setChoices] = useState<Record<number,boolean>>({});
  const [manual,setManual] = useState<Record<number,number[]>>({});

  useEffect(()=>{
    if (!open) return;
    let cancelled = false;
    async function history() {
      const years = data.years.filter(y=>y<data.year).sort((a,b)=>b-a);
      const entries = [...data.entries];
      const loaded: Bootstrap[] = [];
      try {
        for (const year of years) {
          if (data.people.every(p=>payrolls(entries,p.id).length===5)) break;
          setStatus("Buscando nóminas de años anteriores…");
          const previous = await request("/bootstrap?year="+year);
          if (cancelled) return;
          loaded.push(previous);
          entries.push(...previous.entries);
        }
        setOlder(loaded);
        setStatus("");
      } catch {
        if (!cancelled) setStatus("No se pudo completar el historial. Se usan las nóminas disponibles.");
      }
    }
    void history();
    return ()=>{cancelled=true;};
  },[open,data,request]);

  const entries = [data,...older].flatMap(d=>d.entries).sort((a,b)=>b.income_date.localeCompare(a.income_date)||b.id-a.id);
  const samples = data.people.map(p=>manual[p.id] ?
    entries.filter(e=>e.person_id===p.id && manual[p.id].includes(e.id)) : payrolls(entries,p.id));
  const recent = new Set(samples.flatMap(rows=>rows[0]?.grossIds ?? []));
  const included = new Set(samples.flat().flatMap(e=>e.grossIds));
  const options = [...data.gross.filter(g=>activeOn(g,date)),
    ...[data,...older].flatMap(d=>d.gross).filter(g=>!g.date_to && included.has(g.id))];
  const checked = (g:Bootstrap["gross"][number]) => choices[g.id] ?? (!!g.date_to || recent.has(g.id));
  const repeat = options.filter(checked);
  const goal = /^\d{1,9}([.,]\d{1,2})?$/.test(amount) ? Math.round(Number(amount.replace(",","."))*100) : null;
  const validDate = date.startsWith(data.year+"-");
  const result = open && validDate ? estimate(data,samples,repeat,date,destination,
    scope==="one",includeGross,goal) : null;
  const selected = data.destinations.find(d=>d.id===destination)?.name;
  const shown = result?.proposal ?? result?.current;
  const name = (id:number|null) => id===null ? "Ahorro personal" : data.destinations.find(d=>d.id===id)?.name;

  if (!open) return null;
  return <dialog ref={dialog} className="modal gross-panel estimate" aria-labelledby="estimate-title"
    onCancel={event=>{event.preventDefault();close();}}
    onClick={event=>{if(event.target===event.currentTarget) close();}}>
    <div className="estimate-content">
      <header>
        <h2 id="estimate-title">Cálculo aproximado</h2>
        <button className="modal-close" aria-label="Cerrar simulador" onClick={close}><X size={19}/></button>
      </header>
      <p>Una nómina por persona, con la media de hasta cinco netos de referencia. La simulación no cambia las reglas guardadas.</p>
      {status && <p role="status">{status}</p>}
      <div className="form-grid">
        <label><span>Fecha para aplicar las reglas</span><input type="date" min={data.year+"-01-01"} max={data.year+"-12-31"} value={date} onChange={e=>setDate(e.target.value)}/></label>
        <label><span>Porcentaje que quieres ajustar</span>
          <select value={destination} onChange={e=>setDestination(+e.target.value)}>
            {data.destinations.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <label><span>Objetivo conjunto de ambos (€)</span>
          <input inputMode="decimal" placeholder="Ej. 2000" value={amount} onChange={e=>setAmount(e.target.value)}/>
        </label>
        <label><span>¿Qué suma quieres alcanzar?</span><select value={scope} onChange={e=>setScope(e.target.value)}>
          <option value="all">Todos los destinos</option><option value="one">Solo {selected}</option>
        </select></label>
      </div>
      <label className="estimate-check"><input type="checkbox" checked={includeGross} onChange={e=>setIncludeGross(e.target.checked)}/>Contar también lo pagado en bruto dentro del objetivo</label>
      {amount && goal===null && <p role="alert">Escribe el objetivo sin separador de miles y con hasta dos decimales.</p>}
      {!validDate && <p role="alert">Elige una fecha de {data.year}.</p>}
      {!destination && <p role="alert">Crea un destino para simular el reparto.</p>}
      {samples.some(rows=>!rows.length) && <p role="alert">Selecciona al menos una nómina por persona en el historial inferior.</p>}
      {result && shown && <>
        <div className="estimate-cards" aria-live="polite">
          <div><small>Con las reglas actuales</small><strong>{money(result.current.total)}</strong>
            <small>{result.current.rows.map(r=>r.person_name+" "+percent(r.rate)).join(" · ")} en {selected}</small></div>
          {result.proposal && <div><small>Porcentaje para {selected}</small><strong>{percent(shown.rows[0].rate)}</strong>
            <small>Estimación conjunta de {money(shown.total)}</small></div>}
        </div>
        {goal!==null && !result.proposal && <p role="alert">El objetivo supera lo disponible manteniendo los demás porcentajes. El límite para {selected} es {percent(Math.max(0,result.maxRate))}.</p>}
        {result.proposal && <p>Se aplica el mismo porcentaje a ambos en {selected}. Los demás destinos mantienen sus reglas. Se redondea hacia arriba a la centésima de punto necesaria.</p>}
        <div className="estimate-grid">
          {shown.rows.map((r,i)=><div className="gross-preview" key={r.id}>
            <b>{r.person_name}</b>
            <small>Media de {samples[i].length} de 5 nóminas · {euro.format(r.reference)} de referencia</small>
            <div>Neto estimado <b>{euro.format(r.amount)}</b></div>
            {data.destinations.filter(d=>r.rates[d.id] || r.allocations[d.id] || d.id===destination).map(d=>
              <div key={d.id}>{d.name} · {percent(r.rates[d.id])}<b>{euro.format(r.allocations[d.id])}</b></div>)}
            {result.proposal && <div>Con las reglas actuales <b>{money(result.current.rows[i].bank)}</b></div>}
            <div>{scope==="one" ? "A "+selected : "A transferir"} <strong>{money(r.bank)}</strong></div>
          </div>)}
        </div>
        <p>Transferencias conjuntas <b>{money(shown.bank)}</b> · Pagado en bruto <b>{money(result.paid)}</b> · Recursos totales <b>{money(shown.bank+result.paid)}</b></p>
        {shown.rows.some(r=>Object.values(r.allocations).some(v=>v<0)) && <p>Los importes negativos son saldos a favor. Se descuentan de la suma.</p>}
        {shown.pending && <p role="alert">Hay ahorro personal pendiente de repartir por falta de un objetivo.</p>}
        {shown.rows.some(r=>r.amount<0 || r.totalRate>10000 || r.contribution>r.amount+0.005) && <p role="alert">Revisa los importes. La simulación supera el neto disponible de una persona.</p>}
      </>}
      <h3>Aportes en bruto que se repetirán</h3>
      <p>Se marcan los periodos vigentes en la fecha elegida y los aportes puntuales de la última nómina seleccionada. Cada uno se simula una vez.</p>
      {options.map(g=><label key={g.id} className="estimate-check">
        <input type="checkbox" checked={checked(g)} onChange={e=>setChoices({...choices,[g.id]:e.target.checked})}/>
        <span>{g.concept} · {money(g.amount_cents)} · {name(g.destination_id)}
          <small>{day(g.payroll_date)}{g.date_to && " – "+day(g.date_to)} · {data.people.find(p=>p.id===g.person_id)?.name} · {money(saving(g))} para {name(g.saving_destination_id)}</small>
        </span>
      </label>)}
      {!options.length && <small>Sin aportes vinculados a estas nóminas.</small>}
      {data.adjustments.some(a=>a.grossIds.length) && <p role="alert">Hay aportes sin vincular que quedan fuera de la estimación.</p>}
      <details>
        <summary>Revisar las nóminas utilizadas</summary>
        <p>Se detectan los conceptos «nómina», «sueldo» y «salario», excluyendo extras y bonus. Puedes elegir hasta cinco ingresos por persona.</p>
        <div className="estimate-grid">{data.people.map((p,i)=><section key={p.id}>
          <b>{p.name} · {samples[i].length}/5</b>
          <div className="estimate-history">{entries.filter(e=>e.person_id===p.id).map(e=>{
            const ids = samples[i].map(row=>row.id);
            return <label className="estimate-check" key={e.id}>
              <input type="checkbox" checked={ids.includes(e.id)} disabled={ids.length>=5 && !ids.includes(e.id)}
                onChange={event=>setManual({...manual,[p.id]:event.target.checked ? [...ids,e.id] : ids.filter(id=>id!==e.id)})}/>
              <span>{e.concept}<small>{day(e.income_date)} · {euro.format(e.reference)} de referencia</small></span>
            </label>;
          })}</div>
        </section>)}</div>
        <button className="secondary-button" onClick={()=>{setManual({});setChoices({});}}>Restaurar selección automática</button>
      </details>
    </div>
  </dialog>;
}
