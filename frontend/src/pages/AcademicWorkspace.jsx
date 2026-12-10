import React, { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import { academicApi as api } from "../academic-api.js";
import StatusBanner from "../components/StatusBanner.jsx";
import { BookOpenCheck } from "lucide-react";
import { Link } from "react-router-dom";
const inputClass = "input-flat min-h-[46px] w-full rounded-lg px-md";
const buttonClass = "btn-secondary min-h-[44px] px-md rounded-md";
const primaryButtonClass = "btn-primary min-h-[44px] px-md rounded-md";
const exampleFor = (label) => ({
  "Policy name": "e.g. Undergraduate Assessment Policy 2026",
  "Approved institutional source / reference": "e.g. Academic Council AC-2026-08",
  "Minimum attendance (%)": "e.g. 75",
  "Editing window (hours)": "e.g. 48",
  "One registration number,name per line (up to 200)": "2026-SE-001, Ayesha Khan\n2026-SE-002, Bilal Ahmed",
}[label]);
function Field({ label, ...props }) {
  return (
    <label className="block text-body-sm space-y-xs">
      <span className="font-semibold text-on-surface">{label}</span>
      <input className={inputClass} placeholder={props.placeholder || exampleFor(label)} {...props} />
    </label>
  );
}
function Area({ label, ...props }) {
  return (
    <label className="block text-body-sm space-y-xs">
      <span className="font-semibold text-on-surface">{label}</span>
      <textarea className={`${inputClass} py-md`} rows={4} placeholder={props.placeholder || exampleFor(label)} {...props} />
    </label>
  );
}
function Assessments({ id, run }) {
  const [data, setData] = useState(null),
    [reason, setReason] = useState(""),
    [drafts, setDrafts] = useState({});
  const load = async () => setData(await api.get(id, "assessments"));
  useEffect(() => {
    run(load);
  }, [id]);
  if (!data) return <p role="status">Loading assessments…</p>;
  return (
    <div className="space-y-md">
      <p>
        {data.policyId
          ? "Approved policy applied."
          : "Legacy grading scheme: maxima preserved; confirm suitability with your institution."}{" "}
        Total maximum: {Object.values(data.maximums).reduce((a, b) => a + b, 0)}
        .
      </p>
      <Field
        label="Reason for an administrative correction after the editing window"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr>
              <th>Student</th>
              {Object.entries(data.maximums).map(([code, max]) => (
                <th key={code}>
                  {code} / {max}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.students.map((s) => (
              <tr key={s.id}>
                <th>
                  {s.registration_number} · {s.name}
                </th>
                {Object.entries(data.maximums).map(([code, max]) => {
                  const key = `${s.id}:${code}`;
                  return (
                    <td key={code}>
                      <input
                        aria-label={`${s.name}: ${code}`}
                        className={inputClass}
                        type="number"
                        min="0"
                        max={max}
                        step="any"
                        value={
                          drafts[key] ??
                          data.scores.find(
                            (x) =>
                              x.student_id === s.id &&
                              x.component_code === code,
                          )?.score ??
                          ""
                        }
                        onChange={(e) =>
                          setDrafts({ ...drafts, [key]: e.target.value })
                        }
                      />
                      <button
                        className={primaryButtonClass}
                        disabled={
                          drafts[key] === undefined || drafts[key] === ""
                        }
                        onClick={() =>
                          run(async () => {
                            await api.save(id, "assessments", {
                              studentId: s.id,
                              componentCode: code,
                              score: Number(drafts[key]),
                              reason,
                            });
                            setDrafts((d) => {
                              const n = { ...d };
                              delete n[key];
                              return n;
                            });
                            await load();
                          })
                        }
                      >
                        Save {code}
                      </button>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-sm">
        {!data.submission && <button
          className={primaryButtonClass}
          onClick={() => run(async () => { await api.submit(id); await load(); })}
        >Submit results</button>}
        <button
          className={buttonClass}
          onClick={() => run(() => api.download(id, "assessments", "csv"))}
        >
          Export CSV
        </button>
      </div>
      {data.submission && (
        <StatusBanner type="success" message={`Results submitted. Saved mark changes apply immediately; no second submission is required. Edit window ends ${new Date(data.submission.editable_until).toLocaleString()}.`} />
      )}
    </div>
  );
}
function Attendance({ id, run }) {
  const [data, setData] = useState(null);
  useEffect(() => {
    run(async () => setData(await api.get(id, "attendance")));
  }, [id]);
  if (!data)
    return (
      <p>
        Attendance summary requires an approved policy assigned before sessions
        begin.
      </p>
    );
  return (
    <div className="space-y-md">
      <p>
        Minimum attendance: {data.rules.minimumAttendance}%. Basis:{" "}
        {data.rules.basis}. Only finalized records count; pending records
        prevent a final eligibility decision.
      </p>
      <p>
        Policy source:{" "}
        <strong>
          {data.policySource === "system_default"
            ? "System default (no approved policy assigned)"
            : "Approved institution policy"}
        </strong>
      </p>
      {data.policySource === "system_default" && <StatusBanner type="warning" message={`This offering uses the system default of ${data.rules.minimumAttendance}% minimum attendance, not an approved institution policy. An organization or department administrator can publish and assign an approved policy version.`} />}
      {data.evidence && (
        <p>
          Attendance evidence: {data.evidence.presentByCamera} attended record(s) backed by a camera match, {data.evidence.presentByManual} entered manually
          {data.evidence.manualSharePercentage === null
            ? "."
            : ` (manual entry share ${data.evidence.manualSharePercentage.toFixed(1)}%).`}
        </p>
      )}
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr>
              <th>Student</th>
              <th>Classes</th>
              <th>Present</th>
              <th>Absent</th>
              <th>Attended · camera match</th>
              <th>Attended · manual entry</th>
              <th>Attendance</th>
              <th>Pending</th>
              <th>Eligibility</th>
            </tr>
          </thead>
          <tbody>
            {data.students.map((s) => (
              <tr key={s.id}>
                <td className={s.eligible === false ? "font-semibold text-status-error" : s.eligible === true ? "font-semibold text-status-success" : ""}>
                  {s.registration_number} · {s.name}
                </td>
                <td>{s.totalClasses}</td>
                <td className="text-status-success">{s.totalPresent}</td>
                <td className="text-status-error">{s.totalAbsent}</td>
                <td>{s.presentByCamera}</td>
                <td>{s.presentByManual}</td>
                <td>
                  {s.percentage === null
                    ? "No finalized sessions"
                    : `${s.percentage.toFixed(2)}%`}
                </td>
                <td>{s.pending}</td>
                <td>
                  {s.eligible === null
                    ? "Pending review"
                    : s.eligible
                      ? "Meets threshold"
                      : "Below threshold"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button
        className={buttonClass}
        onClick={() => run(() => api.download(id, "attendance", "csv"))}
      >
        Export attendance CSV
      </button>
    </div>
  );
}
function Policy({ id, run, refresh }) {
  const [policies, setPolicies] = useState([]),
    [selected, setSelected] = useState(""),
    [name, setName] = useState(""),
    [source, setSource] = useState("");
  const [rules, setRules] = useState({
    minimumAttendance: 75,
    basis: "session",
    lateCredit: 1,
    excused: "exclude",
    editHours: 48,
    lecture: {},
    lab: {},
  });
  const [components, setComponents] = useState({ lecture: "", lab: "" });
  const load = async () => setPolicies((await api.policies()).policies);
  useEffect(() => {
    run(load);
  }, []);
  return (
    <section className="space-y-md">
      <h3 className="text-headline-sm">Academic policy versions</h3>
      <p>
        Assign a policy before the first session or score. Existing
        records lock the offering’s policy.
      </p>
      <label>
        Available policies
        <select
          className={inputClass}
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value="">Select approved policy</option>
          {policies.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} · v{p.version}
            </option>
          ))}
        </select>
      </label>
      <button
        disabled={!selected}
        className={buttonClass}
        onClick={() =>
          run(async () => {
            await api.assignPolicy(id, selected);
            await refresh();
          })
        }
      >
        Assign policy
      </button>
      <details>
        <summary className="cursor-pointer min-h-[44px]">
          Publish a new policy version (institution administrators)
        </summary>
        <div className="space-y-md mt-md">
          <Field
            label="Policy name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <Field
            label="Approved institutional source / reference"
            value={source}
            onChange={(e) => setSource(e.target.value)}
          />
          <Field
            label="Minimum attendance (%)"
            type="number"
            value={rules.minimumAttendance}
            onChange={(e) =>
              setRules({
                ...rules,
                minimumAttendance:
                  e.target.value === "" ? "" : Number(e.target.value),
              })
            }
          />
          <label>
            Attendance basis
            <select
              className={inputClass}
              value={rules.basis}
              onChange={(e) => setRules({ ...rules, basis: e.target.value })}
            >
              <option value="session">Sessions</option>
              <option value="hours">Hours</option>
            </select>
          </label>
          <Field
            label="Late attendance credit (0–1)"
            type="number"
            min="0"
            max="1"
            step="0.1"
            value={rules.lateCredit}
            onChange={(e) =>
              setRules({ ...rules, lateCredit: Number(e.target.value) })
            }
          />
          <label>
            Excused absence treatment
            <select
              className={inputClass}
              value={rules.excused}
              onChange={(e) => setRules({ ...rules, excused: e.target.value })}
            >
              {["exclude", "present", "absent"].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <Field
            label="Editing window (hours)"
            type="number"
            value={rules.editHours}
            onChange={(e) =>
              setRules({ ...rules, editHours: Number(e.target.value) })
            }
          />
          {["lecture", "lab"].map((type) => (
            <Area
              key={type}
              label={`${type} components: one code,maximum per line`}
              placeholder="mid,25"
              value={components[type]}
              onChange={(e) =>
                setComponents({ ...components, [type]: e.target.value })
              }
            />
          ))}
          <button
            className={buttonClass}
            onClick={() =>
              run(async () => {
                const parsed = { ...rules };
                for (const type of ["lecture", "lab"]) {
                  const rows = components[type]
                    .trim()
                    .split("\n")
                    .map((line) => line.split(",").map((s) => s.trim()));
                  if (
                    rows.some((r) => r.length !== 2) ||
                    new Set(rows.map((r) => r[0])).size !== rows.length
                  )
                    throw new Error(
                      "Each component needs a unique code and maximum.",
                    );
                  parsed[type] = Object.fromEntries(
                    rows.map(([c, m]) => [c, Number(m)]),
                  );
                }
                await api.createPolicy({ name, source, rules: parsed });
                await load();
              })
            }
          >
            Publish immutable version
          </button>
        </div>
      </details>
    </section>
  );
}
export default function AcademicWorkspace({ module = "assessments" }) {
  const { role } = useAuth(),
    administrative = ["org_admin", "department_admin"].includes(role);
  const [courses, setCourses] = useState([]),
    [id, setId] = useState(() => new URLSearchParams(window.location.search).get("offering") || ""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(""),
    [students, setStudents] = useState(""),
    [reload, setReload] = useState(0);
  const run = async (fn, successMessage = "") => {
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await fn();
      if (successMessage) setMessage(successMessage);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const refresh = async () => setCourses((await api.offerings()).offerings);
  useEffect(() => {
    run(refresh);
  }, []);
  useEffect(() => {
    if (courses.length && id && !courses.some((course) => course.id === id)) setId("");
  }, [courses, id]);
  const selected = courses.find((c) => c.id === id);
  return (
    <div className="mx-auto max-w-6xl space-y-lg">
      <header className="overflow-hidden rounded-xl border border-border-subtle bg-surface-elevated">
        <div className="flex flex-col gap-lg p-lg lg:flex-row lg:items-end lg:justify-between"><div className="space-y-xs"><p className="text-label-sm font-semibold uppercase tracking-[0.14em] text-primary">Academic workspace</p><h1 className="text-display-lg">
          {module === "assessments" ? "Assessments" : "Attendance reports"}
        </h1>
        <p className="text-body-sm text-on-surface-muted">
          Manage records in your authorized institution and course scope.
        </p></div></div>
      </header>
      {error && <StatusBanner type="error" message={error} />}{" "}
      {message && <p role="status">{message}</p>}{" "}
      {busy && <p role="status">Working…</p>}
      <label className="block rounded-xl border border-border-subtle bg-surface-elevated p-md shadow-level-1">
        <span className="mb-sm flex items-center gap-sm font-semibold"><BookOpenCheck className="h-5 w-5 text-primary" aria-hidden="true" />Course offering</span>
        <select
          className={inputClass}
          value={id}
          onChange={(e) => {
            if (
              id &&
              !window.confirm("Switch course? Unsaved edits will be lost.")
            )
              return;
            setId(e.target.value);
            setError("");
          }}
        >
          <option value="">Select a course offering to continue…</option>
          {courses.map((c) => (
            <option key={c.id} value={c.id}>
              {c.code} · {c.title} · {c.teacher_name} · {c.semester}
            </option>
          ))}
        </select>
      </label>
      {/* A22/A24: say why the list is empty and give each role its next step. */}
      {!courses.length && !busy && (
        <div className="rounded-xl border border-border-subtle border-l-4 border-l-primary bg-surface-elevated p-md text-body-sm">
          <p className="font-semibold">No course offerings in your scope yet.</p>
          <p className="mt-xs text-on-surface-muted">
            {role === "teacher"
              ? "Your department administrator assigns course offerings to your teacher profile. They appear here once assigned."
              : "Create the course offering and assign a teacher in Administration. It then appears here for marks and attendance."}
          </p>
          <Link to={role === "teacher" ? "/teaching" : "/administration"} className="btn-secondary mt-sm inline-flex min-h-[44px] items-center rounded-md px-md">
            {role === "teacher" ? "Open my classes" : "Open Administration"}
          </Link>
        </div>
      )}
      {courses.length > 0 && !id && !busy && (
        <p className="text-body-sm text-on-surface-muted">Choose a course offering above to see its {module === "attendance" ? "attendance against the policy target" : "marks and their maximums"}.</p>
      )}
      {id && (
        <fieldset disabled={busy} className="space-y-lg min-w-0">
          <p>
            Teacher: {selected?.teacher_name} ·{" "}
            {selected?.policy_name
              ? `${selected.policy_name} · version ${selected.policy_version}`
              : "No policy assigned"}
          </p>
          <section className="flat-card p-lg">
            {module === "assessments" ? (
              <Assessments key={`${id}:${reload}`} id={id} run={run} />
            ) : (
              <Attendance key={`${id}:${reload}`} id={id} run={run} />
            )}
          </section>
          {administrative && (
            <section className="flat-card p-lg space-y-lg">
              <Policy key={id} id={id} run={run} refresh={refresh} />
              <details>
                <summary className="cursor-pointer min-h-[44px]">
                  Enroll students without biometrics
                </summary>
                <Area
                  label="One registration number,name per line (up to 200)"
                  value={students}
                  onChange={(e) => setStudents(e.target.value)}
                />
                <button
                  className={buttonClass}
                  onClick={() =>
                    run(async () => {
                      const rows = students
                        .trim()
                        .split("\n")
                        .map((line) => {
                          const n = line.indexOf(",");
                          if (n < 1)
                            throw new Error(
                              "Use registration number,name per line.",
                            );
                          return {
                            registrationNumber: line.slice(0, n).trim(),
                            name: line.slice(n + 1).trim(),
                          };
                        });
                      const result = await api.enroll(id, rows);
                      setStudents("");
                      setMessage(`${result.enrolled} students enrolled.`);
                      setReload((x) => x + 1);
                    })
                  }
                >
                  Enroll students
                </button>
              </details>
            </section>
          )}
        </fieldset>
      )}
    </div>
  );
}
