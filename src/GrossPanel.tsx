import { useState } from "react";
import { ChevronDown, Pencil, Trash2 } from "lucide-react";
import { calculate, saving, type Gross, type Person, type Destination, type RuleRow } from "./calculation";

type Result = ReturnType<typeof calculate>;
export type Bootstrap = Result & {
  year: number;
  years: number[];
  people: Person[];
  destinations: Destination[];
  rules: RuleRow[];
};

// Combined marginal rates, Ley 35/2006 art. 63 and Madrid DL 1/2010 art. 1.
const bands: [string,number][] = [
  ["Hasta 12.450", 18], ["12.450 – 13.362,22", 20.5], ["13.362,22 – 19.004,63", 22.7],
  ["19.004,63 – 20.200", 24.8], ["20.200 – 35.200", 27.8], ["35.200 – 35.425,68", 31.3],
  ["35.425,68 – 57.320,40", 35.9], ["57.320,40 – 60.000", 39],
  ["60.000 – 300.000", 43], ["Más de 300.000", 45],
];
const euro = new Intl.NumberFormat("es-ES", {style:"currency", currency:"EUR"});
const money = (cents:number) => euro.format(cents / 100);
const decimal = (x:string) => Number(x.replace(",", "."));
const valid = (x:string) => /^\d+([.,]\d{1,2})?$/.test(x);
type Props = {data: Bootstrap; today:string; request:(path:string,init:RequestInit)=>Promise<unknown>; reload:()=>Promise<void>};
export function GrossPanel({data,today,request,reload}:Props) {
  const {year, people, destinations, gross} = data;
  const [open,setOpen] = useState(false);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState("");
  const blank = {
    id:0, year, payroll_date:today.startsWith(String(year)) ? today : year+"-01-01",
    concept:"", person_id:people[0]?.id, destination_id:destinations[0]?.id,
    amount:"", band:"", manual:"", saving_destination_id:0, income_id:null as number|null,
  };
  const [form,set] = useState(blank);
  const rate = form.band === "manual" ? form.manual : form.band;
  const row:Gross = {
    id:form.id, year, person_id:form.person_id, destination_id:form.destination_id,
    saving_destination_id:form.saving_destination_id === -1 ? null : form.saving_destination_id || form.destination_id, income_id:form.income_id,
    payroll_date:form.payroll_date, concept:form.concept.trim(),
    amount_cents:Math.round(decimal(form.amount)*100), saving_bps:Math.round(decimal(rate)*100),
  };
  const ready = valid(form.amount) && row.amount_cents > 0 && valid(rate) && row.saving_bps <= 10000 &&
    !!row.destination_id && !!row.person_id && row.payroll_date.startsWith(year+"-");
  const preview = open && ready ? calculate(data.entries,data.rules,destinations,people,
    [...gross.filter(g => g.id !== row.id),row]) : null;
  const candidates = data.entries.filter(i=>i.person_id===row.person_id &&
    i.income_date.slice(0,7)===row.payroll_date.slice(0,7));
  const affected = preview?.entries.find(e=>e.grossIds.includes(row.id));
  const destinationName = (id:number|null) => id===null ? "Ahorro personal" : destinations.find(d=>d.id===id)?.name;
  const split = preview?.personal.find(s=>s.grossId===row.id);

  async function change(method:"POST"|"PUT"|"DELETE", item:Gross) {
    if (method === "DELETE" && !window.confirm("¿Eliminar el aporte «"+item.concept+"»?")) return;
    setBusy(true);
    setError("");
    try {
      await request("/gross"+(item.id ? "/"+item.id : ""), {
        method, body:method === "DELETE" ? undefined : JSON.stringify(item),
      });
      set(blank);
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "No se pudo guardar el cambio.");
    } finally { setBusy(false); }
  }

  return <section className="panel gross-panel">
    <button className="gross-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span><b>Aportes en bruto</b><small>{gross.length ? money(data.gross.reduce((s,g)=>s+g.amount_cents,0))+" en nómina" : "Añadir retribución flexible"}</small></span>
      <ChevronDown size={20}/>
    </button>
    {open && <form onSubmit={e => {e.preventDefault(); if(ready && row.concept) void change(row.id ? "PUT":"POST",row);}}>
      <p>Usa la fecha de la nómina afectada. Registra el ingreso bancario por el neto que realmente recibiste.</p>
      <fieldset className="form-grid" disabled={busy}>
        <label><span>Fecha de nómina</span><input type="date" min={year+"-01-01"} max={year+"-12-31"} required value={form.payroll_date} onChange={e=>set({...form,payroll_date:e.target.value,income_id:null})}/></label>
        <label><span>Quién paga</span><select value={form.person_id} onChange={e=>set({...form,person_id:+e.target.value,income_id:null})}>{people.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
        <label><span>Concepto</span><input required maxLength={120} placeholder="Guardería" value={form.concept} onChange={e=>set({...form,concept:e.target.value})}/></label>
        <label><span>Destino del gasto</span><select required value={form.destination_id} onChange={e=>set({...form,destination_id:+e.target.value})}>{destinations.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
        <label><span>Destino del ahorro fiscal</span>
          <select value={form.saving_destination_id} onChange={e=>set({...form,saving_destination_id:+e.target.value})}>
            <option value={0}>Mismo destino que el gasto</option>
            <option value={-1}>Ahorro personal</option>
            {destinations.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </label>
        <label><span>Nómina vinculada</span>
          <select value={form.income_id ?? ""} onChange={e=>set({...form,income_id:+e.target.value || null})}>
            <option value="">Automática por fecha o mes</option>
            {candidates.map(i=><option key={i.id} value={i.id}>{i.income_date.slice(8)} · {i.concept} · {euro.format(i.amount)}</option>)}
          </select>
        </label>
        <label><span>Importe bruto (€)</span><input inputMode="decimal" required placeholder="500,00" value={form.amount} onChange={e=>set({...form,amount:e.target.value})}/></label>
        <label><span>Base liquidable general anual · Madrid</span><select required value={form.band} onChange={e=>set({...form,band:e.target.value})}>
          <option value="">Elige tramo o porcentaje</option>
          {bands.map(([label,value])=><option key={value} value={value}>{label} € · {value.toLocaleString("es-ES")} %</option>)}
          <option value="manual">Porcentaje personalizado</option>
        </select></label>
        {form.band==="manual" && <label><span>Ahorro estimado (%)</span><input required inputMode="decimal" placeholder="0 a 100" value={form.manual} onChange={e=>set({...form,manual:e.target.value})}/></label>}
      </fieldset>
      <p>Estimación con los tipos de Madrid de 2026 sobre la base previa al aporte, distinta del sueldo bruto. Se aplica el tipo elegido a todo el importe. Si solo una parte está exenta o cruzas tramos, introduce el porcentaje efectivo.</p>
      {ready && <p className="gross-estimate" aria-live="polite">Coste en nómina <b>{money(row.amount_cents-saving(row))}</b> · Para {destinationName(row.saving_destination_id)} <b>{money(saving(row))}</b></p>}
      {row.saving_destination_id===null && <p>Reduce las transferencias de ambos según su parte del objetivo anual del gasto. El reparto se actualiza al añadir ingresos. Para la otra persona se usa un ingreso del mismo día o el de mayor aportación al destino ese mes.</p>}
      {split && <div className="gross-preview" aria-live="polite">
        <b>Ahorro personal de este aporte</b>
        {split.shares.map(p=><div key={p.id}>{p.name}<b>{money(p.cents)}</b></div>)}
        {!!split.unallocated && <p role="alert">Falta un objetivo de reparto. Revisa las reglas e ingresos del destino.</p>}
      </div>}
      {affected && <div className="gross-preview">
        <b>Transferencias de {affected.person_name} · {affected.income_date.split("-").reverse().join("/")}</b>
        {destinations.map(d=><div key={d.id}>{d.name}<b>{euro.format(affected.allocations[d.id])}</b></div>)}
        <div>Total a transferir <strong>{euro.format(affected.contribution)}</strong></div>
      </div>}
      {preview && !affected && <p role="alert">Sin nómina identificada. El ajuste se contabilizará por separado hasta vincular el ingreso.</p>}
      {!ready && form.amount && rate && <p role="alert">Revisa la fecha, el importe y el porcentaje (0–100). Usa hasta dos decimales sin separador de miles.</p>}
      <div className="gross-actions">
        <button className="primary-button" disabled={busy || !ready || !row.concept}>{form.id ? "Guardar cambios" : "Guardar aporte"}</button>
        <button type="button" className="secondary-button" disabled={busy} onClick={()=>{set(blank);setError("");setOpen(false);}}>Cancelar</button>
      </div>
    </form>}
    {error && <p role="alert">{error}</p>}
    {data.adjustments.map(a=><p role="alert" key={a.id}>{a.concept} · {a.person_name} · Ajuste sin vincular de {euro.format(a.contribution)}. {a.grossIds.length ? "Edita el aporte para elegir la nómina del mes." : "Se aplicará al registrar un ingreso del mes para este destino."}</p>)}
    {data.personal.filter(s=>s.unallocated).map(s=><p role="alert" key={s.grossId}>Sin objetivo de reparto. Quedan {money(s.unallocated)} de ahorro personal por asignar.</p>)}
    {open && gross.map(g=><div className="gross-item" key={g.id}>
      <span><b>{g.concept} · {money(g.amount_cents)}</b>
        <small>{g.payroll_date.split("-").reverse().join("/")} · {people.find(p=>p.id===g.person_id)?.name} · {destinations.find(d=>d.id===g.destination_id)?.name} · {money(saving(g))} para {destinationName(g.saving_destination_id)} ({(g.saving_bps/100).toLocaleString("es-ES")} %)</small>
        {g.saving_destination_id===null && <small>{data.personal.find(s=>s.grossId===g.id)?.shares.map(p=>p.name+" "+money(p.cents)).join(" · ")}</small>}
      </span>
      <button className="icon-button" disabled={busy} aria-label={"Editar "+g.concept} onClick={e=>{
        const manual = String(g.saving_bps/100);
        set({...g,saving_destination_id:g.saving_destination_id===g.destination_id ? 0 : g.saving_destination_id ?? -1,amount:String(g.amount_cents/100),manual,band:bands.some(([,v])=>v===+manual)?manual:"manual"});
        e.currentTarget.closest("section")?.scrollIntoView({block:"start"});
      }}><Pencil size={16}/></button>
      <button className="icon-button" disabled={busy} aria-label={"Eliminar "+g.concept} onClick={()=>void change("DELETE",g)}><Trash2 size={16}/></button>
    </div>)}
  </section>;
}
