// Reports (Phase 6): only numbers the app really records —
// Document rows, PrintJobItems, EmailMessages, AutomationRuns.
export interface ReportInput {
  documents: Array<{ type: string; status: string; templateName: string | null; createdAt: string }>;
  printItems: Array<{ documentType: string; templateName: string | null; createdAt: string }>;
  emails: Array<{ status: string; createdAt: string }>;
  automationRuns: Array<{ status: string; createdAt: string }>;
}
export interface Report {
  days: number;
  documentsByType: Array<{ type: string; count: number }>;
  documentsByDate: Array<{ date: string; count: number }>;
  failures: number;
  emailsByStatus: Array<{ status: string; count: number }>;
  topTemplates: Array<{ template: string; count: number }>;
  automation: { total: number; success: number; failed: number; successRate: number | null };
  printedDocuments: number;
}
function countBy<T>(rows: T[], key: (r: T) => string) {
  const m = new Map<string, number>();
  for (const r of rows) m.set(key(r), (m.get(key(r)) ?? 0) + 1);
  return [...m.entries()].map(([k, count]) => ({ k, count })).sort((a,b)=>b.count-a.count || a.k.localeCompare(b.k));
}
export function buildReport(input: ReportInput, days = 30): Report {
  const success = input.automationRuns.filter(r=>r.status==="success").length;
  const failed = input.automationRuns.filter(r=>r.status==="failed").length;
  const finished = success + failed;
  return {
    days,
    documentsByType: countBy(input.documents, d=>d.type).map(x=>({type:x.k,count:x.count})),
    documentsByDate: countBy(input.documents, d=>d.createdAt.slice(0,10)).map(x=>({date:x.k,count:x.count})).sort((a,b)=>a.date.localeCompare(b.date)),
    failures: input.documents.filter(d=>d.status==="failed").length + failed + input.emails.filter(e=>e.status==="failed"||e.status==="bounced").length,
    emailsByStatus: countBy(input.emails, e=>e.status).map(x=>({status:x.k,count:x.count})),
    topTemplates: countBy([...input.documents, ...input.printItems].filter(x=>x.templateName), x=>x.templateName as string).slice(0,10).map(x=>({template:x.k,count:x.count})),
    automation: { total: input.automationRuns.length, success, failed, successRate: finished ? Math.round((success/finished)*100) : null },
    printedDocuments: input.printItems.length,
  };
}
function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replaceAll('"','""')}"` : s;
}
export function reportToCsv(report: Report): string {
  const lines = ["section,key,count"];
  const add = (section:string,key:string,count:number)=>lines.push([section,key,count].map(csvCell).join(","));
  report.documentsByType.forEach(x=>add("documents_by_type",x.type,x.count));
  report.documentsByDate.forEach(x=>add("documents_by_date",x.date,x.count));
  report.emailsByStatus.forEach(x=>add("emails_by_status",x.status,x.count));
  report.topTemplates.forEach(x=>add("top_templates",x.template,x.count));
  add("failures","total",report.failures);
  add("printed_documents","total",report.printedDocuments);
  add("automation_runs","total",report.automation.total);
  add("automation_runs","success",report.automation.success);
  add("automation_runs","failed",report.automation.failed);
  if (report.automation.successRate !== null) add("automation_success_rate_percent","rate",report.automation.successRate);
  return lines.join("\n") + "\n";
}
