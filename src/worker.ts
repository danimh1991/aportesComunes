interface Env {
  ASSETS: Fetcher;
  DB: D1Database;
  APP_PIN?: string;
}

import { calculate, type Person, type Destination, type RuleRow, type IncomeRow, type Gross, type Direct } from "./calculation";
import { balanceApi, prune } from "./balanceStore";

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
const fail = (message: string, status = 400) => json({ error: message }, status);

function apiPath(pathname: string) {
  return pathname.startsWith("/aportescomunes/") ? pathname.slice("/aportescomunes".length) : pathname;
}

const sessionCookie = "aportes_session";
const configuredPin = (env: Env) => env.APP_PIN?.trim() || "0812";

function isAuthorized(request: Request, env: Env) {
  const expectedCookie = `${sessionCookie}=${encodeURIComponent(configuredPin(env))}`;
  return (request.headers.get("Cookie") ?? "").split(";").some((cookie) => cookie.trim() === expectedCookie);
}

function loginResponse(request: Request, env: Env) {
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return new Response(JSON.stringify({ ok: true }), {
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
      "Set-Cookie": `${sessionCookie}=${encodeURIComponent(configuredPin(env))}; Path=/; HttpOnly; SameSite=Strict${secure}`,
    },
  });
}

async function parseBody(request: Request): Promise<Record<string, unknown>> {
  try { return await request.json() as Record<string, unknown>; }
  catch { throw new Error("Los datos enviados no son válidos."); }
}

