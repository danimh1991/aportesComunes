import Papa from "papaparse";
import {parseDate} from "./bank";

export function csvRows(bytes:ArrayBuffer) {
  const view = new Uint8Array(bytes);
  let text = new TextDecoder(view[0]===255 && view[1]===254?"utf-16le":"utf-8").decode(bytes);
  if (text.includes("\uFFFD")) text = new TextDecoder("windows-1252").decode(bytes);
  const sep = text.match(/^sep=(.)\r?\n/i);
  if (sep) text = text.slice(sep[0].length);
  // Score complete records so a bank's introductory lines don't determine the delimiter.
  return (sep?[sep[1]]:[";",",","\t","|"]).map(delimiter=>{
    const result = Papa.parse<string[]>(text,{delimiter,skipEmptyLines:"greedy"});
    const score = result.data.slice(0,100).filter(row=>row.length>=3 && row.some(x=>parseDate(x))).length;
    return {score,rows:result.data,errors:result.errors};
  }).sort((a,b)=>b.score-a.score)[0];
}

export function pdfRow(line:string) {
  const date = String.raw`\d{1,4}[./-]\d{1,2}[./-]\d{1,4}`;
  const start = line.match(new RegExp("^("+date+")\\s+(?:"+date+"\\s+)?(.+)$"));
  if (!start) return;
  const money = String.raw`[+\-−]?\s*\d[\d.,]*[.,]\d{2}-?(?:\s*(?:€|EUR))?`;
  const tail = start[2].match(new RegExp("^(.+?)\\s+("+money+")(?:\\s+("+money+"))?$","i"));
  return [start[1],tail?.[1]||start[2],tail?.[2]||"",tail?.[3]||""];
}

async function pdfRows(data:ArrayBuffer) {
  const pdf = await import("pdfjs-dist");
  pdf.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
  const task = pdf.getDocument({data});
  const rows:string[][] = [];
  try {
    const doc = await task.promise;
    for (let i=1;i<=doc.numPages;i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      const lines:{y:number;parts:{x:number;s:string}[]}[] = [];
      for (const item of content.items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const [, , , , x,y] = item.transform;
        let line = lines.find(l=>Math.abs(l.y-y)<2.5);
        if (!line) {line={y,parts:[]}; lines.push(line)}
        line.parts.push({x,s:item.str.trim()});
      }
      for (const line of lines.sort((a,b)=>b.y-a.y)) {
        const row = pdfRow(line.parts.sort((a,b)=>a.x-b.x).map(p=>p.s).join(" "));
        if (row) rows.push(row);
      }
      page.cleanup();
    }
  } finally {await task.destroy()}
  if (!rows.length) throw Error("No se encontraron líneas con fecha. Para PDF escaneados o con otra estructura, exporta a Excel o CSV.");
  return rows;
}

export async function readBank(file:File):Promise<{name:string;rows:string[][]}[]> {
  if (file.size>15*1024*1024) throw Error("El archivo supera 15 MB. Exporta un periodo más corto.");
  const bytes = await file.arrayBuffer();
  if (/\.pdf$/i.test(file.name)) return [{name:file.name,rows:await pdfRows(bytes)}];
  if (/\.xlsx?$/i.test(file.name)) {
    const xlsx = await import("@e965/xlsx");
    const book = xlsx.read(bytes,{cellDates:true,sheetRows:50001});
    return book.SheetNames.map(name=>{
      const sheet = book.Sheets[name];
      if (sheet["!fullref"]) throw Error("La hoja es demasiado grande. Exporta un periodo más corto.");
      const rows = xlsx.utils.sheet_to_json<unknown[]>(sheet,{header:1,defval:"",blankrows:false})
        .map(row=>row.map(v=>v instanceof Date ? [v.getFullYear(),v.getMonth()+1,v.getDate()].join("-") : typeof v==="number"?String(Math.round(v*100)/100):String(v)));
      return {name,rows};
    }).filter(sheet=>sheet.rows.length);
  }
  const {rows,errors} = csvRows(bytes);
  if (errors.length) throw Error("El CSV contiene comillas sin cerrar o campos mal formados.");
  return [{name:file.name,rows}];
}
