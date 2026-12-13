import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import {
  keys,
  queryClient,
  refreshWorkspaceReport,
  useConfig,
  useWorkspaceReport,
  useWorkspaceStatus,
} from "@/api/queries";
import { runJob } from "@/api/run-job";
import type { SkillMode } from "@/api/types";
import { useConfirm } from "@/components/confirm";
import { StatusBadge } from "@/components/status-badge";
import { EmptyState } from "@/components/empty-state";
import { InlineAlert } from "@/components/inline-alert";
import { LoadingRows } from "@/components/loading";
import { PanelCard } from "@/components/panel-card";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { count } from "@/lib/format";
import { notify } from "@/lib/notify";
import { cn } from "@/lib/utils";
import { applyAndNotify } from "./apply-notify";
import { modeNote } from "./attach-picker";
import {
  type FindRow,
  findable,
  MODE_LABELS,
  reportSection,
  resolvedText,
  type SkillState,
  skillState,
  strandedSkills,
  workspaceSkills,
  wsPatch,
} from "./attachments-logic";
import {
  formatLabel,
  listPath,
  riskyText,
  type Section,
  SKILLS,
  SUBAGENTS,
  sourcePath,
  sourcesOf,
} from "./section-logic";
import { SkillsLockCard } from "./skills-lock";
import { inSection, type Sources } from "./sources-logic";

const mono = "font-mono text-xs";
const TONE: Record<SkillState["tone"], string> = {
  ok: "text-ok",
  warn: "text-warn",
  info: "text-info",
  idle: "text-fg-muted",
};
const MODES = (["link", "vendor"] as const).map((m) => ({ value: m, label: MODE_LABELS[m] }));
const placed = (mode: SkillMode, name: string, id: string) =>
  `${name} is ${mode === "vendor" ? "vendored into" : "linked into"} ${id}.`;

/** WorkspaceSubagents is a workspace's Subagents tab: WorkspaceSkills for
 * subagent definitions. */
export const WorkspaceSubagents = ({ id }: { id: string }) => (
  <WorkspaceSkills id={id} sec={SUBAGENTS} />
);

/** WorkspaceSkills is a workspace's Skills tab (DESIGN.md §4): every skill
 * attached to it from any source, how it gets each one and what Berth
 * did, with Overwrite and Stop managing for a vendored copy with local
 * edits, and Attach skill. With sec, it is the same for that section. */