function positiveInt(value: unknown, label: string) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${label} no es válido.`);
  return parsed;
}

function validDate(value: unknown, label: string) {
  const text = String(value ?? "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) throw new Error(`${label} no es válida.`);
  return text;
}

function dateInYear(date:unknown,year:unknown):date is string {
  return typeof date==="string" && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number(date.slice(0,4))===year && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date;
}

// Only the rules in force together on the last covered day of the previous year.
const lastRules = `WITH previous AS (
  SELECT * FROM rules WHERE year=?1-1 AND date_from<=printf('%04d-12-31',?1-1)
    AND date_to>=printf('%04d-01-01',?1-1)
), latest AS (
  SELECT * FROM previous WHERE date_to >= (SELECT min(max(date_to),printf('%04d-12-31',?1-1)) FROM previous)
    AND NOT EXISTS (SELECT 1 FROM rules WHERE year=?1)
)`;

async function bootstrap(env: Env, year: number) {
  const [yearsResult, peopleResult, destinationResult, ruleResult, incomeResult, grossResult, directResult, previousResult] = await env.DB.batch([
    env.DB.prepare("SELECT year FROM years ORDER BY year DESC"),
    env.DB.prepare("SELECT id, name FROM people ORDER BY id"),
    env.DB.prepare("SELECT id, name, color, sort_order FROM destinations ORDER BY sort_order, id"),
    env.DB.prepare(`SELECT r.id, r.year, r.destination_id, d.name AS destination_name, r.rate_bps, r.date_from, r.date_to, r.person_id, p.name AS person_name
      FROM rules r JOIN destinations d ON d.id = r.destination_id LEFT JOIN people p ON p.id = r.person_id WHERE r.year = ? ORDER BY r.date_from, d.sort_order`).bind(year),
    env.DB.prepare(`SELECT i.id, i.year, i.income_date, i.concept, i.person_id, p.name AS person_name, i.amount_cents, i.apply_gross
      FROM incomes i JOIN people p ON p.id = i.person_id WHERE i.year = ? ORDER BY i.income_date DESC, i.id DESC`).bind(year),
    env.DB.prepare(`SELECT * FROM gross_contributions
      WHERE payroll_date <= ? AND COALESCE(date_to, payroll_date) >= ?
      ORDER BY payroll_date DESC, id DESC`).bind(year+"-12-31",year+"-01-01"),
    env.DB.prepare(`SELECT d.id,d.year,d.concept,d.person_id,d.destination_id,d.amount_cents,
      COALESCE(i.income_date,d.payment_date) AS date_from,
      COALESCE(d.date_to,d.year || '-12-31') AS date_to, i.id AS legacy_income_id
      FROM direct_contributions d LEFT JOIN incomes i ON d.income_id=i.id
        AND i.person_id=d.person_id AND i.year=d.year WHERE d.year=?`).bind(year),
    env.DB.prepare(`${lastRules} SELECT r.*,d.name AS destination_name,p.name AS person_name
      FROM latest r JOIN destinations d ON d.id=r.destination_id LEFT JOIN people p ON p.id=r.person_id
      ORDER BY d.sort_order,r.person_id,r.id`).bind(year),
  ]);
  const years = (yearsResult.results as { year: number }[]).map((item) => item.year);
  const people = peopleResult.results as Person[];
  const destinations = destinationResult.results as Destination[];
  const rules = ruleResult.results as RuleRow[];
  const incomes = incomeResult.results as IncomeRow[];
  return { year, years, people, destinations, rules, previousRules:previousResult.results,
    ...calculate(incomes, rules, destinations, people, grossResult.results as Gross[], [], directResult.results as Direct[]) };
}

async function handleApi(request: Request, env: Env, path: string) {
  const url = new URL(request.url);
  if (path === "/api/health") return json({ ok: true });
  if (path === "/api/balance") return balanceApi(request,env.DB);

  if (path === "/api/bootstrap" && request.method === "GET") {
    const currentYear = new Date().getFullYear();
    const year = Number(url.searchParams.get("year")) || currentYear;
    return json(await bootstrap(env, year));
  }

  if (path === "/api/years" && request.method === "POST") {
    const body = await parseBody(request);
    const year = positiveInt(body.year, "El año");
    if (year < 2000 || year > 2200) return fail("El año debe estar entre 2000 y 2200.");
    await env.DB.prepare("INSERT INTO years (year) VALUES (?)").bind(year).run();
    return json({ year }, 201);
  }

  if (path === "/api/destinations" && request.method === "POST") {
    const body = await parseBody(request);
    const name = String(body.name ?? "").trim();
    const color = String(body.color ?? "");
    if (!name || name.length > 60) return fail("Escribe un nombre de hasta 60 caracteres.");
    if (!/^#[0-9a-f]{6}$/i.test(color)) return fail("El color no es válido.");
    const result = await env.DB.prepare("INSERT INTO destinations (name, color, sort_order) VALUES (?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM destinations))").bind(name, color).run();
    return json({ id: result.meta.last_row_id }, 201);
  }

  const directMatch = path.match(/^\/api\/direct\/(\d+)$/);
  if (directMatch && request.method === "DELETE") {
    const result = await env.DB.prepare("DELETE FROM direct_contributions WHERE id=?").bind(Number(directMatch[1])).run();
    return result.meta.changes ? json({ok:true}) : fail("No se encontró el aporte.",404);
  }
  if ((path === "/api/direct" && request.method === "POST") || (directMatch && request.method === "PUT")) {
    const body = await parseBody(request) as Partial<Direct>;
    const {year, date_from:start, date_to:end, person_id:person, destination_id:destination, amount_cents:amount} = body;
    const concept = typeof body.concept === "string" ? body.concept.trim() : "";
    if (!dateInYear(start,year) || !dateInYear(end,year) || start>end)
      return fail("Elige un periodo válido dentro del año seleccionado.");
    if (!concept || concept.length>120 || typeof amount!=="number" || !Number.isSafeInteger(amount) ||
        amount<=0 || amount>900000000000 || !Number.isInteger(person) || !Number.isInteger(destination))
      return fail("Revisa los datos del aporte directo.");
    if (!await env.DB.prepare("SELECT 1 FROM people, destinations, years WHERE people.id=? AND destinations.id=? AND years.year=?")
      .bind(person,destination,year).first()) return fail("Revisa la persona, el destino y el año.");
    const fields = [year,start,concept,person,destination,amount,end];
    if (directMatch) {
      const result = await env.DB.prepare(`UPDATE direct_contributions SET year=?,payment_date=?,concept=?,
        person_id=?,destination_id=?,amount_cents=?,date_to=?,income_id=NULL WHERE id=?`).bind(...fields,Number(directMatch[1])).run();
      return result.meta.changes ? json({ok:true}) : fail("No se encontró el aporte.",404);
    }
    const result = await env.DB.prepare(`INSERT INTO direct_contributions
      (year,payment_date,concept,person_id,destination_id,amount_cents,date_to) VALUES (?,?,?,?,?,?,?)`).bind(...fields).run();
    return json({id:result.meta.last_row_id},201);
  }

  const grossMatch = path.match(/^\/api\/gross\/(\d+)$/);
  if (grossMatch && request.method === "DELETE") {
    const result = await env.DB.prepare("DELETE FROM gross_contributions WHERE id = ?").bind(Number(grossMatch[1])).run();
    return result.meta.changes ? json({ ok: true }) : fail("El aporte ya no existe.", 404);
  }
  if ((path === "/api/gross" && request.method === "POST") || (grossMatch && request.method === "PUT")) {
    const body = await parseBody(request) as Partial<Gross>;
    const date = String(body.payroll_date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0,10) !== date || Number(date.slice(0,4)) !== body.year)
      return fail("Revisa la fecha de la nómina y el año.");
    const concept = String(body.concept ?? "").trim();
    const {amount_cents: amount, saving_bps: rate, person_id: person, destination_id: destination} = body;
    if (!concept || concept.length > 120 || typeof amount !== "number" || !Number.isSafeInteger(amount) ||
        amount <= 0 || amount > 900000000000 || typeof rate !== "number" || !Number.isInteger(rate) ||
        rate < 0 || rate > 10000 || !Number.isInteger(person) || !Number.isInteger(destination))
      return fail("Revisa los datos del aporte y el porcentaje de ahorro.");
    const valid = await env.DB.prepare("SELECT 1 FROM people, destinations, years WHERE people.id=? AND destinations.id=? AND years.year=?")
      .bind(person, destination, body.year).first();
    if (!valid) return fail("Revisa la persona, el destino y el año.");
    const savingDestination = body.saving_destination_id === undefined ? destination : body.saving_destination_id;
    if (savingDestination !== null && (!Number.isInteger(savingDestination) ||
        !await env.DB.prepare("SELECT 1 FROM destinations WHERE id=?").bind(savingDestination).first()))
      return fail("Elige un destino válido para el ahorro fiscal.");
    const income = body.income_id ?? null;
    const end = body.date_to ?? null;
    if (end !== null && (typeof end !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(end) ||
        !Number.isFinite(Date.parse(end)) || new Date(end).toISOString().slice(0,10) !== end ||
        end < date || end > "2200-12-31" || income !== null))
      return fail("Revisa el periodo. No se puede vincular una sola nómina a un intervalo.");
    if (income !== null && (!Number.isInteger(income) || !await env.DB.prepare(
      "SELECT 1 FROM incomes WHERE id=? AND person_id=? AND substr(income_date,1,7)=?"
    ).bind(income,person,date.slice(0,7)).first()))
      return fail("La nómina debe ser de la misma persona y mes.");
    const fields = [date, concept, person, destination, amount, rate, savingDestination, income, end, body.year];
    if (grossMatch) {
      const id = Number(grossMatch[1]);
      const result = await env.DB.prepare(`UPDATE gross_contributions SET payroll_date=?, concept=?, person_id=?,
        destination_id=?, amount_cents=?, saving_bps=?, saving_destination_id=?, income_id=?, date_to=?, year=? WHERE id=?`).bind(...fields,id).run();
      return result.meta.changes ? json({id}) : fail("No se encontró el aporte en este año.",404);
    }
    const result = await env.DB.prepare(`INSERT INTO gross_contributions
      (payroll_date,concept,person_id,destination_id,amount_cents,saving_bps,saving_destination_id,income_id,date_to,year) VALUES (?,?,?,?,?,?,?,?,?,?)`).bind(...fields).run();
    return json({id: result.meta.last_row_id},201);
  }

  if (path === "/api/incomes" && request.method === "POST") {
    const body = await parseBody(request);
    const date = validDate(body.date, "La fecha");
    const concept = String(body.concept ?? "").trim();
    if (!concept || concept.length > 120) return fail("Escribe un concepto de hasta 120 caracteres.");
    const personId = positiveInt(body.personId, "La persona");
    const amountCents = Math.round(Number(body.amount) * 100);
    if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return fail("El importe debe ser mayor que cero.");
    const year = Number(date.slice(0, 4));
    await env.DB.prepare("INSERT OR IGNORE INTO years (year) VALUES (?)").bind(year).run();
    if (body.applyGross != null && typeof body.applyGross !== "boolean") return fail("Revisa la opción de aportes brutos.");
    const result = await env.DB.prepare("INSERT INTO incomes (year, income_date, concept, person_id, amount_cents, apply_gross) VALUES (?, ?, ?, ?, ?, ?)").bind(year, date, concept, personId, amountCents, body.applyGross == null ? null : Number(body.applyGross)).run();
    return json({ id: result.meta.last_row_id }, 201);
  }

  if (path === "/api/incomes/import" && request.method === "POST") {
    const body = await parseBody(request);
    const year = positiveInt(body.year, "El año");
    const entries = Array.isArray(body.entries) ? body.entries as Record<string, unknown>[] : [];
    if (year < 2000 || year > 2200) return fail("El año no es válido.");
    if (!entries.length || entries.length > 500) return fail("Incluye entre 1 y 500 movimientos.");

    const peopleResult = await env.DB.prepare("SELECT id FROM people").all<{ id: number }>();
    const people = new Set(peopleResult.results.map((person) => person.id));
    const normalized = entries.map((entry, index) => {
      const date = validDate(entry.date, `La fecha de la fila ${index + 2}`);
      const concept = String(entry.concept ?? "").trim();
      const personId = positiveInt(entry.personId, `La persona de la fila ${index + 2}`);
      const amountCents = Math.round(Number(entry.amount) * 100);
      if (Number(date.slice(0, 4)) !== year) throw new Error(`La fecha de la fila ${index + 2} no pertenece a ${year}.`);
      if (!concept || concept.length > 120) throw new Error(`Revisa el concepto de la fila ${index + 2}.`);
      if (!people.has(personId)) throw new Error(`La persona de la fila ${index + 2} no existe.`);
      if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error(`Revisa el importe de la fila ${index + 2}.`);
      if (entry.applyGross != null && typeof entry.applyGross !== "boolean") throw new Error(`Revisa los aportes brutos de la fila ${index+2}.`);
      return { date, concept, personId, amountCents, flag:entry.applyGross == null ? null : Number(entry.applyGross) };
    });

    const existingResult = await env.DB.prepare("SELECT income_date, concept, person_id, amount_cents FROM incomes WHERE year = ?").bind(year).all<{ income_date: string; concept: string; person_id: number; amount_cents: number }>();
    const keys = new Set(existingResult.results.map((entry) => `${entry.income_date}\u0000${entry.concept}\u0000${entry.person_id}\u0000${entry.amount_cents}`));
    const unique = normalized.filter((entry) => {
      const key = `${entry.date}\u0000${entry.concept}\u0000${entry.personId}\u0000${entry.amountCents}`;
      if (keys.has(key)) return false;
      keys.add(key);
      return true;
    });
    if (unique.length) {
      const inserts: D1PreparedStatement[] = [];
      for (let offset = 0; offset < unique.length; offset += 16) {
        const chunk = unique.slice(offset, offset + 16);
        const placeholders = chunk.map(() => "(?, ?, ?, ?, ?, ?)").join(", ");
        const values = chunk.flatMap((entry) => [year, entry.date, entry.concept, entry.personId, entry.amountCents, entry.flag]);
        inserts.push(env.DB.prepare(`INSERT INTO incomes (year, income_date, concept, person_id, amount_cents, apply_gross) VALUES ${placeholders}`).bind(...values));
      }
      await env.DB.batch([env.DB.prepare("INSERT OR IGNORE INTO years (year) VALUES (?)").bind(year), ...inserts]);
    }
    return json({ imported: unique.length, skipped: entries.length - unique.length }, 201);
  }

  const incomeMatch = path.match(/^\/api\/incomes\/(\d+)$/);
  if (incomeMatch && request.method === "PUT") {
    const body = await parseBody(request);
    const id = Number(incomeMatch[1]);
    const date = validDate(body.date, "La fecha");
    const concept = String(body.concept ?? "").trim();
    const personId = positiveInt(body.personId, "La persona");
    const amountCents = Math.round(Number(body.amount) * 100);
    if (!concept || concept.length > 120 || amountCents <= 0) return fail("Revisa el concepto y el importe.");
    if (body.applyGross != null && typeof body.applyGross !== "boolean") return fail("Revisa la opción de aportes brutos.");
    await env.DB.prepare(`UPDATE incomes SET year = ?, income_date = ?, concept = ?, person_id = ?, amount_cents = ?,
      apply_gross = CASE WHEN ? THEN ? ELSE apply_gross END WHERE id = ?`)
      .bind(Number(date.slice(0, 4)), date, concept, personId, amountCents, Number("applyGross" in body),
        body.applyGross == null ? null : Number(body.applyGross), id).run();
    return json({ id });
  }
  if (incomeMatch && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM incomes WHERE id = ?").bind(Number(incomeMatch[1])).run();
    return json({ ok: true });
  }

  if (path === "/api/rules/copy" && request.method === "POST") {
    const body = await parseBody(request);
    const year = positiveInt(body.year,"El año");
    const periods = body.periods;
    if (!Array.isArray(periods) || !periods.length || periods.some(p=>!Number.isInteger(p?.id) ||
        !dateInYear(p.start,year) || !dateInYear(p.end,year) || p.start>p.end) ||
        new Set(periods.map(p=>p.id)).size!==periods.length)
      return fail("Revisa los periodos de las reglas. Las fechas deben pertenecer al año seleccionado.");
    // Validate the entire selection and insert in one statement, including on concurrent retries.
    const result = await env.DB.prepare(`${lastRules}, matched AS (
      SELECT r.*,json_extract(j.value,'$.start') AS start_date,json_extract(j.value,'$.end') AS end_date
      FROM latest r JOIN json_each(?2) j ON r.id=json_extract(j.value,'$.id')
    )
    INSERT INTO rules(year,destination_id,rate_bps,date_from,date_to,person_id)
    SELECT ?1,destination_id,rate_bps,start_date,end_date,person_id FROM matched
    WHERE (SELECT count(*) FROM matched)=?3 AND (SELECT count(*) FROM latest)=?3
      AND EXISTS (SELECT 1 FROM years WHERE year=?1)`).bind(year,JSON.stringify(periods),periods.length).run();
    if (!result.meta.changes) return fail("Las reglas han cambiado o el año ya tiene reglas. Vuelve a cargar los datos.",409);
    return json({count:result.meta.changes},201);
  }

  if (path === "/api/rules" && request.method === "POST") {
    const body = await parseBody(request);
    const year = positiveInt(body.year, "El año");
    const destinationId = positiveInt(body.destinationId, "El destino");
    const rateBps = Math.round(Number(body.percentage) * 100);
    const dateFrom = validDate(body.dateFrom, "La fecha inicial");
    const dateTo = validDate(body.dateTo, "La fecha final");
    const personId = body.personId ? positiveInt(body.personId, "La persona") : null;
    if (rateBps < 0 || rateBps > 10000 || dateFrom > dateTo) return fail("Revisa el porcentaje y las fechas.");
    const result = await env.DB.prepare("INSERT INTO rules (year, destination_id, rate_bps, date_from, date_to, person_id) VALUES (?, ?, ?, ?, ?, ?)").bind(year, destinationId, rateBps, dateFrom, dateTo, personId).run();
    return json({ id: result.meta.last_row_id }, 201);
  }

  const ruleMatch = path.match(/^\/api\/rules\/(\d+)$/);
  if (ruleMatch && request.method === "PUT") {
    const body = await parseBody(request);
    const id = Number(ruleMatch[1]);
    const year = positiveInt(body.year, "El año");
    const destinationId = positiveInt(body.destinationId, "El destino");
    const rateBps = Math.round(Number(body.percentage) * 100);
    const dateFrom = validDate(body.dateFrom, "La fecha inicial");
    const dateTo = validDate(body.dateTo, "La fecha final");
    const personId = body.personId ? positiveInt(body.personId, "La persona") : null;
    if (rateBps < 0 || rateBps > 10000 || dateFrom > dateTo) return fail("Revisa el porcentaje y las fechas.");
    const result = await env.DB.prepare("UPDATE rules SET year = ?, destination_id = ?, rate_bps = ?, date_from = ?, date_to = ?, person_id = ? WHERE id = ?").bind(year, destinationId, rateBps, dateFrom, dateTo, personId, id).run();
    if (!result.meta.changes) return fail("La regla ya no existe.", 404);
    return json({ id });
  }
  if (ruleMatch && request.method === "DELETE") {
    await env.DB.prepare("DELETE FROM rules WHERE id = ?").bind(Number(ruleMatch[1])).run();
    return json({ ok: true });
  }

  return fail("Ruta no encontrada.", 404);
}

export default {
  async scheduled(_event,env) {
    await prune(env.DB);
  },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = apiPath(url.pathname);
    try {
      if (path === "/api/login" && request.method === "POST") {
        const body = await parseBody(request);
        if (String(body.pin ?? "") !== configuredPin(env)) return fail("El PIN no es correcto.", 401);
        return loginResponse(request, env);
      }
      if (path.startsWith("/api/")) {
        if (!isAuthorized(request, env)) return fail("Introduce el PIN para continuar.", 401);
        if (path === "/api/session" && request.method === "GET") return json({ ok: true });
        return await handleApi(request, env, path);
      }
      if (url.pathname === "/aportescomunes") return Response.redirect(`${url.origin}/aportescomunes/`, 308);
      if (url.pathname.startsWith("/aportescomunes/")) {
        const assetUrl = new URL(request.url);
        assetUrl.pathname = url.pathname.slice("/aportescomunes".length) || "/";
        return env.ASSETS.fetch(new Request(assetUrl, request));
      }
      return env.ASSETS.fetch(request);
    } catch (error) {
      console.error(error);
      const message = error instanceof Error ? error.message : "No se pudo completar la operación.";
      if (message.includes("UNIQUE constraint failed: years.year")) return fail("Ese año ya existe.", 409);
      if (message.includes("UNIQUE constraint failed: destinations.name")) return fail("Ya existe un destino con ese nombre.", 409);
      return fail(message, 500);
    }
  },
} satisfies ExportedHandler<Env>;
