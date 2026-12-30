import { useState } from "react";
import { ChevronDown, Pencil, Trash2 } from "lucide-react";
import { calculate, type Direct } from "./calculation";
import type { Bootstrap } from "./GrossPanel";

const euro = new Intl.NumberFormat("es-ES",{style:"currency",currency:"EUR"});
const money = (cents:number)=>euro.format(cents/100);
const day = (date:string)=>date.split("-").reverse().join("/");
type Props = {data:Bootstrap; today:string; request:(path:string,init:RequestInit)=>Promise<unknown>; reload:()=>Promise<void>};

export function DirectPanel({data,today,request,reload}:Props) {
  const {year,people,destinations,direct,entries} = data;
  const [open,setOpen] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const month = today.startsWith(year+"-") ? Number(today.slice(5,7)) : 1;
  const blank = {
    id:0, year, date_from:new Date(Date.UTC(year,month-1,1)).toISOString().slice(0,10),
    date_to:new Date(Date.UTC(year,month,0)).toISOString().slice(0,10),
    person_id:people[0]?.id, destination_id:destinations[0]?.id,
    concept:"", amount:"",
  };
  const [form,set] = useState(blank);
  const {amount,...fields} = form;
  const row:Direct = {...fields, concept:form.concept.trim(), amount_cents:Math.round(Number(amount.replace(",","."))*100)};
  const validPeriod = row.date_from.startsWith(year+"-") && row.date_to.startsWith(year+"-") && row.date_from<=row.date_to;
  const ready = validPeriod && /^\d+([.,]\d{1,2})?$/.test(amount) && row.amount_cents>0 && row.amount_cents<=900000000000 &&
    !!row.person_id && !!row.destination_id;
  const previewId = row.id || Math.max(0,...direct.map(d=>d.id))+1;
  const preview = open && ready ? calculate(entries,data.rules,destinations,people,data.gross,[],
    [...direct.filter(d=>d.id!==row.id),{...row,id:previewId}]) : null;
  const payment = preview?.direct.find(d=>d.id===previewId);
  const pending = direct.reduce((sum,d)=>sum+d.remaining,0);
  const total = direct.reduce((sum,d)=>sum+d.amount_cents,0);
  const destination = destinations.find(d=>d.id===row.destination_id)?.name;

  async function change(method:"POST"|"PUT"|"DELETE", item:Direct) {
    if (method==="DELETE" && !window.confirm("¿Eliminar el aporte directo «"+item.concept+"»?")) return;
    setBusy(true);
    setError("");
    try {
      await request("/direct"+(item.id ? "/"+item.id : ""), {
        method, body:method==="DELETE" ? undefined : JSON.stringify(item),
      });
      set(blank);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar el cambio.");
    } finally { setBusy(false); }
  }

  return <section className="panel gross-panel">
    <button className="gross-toggle" aria-expanded={open} onClick={()=>setOpen(!open)}>
      <span><b>Aportes directos</b><small>{direct.length
        ? money(total-pending)+" descontados en "+year+(pending ? " · "+money(pending)+" sin aplicar" : "")
        : "Descontar un gasto pagado de tu bolsillo"}</small></span>
      <ChevronDown size={20}/>
    </button>
    {open && <form onSubmit={e=>{e.preventDefault(); if(ready && row.concept) void change(row.id ? "PUT":"POST",row);}}>
      <p>El importe se descuenta una sola vez, empezando por la primera transferencia del periodo. Si queda saldo, se aplica a las siguientes hasta la fecha final incluida.</p>
      <fieldset className="form-grid" disabled={busy}>
        <label><span>Quién pagó</span><select value={form.person_id} onChange={e=>set({...form,person_id:+e.target.value})}>
          {people.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
        </select></label>
        <label><span>Destino</span><select value={form.destination_id} onChange={e=>set({...form,destination_id:+e.target.value})}>
          {destinations.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
        </select></label>
        <label><span>Válido desde</span><input type="date" required min={year+"-01-01"} max={year+"-12-31"} value={form.date_from} onChange={e=>set({...form,date_from:e.target.value})}/></label>
        <label><span>Válido hasta</span><input type="date" required min={form.date_from || year+"-01-01"} max={year+"-12-31"} value={form.date_to} onChange={e=>set({...form,date_to:e.target.value})}/></label>
        <label><span>Concepto</span><input required maxLength={120} placeholder="Parking" value={form.concept} onChange={e=>set({...form,concept:e.target.value})}/></label>
        <label><span>Importe pagado (€)</span><input inputMode="decimal" required placeholder="25,00" value={amount} onChange={e=>set({...form,amount:e.target.value})}/></label>
      </fieldset>
      {!validPeriod && <p role="alert">Elige un periodo de {year} que termine el mismo día o después del inicio.</p>}
      {validPeriod && amount && !ready && <p role="alert">Revisa el importe. Usa hasta dos decimales.</p>}
      {payment && <div className="gross-preview">
        <b>Transferencias a {destination}</b>
        {preview?.entries.map(e=>{
          const applied = e.directPayments.find(p=>p.id===payment.id);
          return applied && <div key={e.id}><span>{day(e.income_date)} · {e.concept}<small>Descuento de {money(applied.cents)}</small></span>
            <strong>{euro.format(e.allocations[row.destination_id])}</strong></div>;
        })}
        {!!payment.remaining && <div>Sin aplicar en el periodo <strong>{money(payment.remaining)}</strong></div>}
      </div>}
      <div className="gross-actions">
        <button className="primary-button" disabled={busy || !ready || !row.concept}>{form.id ? "Guardar cambios" : "Guardar aporte directo"}</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={()=>{set(blank);setError("");setOpen(false);}}>Cancelar</button>
      </div>
    </form>}
    {error && <p role="alert">{error}</p>}
    {open && [...direct].reverse().map(d=><div className="gross-item" key={d.id}>
      <span><b>{d.concept} · {money(d.amount_cents)}</b>
        <small>{day(d.date_from)} – {day(d.date_to)} · {people.find(p=>p.id===d.person_id)?.name} · {destinations.find(dest=>dest.id===d.destination_id)?.name}</small>
        {entries.map(e=>{
          const applied = e.directPayments.find(p=>p.id===d.id);
          return applied && <small key={e.id}>{money(applied.cents)} descontados · {e.concept} del {day(e.income_date)}</small>;
        })}
        {!!d.remaining && <small>Sin aplicar en el periodo · {money(d.remaining)}</small>}
      </span>
      <button className="icon-button" disabled={busy} aria-label={"Editar "+d.concept} onClick={e=>{
        set({id:d.id,year,concept:d.concept,person_id:d.person_id,destination_id:d.destination_id,
          date_from:d.date_from,date_to:d.date_to,amount:String(d.amount_cents/100)});
        e.currentTarget.closest("section")?.scrollIntoView({block:"start"});
      }}><Pencil size={16}/></button>
      <button className="icon-button" disabled={busy} aria-label={"Eliminar "+d.concept} onClick={()=>void change("DELETE",d)}><Trash2 size={16}/></button>
    </div>)}
  </section>;
}