export function WorkspaceSkills({ id, sec = SKILLS }: { id: string; sec?: Section }) {
  const config = useConfig();
  const report = useWorkspaceReport(id);
  const states = useWorkspaceStatus();
  const [attaching, setAttaching] = useState(false);
  const [confirmDialog, confirm] = useConfirm();
  if (!config.data) return <LoadingRows n={2} />;
  const sources = sourcesOf(config.data.config, sec);
  const rows = workspaceSkills(sources, id);
  const stranded = strandedSkills(report.data, rows, sec);
  const section = reportSection(report.data, sec);
  const Unit = sec.unit[0]!.toUpperCase() + sec.unit.slice(1);
  const st = states.data?.workspaces[id];
  const readOnly = Boolean(st?.exists && !st.writable);
  const apply = async (patch: { skills: object }, done: string) => {
    await applyAndNotify(inSection(sec, patch), done);
    void refreshWorkspaceReport(id);
  };
  const resolve = (sourceId: string, name: string, action: "overwrite" | "release") =>
    confirm({
      title: action === "overwrite" ? `Overwrite ${name}?` : `Stop managing ${name}?`,
      body:
        action === "overwrite"
          ? `Berth replaces ${sec.key === "skills" ? `.agents/skills/${name}` : `the copies of ${name}`} in ${id} with the source's copy, or removes ${sec.key === "skills" ? "it" : "them"} if it is detached. Your local edits are lost.`
          : `Berth forgets ${name} in ${id}: its files and links stay in the repository as yours, and the ${sec.unit} is detached from this workspace.`,
      confirm: action === "overwrite" ? "Overwrite" : "Stop managing",
      danger: action === "overwrite",
      action: async () => {
        const done = await runJob(`${sec.key}.vendor.resolve`, {
          source: sourceId,
          name,
          workspace: id,
          action,
        });
        if (done?.state !== "succeeded") {
          if (done)
            notify(
              done.result?.error?.message ?? "The job failed; open Activity for its log.",
              "bad",
            );
          return false;
        }
        notify(resolvedText(action, name, id));
        void refreshWorkspaceReport(id);
        void queryClient.invalidateQueries({ queryKey: keys.config });
      },
    });
  const editedActions = (sourceId: string, name: string) => (
    <>
      <Button
        variant="outline"
        size="sm"
        aria-label={`Overwrite ${name}`}
        onClick={() => resolve(sourceId, name, "overwrite")}
      >
        Overwrite
      </Button>
      <Button
        variant="outline"
        size="sm"
        aria-label={`Stop managing ${name}`}
        onClick={() => resolve(sourceId, name, "release")}
      >
        Stop managing
      </Button>
    </>
  );

  return (
    <>
      {readOnly ? (
        <InlineAlert tone="warn">
          Berth can't write here: skills, subagents, MCP and instructions can't be attached until
          agent can write this folder.
        </InlineAlert>
      ) : null}
      {section.error ? <InlineAlert tone="bad">{section.error}</InlineAlert> : null}
      <PanelCard
        title={sec.title}
        badge={
          <span className="text-xs text-fg-muted">{count(rows.length, sec.unit, sec.units)}</span>
        }
        actions={
          <Button size="sm" disabled={readOnly} onClick={() => setAttaching(true)}>
            <Plus aria-hidden /> Attach {sec.unit}…
          </Button>
        }
      >
        {rows.length || stranded.length ? (
          <Table aria-label={`${sec.title} in this workspace`}>
            <TableHeader>
              <TableRow>
                <TableHead>{Unit}</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>State</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => {
                const s = skillState(r, report.data, sec);
                return (
                  <TableRow key={r.key}>
                    <TableCell data-label="">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className={cn(mono, "font-semibold text-fg")}>{r.name}</span>
                        <Link
                          to={sourcePath(sec)}
                          params={{ id: r.sourceId }}
                          className="text-xs text-accent-text"
                        >
                          {r.sourceId}
                        </Link>
                        {sec.key === "subagents" ? (
                          <span className="text-xs text-fg-muted">
                            {formatLabel(r.source.format)}
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell data-label="Mode">
                      <Segmented
                        size="sm"
                        label={`How ${id} gets ${r.name}`}
                        value={r.mode}
                        options={MODES}
                        className="w-36"
                        onChange={(m) =>
                          void apply(
                            wsPatch(r.sourceId, r.name, id, m, r.attachment),
                            placed(m, r.name, id),
                          )
                        }
                      />
                    </TableCell>
                    <TableCell data-label="State">
                      <div className="flex flex-col gap-0.5 text-xs">
                        <span className={cn("font-medium", TONE[s.tone])}>{s.label}</span>
                        {s.detail ? (
                          <span className={cn(mono, "break-all text-fg-muted")}>{s.detail}</span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="inline-flex flex-wrap justify-end gap-2">
                        {s.edited ? editedActions(r.sourceId, r.name) : null}
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`Detach ${r.name}`}
                          onClick={() =>
                            confirm({
                              title: `Detach ${r.name} from ${id}?`,
                              body:
                                r.mode === "vendor"
                                  ? `Berth removes ${sec.key === "skills" ? "the copy and its links" : "its copies"} from the repository, unless you edited ${sec.key === "skills" ? "it" : "them"}.`
                                  : "Berth removes its links from the repository.",
                              confirm: "Detach",
                              danger: true,
                              action: () =>
                                apply(
                                  wsPatch(r.sourceId, r.name, id, null, r.attachment),
                                  `${r.name} detached from ${id}.`,
                                ),
                            })
                          }
                        >
                          Detach
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
              {stranded.map((r) => (
                <TableRow key={r.key}>
                  <TableCell data-label="">
                    <span className={cn(mono, "font-semibold text-fg")}>{r.entry.name}</span>
                  </TableCell>
                  <TableCell data-label="Mode" className="text-xs">
                    {MODE_LABELS[r.entry.mode]}
                  </TableCell>
                  <TableCell data-label="State">
                    <div className="flex flex-col gap-0.5 text-xs">
                      <span className="font-medium text-warn">Detached, local edits</span>
                      <span className={cn(mono, "break-all text-fg-muted")}>
                        {r.entry.where.join(", ")}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex flex-wrap justify-end gap-2">
                      {editedActions(r.sourceId, r.entry.name)}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <EmptyState text={`No ${sec.units} in this workspace yet. Attach one from any source.`} />
        )}
      </PanelCard>
      {sec.key === "skills" ? <SkillsLockCard id={id} readOnly={readOnly} /> : null}
      {attaching ? (
        <AttachSkillDialog
          id={id}
          sec={sec}
          sources={sources}
          onClose={() => setAttaching(false)}
        />
      ) : null}
      {confirmDialog}
    </>
  );
}

/** AttachSkillDialog searches every source's skills and attaches one to
 * workspace id, linked or vendored. A skill another source already gives
 * the workspace is shown with that source and cannot be picked. With sec
 * it lists that section's items; a definition that sets risky keys asks
 * first. */
export function AttachSkillDialog({
  id,
  sec = SKILLS,
  sources,
  onClose,
}: {
  id: string;
  sec?: Section;
  sources: Sources;
  onClose: () => void;
}) {
  const [confirmDialog, confirm] = useConfirm();
  const [query, setQuery] = useState("");
  const [mode, setMode] = useState<SkillMode>("link");
  const [busy, setBusy] = useState("");
  const none = !Object.keys(sources ?? {}).length;
  const rows = findable(sources, id, query);
  const place = async (r: FindRow) => {
    setBusy(`${r.sourceId}/${r.name}`);
    const ok = await applyAndNotify(
      inSection(sec, wsPatch(r.sourceId, r.name, id, mode, r.source.attached?.[r.name] ?? null)),
      placed(mode, r.name, id),
    );
    setBusy("");
    if (ok) {
      void refreshWorkspaceReport(id);
      onClose();
    }
  };
  const attach = (r: FindRow) => {
    const risky = riskyText(r.found);
    if (!risky || r.source.attached?.[r.name]) return void place(r);
    confirm({
      title: `Attach ${r.name}?`,
      body: `${r.name} sets ${risky}, which can run code or let the agent do more without asking. Attach it only if you trust ${r.sourceId}.`,
      confirm: "Attach",
      action: () => place(r),
    });
  };
  return (
    <>
      <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{`Attach a ${sec.unit} to ${id}`}</DialogTitle>
          </DialogHeader>
          {none ? (
            <EmptyState
              text={`No ${sec.unit} sources yet. Add one on the ${sec.title} page, then attach its ${sec.units} here.`}
              action={
                <Link to={listPath(sec)} className="font-medium text-accent-text">
                  Open {sec.title}
                </Link>
              }
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  aria-label={`Search ${sec.units}`}
                  placeholder={`Search ${sec.units}`}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  className="min-w-0 flex-1"
                />
                <Segmented
                  label="Mode"
                  value={mode}
                  options={MODES}
                  onChange={setMode}
                  className="w-40"
                />
              </div>
              <p className="text-xs text-fg-muted">{modeNote(sec)}</p>
              <ul
                aria-label={sec.title}
                className="flex max-h-80 flex-col divide-y divide-line overflow-y-auto"
              >
                {rows.map((r) => (
                  <li
                    key={`${r.sourceId}/${r.name}`}
                    className="flex items-start justify-between gap-3 py-2"
                  >
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <span className={cn(mono, "font-semibold text-fg")}>{r.name}</span>
                        {r.found.risky?.length ? <StatusBadge state="risky" small /> : null}
                      </span>
                      <span className="text-xs text-fg-muted">
                        {r.sourceId}
                        {r.source.format ? ` · ${r.source.format}` : ""} · {r.found.description}
                      </span>
                    </div>
                    {r.attached ? (
                      <span className="shrink-0 text-xs text-fg-muted">Attached</span>
                    ) : r.taken ? (
                      <span className="shrink-0 text-xs text-fg-muted">From {r.taken}</span>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="shrink-0"
                        aria-label={`Attach ${r.name} from ${r.sourceId}`}
                        disabled={busy !== ""}
                        onClick={() => attach(r)}
                      >
                        {busy === `${r.sourceId}/${r.name}` ? "Attaching…" : "Attach"}
                      </Button>
                    )}
                  </li>
                ))}
                {rows.length ? null : (
                  <li className="py-2 text-xs text-fg-muted">No {sec.unit} matches.</li>
                )}
              </ul>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy !== ""} onClick={onClose}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </>
  );
}
