import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { keys, queryClient } from "@/api/queries";
import { runJob } from "@/api/run-job";
import type { Job, NewSourceScan } from "@/api/types";
import { BusyButton } from "@/components/busy-button";
import { FormField, fieldProps } from "@/components/form-field";
import { InlineAlert } from "@/components/inline-alert";
import { LogViewer } from "@/components/log-viewer";
import { Segmented } from "@/components/segmented";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { count } from "@/lib/format";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import {
  normalizeRepo,
  normalizeSite,
  pathError,
  refError,
  repoError,
  shortCommit,
  siteError,
} from "./skills-logic";
import { FORMATS, guessFormat, type Section, SKILLS } from "./section-logic";
import { addedText, newScanOf, sourceIdError, sourceResult } from "./sources-logic";

type Errors = Partial<Record<"repo" | "path" | "ref" | "format" | "id" | "form", string>>;

const FORMAT_ITEMS = FORMATS.map((f) => ({ value: f.id, label: `${f.label} (${f.id})` }));

/** SourceStart prefills the dialog; find scans it as soon as it opens. */
export interface SourceStart {
  repo: string;
  ref: string;
  path: string;
  find?: boolean;
}

const mono = "font-mono text-xs";

/** Kind is what a new source reads: a git repository, or a website's
 * /.well-known/agent-skills index. */
type Kind = "git" | "site";

/** SourceDialog adds a skill source: Find previews the repository folder
 * (or the website's index), then Add source saves that commit (or index
 * digest) with every skill found, optionally attaching them all to every
 * agent. With sec SUBAGENTS it adds a repository folder of definitions in
 * one format, guessed from the path; attaching all holds back the
 * definitions that set risky keys unless the user ticks them in too. */
