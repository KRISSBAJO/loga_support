import { ArrowLeft, FileUp, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { PageHeading } from "../../components/Rail.tsx";
import { api, ApiError, type EmployeeImportRow } from "../../lib/api.ts";
import { pillButton, primaryPill, quietButton } from "../../lib/ui.tsx";

// Adding a list of employees at once, from a spreadsheet saved as CSV or
// pasted straight in. The page shows what it understood before anything is
// sent, and the server takes the whole list or none of it.

const CARD = "rounded-3xl border border-line bg-surface shadow-card";
const MAX_ROWS = 500;

/** Splits CSV, or cells pasted from a spreadsheet (tabs), into rows of cells. Quoted cells may hold commas and line breaks. */
function cells(text: string): string[][] {
  const separator = text.includes("\t") ? "\t" : text.split("\n", 1)[0]!.includes(";") && !text.split("\n", 1)[0]!.includes(",") ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    if (quoted) {
      if (char === '"' && text[at + 1] === '"') {
        cell += '"';
        at += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"' && cell === "") quoted = true;
    else if (char === separator) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[at + 1] === "\n") at += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  row.push(cell);
  rows.push(row);
  return rows.map((entry) => entry.map((value) => value.trim())).filter((entry) => entry.some((value) => value !== ""));
}

/** The columns by their headings where there are any, else in the order name, email, department, manager. */
function understand(text: string): EmployeeImportRow[] {
  const rows = cells(text);
  if (rows.length === 0) return [];
  const heading = rows[0]!.map((value) => value.toLowerCase());
  const titled = heading.some((value) => value.includes("email") || value === "name");
  const column = (...names: string[]) => (titled ? heading.findIndex((value) => names.some((name) => value.replace(/[^a-z]/g, "").includes(name))) : -1);
  const manager = column("manager");
  const at = titled
    ? { name: column("name"), email: heading.findIndex((value, index) => value.includes("email") && index !== manager), department: column("department", "team"), manager }
    : { name: 0, email: 1, department: 2, manager: 3 };
  return (titled ? rows.slice(1) : rows).map((row) => ({
    name: row[at.name] ?? "",
    email: row[at.email] ?? "",
    department: row[at.department] || null,
    manager_email: row[at.manager] || null,
  }));
}

export function EmployeeImport(props: { onBack: () => void; onDone: (message: string) => void; onError: (caught: unknown) => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<{ line: number; message: string }[] | null>(null);
  const rows = useMemo(() => understand(text), [text]);
  const titled = rows.length > 0 && cells(text).length > rows.length;

  async function send() {
    setBusy(true);
    setProblems(null);
    try {
      const result = await api.importEmployees(rows);
      const parts = [result.added > 0 ? `${result.added} added` : null, result.updated > 0 ? `${result.updated} brought up to date` : null].filter(Boolean);
      props.onDone(`Imported: ${parts.join(", ") || "nothing changed"}.`);
    } catch (caught) {
      const found = caught instanceof ApiError && caught.code === "import_problems" ? (caught.details as { problems?: { line: number; message: string }[] } | null)?.problems : null;
      if (found) setProblems(found);
      else props.onError(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" onClick={props.onBack} className={`${quietButton} -ml-2 mb-3`}>
        <ArrowLeft size={14} aria-hidden="true" />
        Back to employees
      </button>
      <PageHeading trail="Settings / Employees" title="Import a list">
        Paste rows from a spreadsheet, or choose a CSV file. The columns are name, work email, department and the manager's email. Someone
        already listed is brought up to date, matched by their email.
      </PageHeading>

      <section className={`${CARD} px-6 py-6`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="font-medium" htmlFor="employee-rows">
            The list
          </label>
          <label className={`${pillButton} cursor-pointer`}>
            <FileUp size={14} aria-hidden="true" />
            Choose a CSV file
            <input
              type="file"
              accept=".csv,text/csv,text/plain"
              className="sr-only"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void file.text().then(setText);
                event.target.value = "";
              }}
            />
          </label>
        </div>
        <textarea
          id="employee-rows"
          className="mt-3 min-h-40 w-full rounded-xl border border-line bg-surface px-3 py-2.5 font-mono text-[13px] leading-relaxed placeholder:text-muted"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setProblems(null);
          }}
          placeholder={"name,email,department,manager email\nGrace Adeyemi,grace@yourcompany.com,Operations,\nFemi Okoro,femi@yourcompany.com,Terminals,grace@yourcompany.com"}
          spellCheck={false}
        />

        {rows.length > 0 && (
          <div className="mt-5">
            <p className="font-medium">
              {rows.length} {rows.length === 1 ? "person" : "people"} found
              {rows.length > MAX_ROWS ? <span className="font-normal text-danger"> · at most {MAX_ROWS} at a time</span> : null}
            </p>
            <div className="mt-2 overflow-x-auto rounded-xl border border-line">
              <table className="w-full min-w-[32rem] text-left text-[13px]">
                <thead className="bg-canvas text-xs text-muted">
                  <tr>
                    {["Line", "Name", "Work email", "Department", "Manager"].map((heading) => (
                      <th key={heading} className="px-3 py-2 font-medium">
                        {heading}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {rows.slice(0, 8).map((row, index) => (
                    <tr key={index}>
                      <td className="px-3 py-2 tabular-nums text-muted">{index + 1}</td>
                      <td className="px-3 py-2">{row.name || <span className="text-danger">missing</span>}</td>
                      <td className="px-3 py-2">{row.email || <span className="text-danger">missing</span>}</td>
                      <td className="px-3 py-2 text-muted">{row.department ?? "—"}</td>
                      <td className="px-3 py-2 text-muted">{row.manager_email ?? "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length > 8 && <p className="mt-2 text-xs text-muted">And {rows.length - 8} more.</p>}
            {titled && <p className="mt-2 text-xs text-muted">The first row was read as headings. Lines are counted from the first person.</p>}
          </div>
        )}

        {problems && (
          <div role="alert" className="mt-5 rounded-2xl bg-danger-soft px-4 py-3 text-danger">
            <p className="flex items-center gap-2 font-medium">
              <TriangleAlert size={15} aria-hidden="true" />
              Nothing was imported. Fix {problems.length === 1 ? "this line" : "these lines"} and try again.
            </p>
            <ul className="mt-2 space-y-1">
              {problems.map((problem, index) => (
                <li key={index}>
                  Line {problem.line}: {problem.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="mt-6 flex flex-wrap gap-2">
          <button type="button" disabled={busy || rows.length === 0 || rows.length > MAX_ROWS} onClick={() => void send()} className={primaryPill}>
            {busy ? "Importing…" : rows.length > 0 ? `Import ${rows.length} ${rows.length === 1 ? "person" : "people"}` : "Import"}
          </button>
          <button type="button" onClick={props.onBack} className={pillButton}>
            Cancel
          </button>
        </div>
      </section>

      <p className="mt-6 max-w-2xl text-xs leading-relaxed text-muted">
        Nobody is emailed by an import. Each person signs in to the employee portal with a link sent when they ask for one. A line with no
        manager leaves the manager someone already has.
      </p>
    </>
  );
}