export function SourceDialog({
  sec = SKILLS,
  start,
  onClose,
  onAdded,
}: {
  sec?: Section;
  start?: SourceStart;
  onClose: () => void;
  onAdded: (id: string) => void;
}) {
  const [kind, setKind] = useState<Kind>("git");
  const [repo, setRepo] = useState(start?.repo ?? "");
  const [ref, setRef] = useState(start?.ref ?? "main");
  const [path, setPath] = useState(start?.path ?? "");
  const subagents = sec.key === "subagents";
  const [picked, setPicked] = useState("");
  const format = picked || guessFormat(path);
  const [acceptRisky, setAcceptRisky] = useState(false);
  const [scan, setScan] = useState<NewSourceScan | null>(null);
  const [id, setId] = useState("");
  const [attachAll, setAttachAll] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = {
    repo: useId(),
    ref: useId(),
    path: useId(),
    format: useId(),
    id: useId(),
    head: useId(),
  };

  // run starts a job and returns it if it succeeded; a failure lands on its
  // field when that field is on screen, else under the form.
  const run = async (verb: string, body: object): Promise<Job | null> => {
    setErrors({});
    const finished = await runJob(verb, body, setJob);
    if (!finished || finished.state === "succeeded") return finished;
    const err = finished.result?.error;
    const shown = scan ? ["id"] : ["repo", "path", "ref", "format"];
    const key = err?.field && shown.includes(err.field) ? (err.field as keyof Errors) : "form";
    setErrors({ [key]: err?.message ?? "The job failed; open Activity for its log." });
    return null;
  };

  // target is what Find and Add send for the source: a website has no
  // ref or path.
  const target = () =>
    kind === "site"
      ? { kind: "well-known", repo: normalizeSite(repo), ref: "", path: "" }
      : {
          repo: normalizeRepo(repo),
          ref: ref.trim(),
          path: path.trim(),
          ...(subagents ? { format } : {}),
        };

  const find = async () => {
    const e: Errors =
      kind === "site"
        ? { repo: siteError(repo) }
        : {
            repo: repoError(repo),
            path: pathError(path.trim()),
            ref: refError(ref.trim()),
            format: subagents && !format ? "Pick the format of the definitions." : "",
          };
    if (e.repo || e.path || e.ref || e.format) {
      setErrors(e);
      return;
    }
    setBusy(true);
    const found = await run(`${sec.key}.sources.preview`, target());
    const result = found ? newScanOf(found) : null;
    if (result) {
      setScan(result);
      setId(result.id);
      setJob(null);
    }
    setBusy(false);
  };

  const add = async () => {
    if (!scan) return;
    const e = sourceIdError(id.trim());
    if (e) {
      setErrors({ id: e });
      return;
    }
    setBusy(true);
    const added = await run(`${sec.key}.sources.add`, {
      ...target(),
      id: id.trim(),
      commit: scan.commit,
      attach_all: attachAll,
      ...(subagents && attachAll && acceptRisky ? { accept_risky: true } : {}),
    });
    setBusy(false);
    void queryClient.invalidateQueries({ queryKey: keys.config });
    if (!added) return;
    const r = sourceResult(added);
    notify(addedText(r, sec));
    onAdded(r.id ?? id.trim());
  };

  // A prefilled source finds once, on open: the ref stops later renders
  // (and StrictMode's second run) from scanning again.
  const found = useRef(false);
  const findOnOpen = useEffectEvent(() => void find());
  useEffect(() => {
    if (!start?.find || found.current) return;
    found.current = true;
    findOnOpen();
  }, [start]);

  const rows = scan ? Object.entries(scan.found).sort(([a], [b]) => a.localeCompare(b)) : [];
  const valid = rows.filter(([, f]) => !f.error).length;
  const risky = rows.filter(([, f]) => !f.error && f.risky?.length).map(([name]) => name);

  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add a {sec.unit} source</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-fg-muted">
          {subagents
            ? "Subagents are prompts with their own tools and permissions that your agents run. Add only sources you trust."
            : "Skills are instructions and scripts your agents run. Add only sources you trust."}
        </p>
        {scan ? (
          <>
            <div role="group" aria-labelledby={ids.head} className="flex flex-col gap-2">
              <p id={ids.head} className="font-medium">
                {count(valid, sec.unit, sec.units)} {kind === "site" ? "in index" : "at"}{" "}
                <code className={mono}>{shortCommit(scan.commit)}</code>
              </p>
              <ul
                aria-label={`${sec.title} found`}
                className="flex max-h-64 flex-col overflow-y-auto"
              >
                {rows.map(([name, f]) => (
                  <li
                    key={name}
                    className="flex flex-col gap-0.5 border-b border-line py-2 last:border-b-0"
                  >
                    {/* A broken row's key is made up from its folder; show the folder. */}
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      <span className={cn(mono, "font-semibold text-fg")}>
                        {f.error ? f.path || "/" : name}
                      </span>
                      {!f.error && f.risky?.length ? <StatusBadge state="risky" small /> : null}
                    </span>
                    <span className={cn("text-xs", f.error ? "text-warn" : "text-fg-muted")}>
                      {f.error ?? f.description}
                    </span>
                    {!f.error && f.risky?.length ? (
                      <span className="text-xs text-warn">
                        Sets <span className="font-mono">{f.risky.join(", ")}</span>
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </div>
            {scan.exists ? (
              <InlineAlert tone="warn">
                Source {scan.exists} already tracks{" "}
                {kind === "site"
                  ? "this website"
                  : `this repository at that ref and path${subagents ? " in that format" : ""}`}
                .
              </InlineAlert>
            ) : null}
            <FormField
              id={ids.id}
              label="Id"
              hint={`Berth's name for this source, and its folder in the ${sec.units} store.`}
              error={errors.id}
            >
              <Input
                {...fieldProps(ids.id, errors.id)}
                value={id}
                className={mono}
                spellCheck={false}
                autoComplete="off"
                onChange={(ev) => setId(ev.target.value)}
              />
            </FormField>
            <Label className="flex items-center gap-2 leading-[inherit] font-normal">
              <Checkbox
                checked={attachAll}
                disabled={busy}
                onCheckedChange={(on) => setAttachAll(on)}
              />
              {subagents ? "Attach all to every agent that reads them" : "Attach all to all agents"}
            </Label>
            {subagents && attachAll && risky.length ? (
              <Label className="flex items-center gap-2 leading-[inherit] font-normal">
                <Checkbox
                  checked={acceptRisky}
                  disabled={busy}
                  onCheckedChange={(on) => setAcceptRisky(on)}
                />
                <span>
                  Also attach {risky.join(", ")}, which {risky.length === 1 ? "sets" : "set"} risky
                  keys
                </span>
              </Label>
            ) : null}
          </>
        ) : (
          <>
            {subagents ? null : (
              <Segmented
                label="Source kind"
                value={kind}
                onChange={(k) => {
                  setKind(k);
                  setErrors({});
                }}
                options={[
                  { value: "git", label: "Repository" },
                  { value: "site", label: "Website" },
                ]}
              />
            )}
            <FormField
              id={ids.repo}
              label={kind === "site" ? "Website" : "Repository"}
              hint={
                kind === "site"
                  ? "A site that publishes its skills at /.well-known/agent-skills/index.json, such as https://example.com."
                  : "owner/repo for GitHub, or an https URL."
              }
              error={errors.repo}
            >
              <Input
                {...fieldProps(ids.repo, errors.repo)}
                value={repo}
                className={mono}
                spellCheck={false}
                autoComplete="off"
                onChange={(ev) => setRepo(ev.target.value)}
              />
            </FormField>
            {kind === "git" ? (
              <>
                <FormField
                  id={ids.ref}
                  label="Ref"
                  hint="A branch, tag or commit. Berth pins it to a commit and moves only when you update."
                  error={errors.ref}
                >
                  <Input
                    {...fieldProps(ids.ref, errors.ref)}
                    value={ref}
                    className={mono}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(ev) => setRef(ev.target.value)}
                  />
                </FormField>
                <FormField
                  id={ids.path}
                  label="Path"
                  hint={`The folder holding the ${sec.units}; empty searches the whole repository.`}
                  error={errors.path}
                >
                  <Input
                    {...fieldProps(ids.path, errors.path)}
                    value={path}
                    placeholder={subagents ? ".claude/agents" : "skills"}
                    className={mono}
                    spellCheck={false}
                    autoComplete="off"
                    onChange={(ev) => setPath(ev.target.value)}
                  />
                </FormField>
                {subagents ? (
                  <FormField
                    id={ids.format}
                    label="Format"
                    hint="Each agent reads its own format; Berth guesses it from the path. Definitions go only to the agents that read it."
                    error={errors.format}
                  >
                    <Select
                      items={FORMAT_ITEMS}
                      value={format || null}
                      onValueChange={(v) => setPicked(typeof v === "string" ? v : "")}
                    >
                      <SelectTrigger {...fieldProps(ids.format, errors.format)} className="w-full">
                        <SelectValue placeholder="Pick a format" />
                      </SelectTrigger>
                      <SelectContent>
                        {FORMAT_ITEMS.map((i) => (
                          <SelectItem key={i.value} value={i.value}>
                            {i.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormField>
                ) : null}
              </>
            ) : null}
          </>
        )}
        {errors.form ? <InlineAlert tone="bad">{errors.form}</InlineAlert> : null}
        {job?.log ? <LogViewer text={job.log} truncated={job.log_truncated} /> : null}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {scan ? (
            <>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setScan(null);
                  setErrors({});
                }}
              >
                Back
              </Button>
              <BusyButton
                busy={busy}
                busyLabel="Adding…"
                disabled={Boolean(scan.exists)}
                onClick={() => void add()}
              >
                Add source
              </BusyButton>
            </>
          ) : (
            <BusyButton busy={busy} busyLabel="Finding…" onClick={() => void find()}>
              Find {sec.units}
            </BusyButton>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
