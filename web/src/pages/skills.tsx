import { Link, useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useState } from "react";
import { keys, queryClient, useConfig, useJobs, useSourcesCheck, useStatus } from "@/api/queries";
import { runJob } from "@/api/run-job";
import type { AgentPackage, Source, SourceCheck } from "@/api/types";
import { BusyButton } from "@/components/busy-button";
import { useConfirm } from "@/components/confirm";
import { EmptyState } from "@/components/empty-state";
import { InlineAlert } from "@/components/inline-alert";
import { LoadingRows } from "@/components/loading";
import { Page, PageHeader } from "@/components/page";
import { PanelCard } from "@/components/panel-card";
import { Segmented } from "@/components/segmented";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { count } from "@/lib/format";
import { notify, type Tone } from "@/lib/notify";
import { rowClick } from "@/lib/row-click";
import { useTitle } from "@/lib/use-title";
import { cn } from "@/lib/utils";
import { applyAndNotify, BG } from "./apply-notify";
import { AttachedSwitch } from "./attached-switch";
import { targetsText } from "./attachments-logic";
import { reachFor, type Section, SKILLS, SUBAGENTS, sourcePath, sourcesOf } from "./section-logic";
import { UpdateDialog } from "./source";
import { SourceDialog, type SourceStart } from "./source-dialog";
import { isWellKnown, shortCommit, sourceTitle, type SkillView } from "./skills-logic";
import {
  type AttachedRow,
  attachedRows,
  behindSources,
  bulkResult,
  changeCounts,
  checkState,
  checkSummary,
  checksOf,
  dropsAttached,
  hasSuggested,
  missingNames,
  SUGGESTED,
  type SourceEntry,
  sourceList,
  sourceSummary,
  updatedAllText,
} from "./sources-logic";

const views = (sec: Section) =>
  [
    { value: "source", label: "By source" },
    { value: "flat", label: `All ${sec.units}` },
  ] as const;
const mono = "font-mono text-xs";

/** INTRO is each section's page description. */
const INTRO: Record<Section["key"], string> = {
  skills:
    "Folders with a SKILL.md that agents load when a task calls for them. Add a repository as a source, then attach its skills to agents. Berth pins each source to a commit and updates it only when you ask.",
  subagents:
    "Named agents, each a prompt with its own tools and model, that an agent can hand a task to. Every agent reads its own format: add a repository folder of one format as a source, then attach its subagents to the agents that read it. Berth pins each source to a commit and updates it only when you ask.",
};

type PageProps = { view: SkillView; onView: (v: SkillView) => void };

/** SubagentsPage is SkillsPage for subagent definitions. */
export const SubagentsPage = (props: PageProps) => <SkillsPage {...props} sec={SUBAGENTS} />;

// Skills: repositories of skills, pinned to a commit, attached skill by
// skill. With sec, the same for that section's sources.
export function SkillsPage({ view, onView, sec = SKILLS }: PageProps & { sec?: Section }) {
  useTitle(sec.title);
  const status = useStatus();
  const config = useConfig();
  const jobs = useJobs();
  const [adding, setAdding] = useState<SourceStart | true | null>(null);
  const navigate = useNavigate();
  const packages = status.data?.packages ?? [];
  const sources = sourcesOf(config.data?.config, sec);
  const list = config.data ? sourceList(sources) : undefined;
  const attached = config.data ? attachedRows(sources) : undefined;
  const suggest = config.data && sec.key === "skills" ? !hasSuggested(sources) : false;
  const lastSync = (jobs.data?.jobs ?? []).find((j) => j.verb === `${sec.key}.sync`);
  const checks = useSourcesCheck(sec.key).data;
  const behind = behindSources(sources, checks);
  const [checking, setChecking] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [result, setResult] = useState<{ tone: Tone; text: string } | null>(null);
  const [confirmDialog, confirm] = useConfirm();

  const check = async () => {
    setChecking(true);
    setResult(null);
    const job = await runJob(`${sec.key}.sources.check`, {});
    setChecking(false);
    if (!job) return;
    const found = checksOf(job);
    if (job.state !== "succeeded" || !found) {
      setResult({
        tone: "bad",
        text: job.result?.error?.message ?? "The check failed; open Activity for its log.",
      });
      return;
    }
    queryClient.setQueryData(keys.sourcesCheck(sec.key), found);
    setResult(checkSummary(found));
  };

  const updateAll = (list: SourceCheck[]) =>
    confirm({
      title: `Update ${count(list.length, "source", "sources")}?`,
      body: <UpdateAllList list={list} sec={sec} />,
      confirm: "Update all",
      action: async () => {
        setUpdating(true);
        setResult(null);
        notify("Updating; follow it in Activity.", "info");
        // The commits the dialog listed, not whatever is newest by then.
        const updates = list.map((c) => ({ id: c.id, ref: c.ref, commit: c.commit }));
        void runJob(`${sec.key}.sources.update_all`, { updates }).then((job) => {
          setUpdating(false);
          void queryClient.invalidateQueries({ queryKey: keys.config });
          if (!job) return;
          const r = bulkResult(job);
          if (job.state === "succeeded") notify(updatedAllText(r) + (r.changed ? BG : ""));
          else if (r.updated || r.failed) notify(updatedAllText(r), "bad");
          else notify(r.error?.message ?? "The update failed; open Activity for its log.", "bad");
        });
      },
    });

  let body;
  if (!list || !attached) body = <LoadingRows n={2} />;
  else if (view === "flat")
    body = attached.length ? (
      <AttachedTable rows={attached} packages={packages} sec={sec} />
    ) : (
      <EmptyState
        text={`No ${sec.units} attached yet. Open a source to attach its ${sec.units}.`}
      />
    );
  else
    body = (
      <>
        {list.length ? null : (
          <EmptyState
            text={
              sec.key === "skills"
                ? "No skill sources yet. Add a repository of skills, or start with the suggested one."
                : "No subagent sources yet. Add a repository folder of agent definitions, such as a .claude/agents folder."
            }
          />
        )}
        <SourceTable
          sec={sec}
          list={list}
          checks={checks}
          suggest={suggest}
          onSuggested={() =>
            setAdding({
              repo: SUGGESTED.repo,
              ref: SUGGESTED.ref,
              path: SUGGESTED.path,
              find: true,
            })
          }
        />
      </>
    );

  return (
    <Page>
      <PageHeader title={sec.title} description={INTRO[sec.key]} />
      {lastSync?.state === "failed" ? (
        <InlineAlert
          tone="bad"
          action={
            <Link
              to="/activity/$id"
              params={{ id: String(lastSync.id) }}
              className="font-medium text-accent-text"
            >
              Open its log
            </Link>
          }
        >
          The last {sec.unit} update failed; some agents may have an older copy.
        </InlineAlert>
      ) : null}
      <div aria-live="polite">
        {result ? <InlineAlert tone={result.tone}>{result.text}</InlineAlert> : null}
      </div>
      <PanelCard
        title={view === "flat" ? `All ${sec.units}` : "Sources"}
        badge={
          list && attached ? (
            <span className="text-xs text-fg-muted">
              {count(list.length, "source", "sources")} · {attached.length} attached
            </span>
          ) : null
        }
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            <Segmented label="View" value={view} options={views(sec)} onChange={onView} size="sm" />
            {list?.length ? (
              <BusyButton
                variant="outline"
                size="sm"
                busy={checking}
                busyLabel="Checking…"
                disabled={updating}
                onClick={() => void check()}
              >
                Check for updates
              </BusyButton>
            ) : null}
            {behind.length ? (
              <BusyButton
                variant="outline"
                size="sm"
                busy={updating}
                busyLabel="Updating…"
                disabled={checking}
                onClick={() => updateAll(behind)}
              >
                Update all ({behind.length})
              </BusyButton>
            ) : null}
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus aria-hidden /> Add source
            </Button>
          </div>
        }
      >
        {body}
      </PanelCard>
      {adding ? (
        <SourceDialog
          sec={sec}
          start={adding === true ? undefined : adding}
          onClose={() => setAdding(null)}
          onAdded={(id) => {
            setAdding(null);
            void navigate({ to: sourcePath(sec), params: { id } });
          }}
        />
      ) : null}
      {confirmDialog}
    </Page>
  );
}

/** UpdateAllList is what Update all moves: each source's commits and
 * changes, and the attached skills it leaves missing. */
function UpdateAllList({ list, sec }: { list: SourceCheck[]; sec: Section }) {
  const lost = list.flatMap((c) => dropsAttached(c).map((name) => `${name} (${c.id})`));
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col" aria-label="Sources to update">
        {list.map((c) => (
          <li
            key={c.id}
            className="flex flex-wrap items-baseline gap-x-2 border-b border-line py-1.5 last:border-b-0"
          >
            <span className={cn(mono, "font-semibold text-fg")}>{c.id}</span>
            <span className={cn(mono, "text-fg-muted")}>
              {c.ref || "index"}: {shortCommit(c.from)} → {shortCommit(c.commit)}
            </span>
            <span className="text-xs text-fg-secondary">
              {changeCounts(c) || `No ${sec.unit} changed`}
            </span>
          </li>
        ))}
      </ul>
      {lost.length ? (
        <InlineAlert tone="warn">
          {lost.join(", ")} {lost.length === 1 ? "is" : "are"} attached and will be missing: agents
          keep their copy until you detach {lost.length === 1 ? "it" : "them"}.
        </InlineAlert>
      ) : null}
      <p className="text-xs text-fg-muted">
        Open a source and use Update to see each {sec.unit} that changes.
      </p>
    </div>
  );
}

/** CheckNote is what the last check found for a source, under its ref. */
function CheckNote({ source, check }: { source: Source; check: SourceCheck | undefined }) {
  const st = checkState(source, check);
  if (!st) return null;
  if (st.kind === "current") return <span className="text-xs text-fg-muted">Up to date</span>;
  if (st.kind === "failed")
    return (
      <span className="text-xs text-warn" title={st.message}>
        Could not check
      </span>
    );
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      <StatusBadge state="update" small />
      <span className={cn(mono, "text-fg-muted")}>{shortCommit(st.check.commit)}</span>
    </span>
  );
}

/** SourceTable lists the sources, then the Suggested row. */
function SourceTable({
  sec,
  list,
  checks,
  suggest,
  onSuggested,
}: {
  sec: Section;
  list: SourceEntry[];
  checks: SourceCheck[] | undefined;
  suggest: boolean;
  onSuggested: () => void;
}) {
  return (
    <Table aria-label={`${sec.unit[0]!.toUpperCase()}${sec.unit.slice(1)} sources`}>
      <TableHeader>
        <TableRow>
          <TableHead>Source</TableHead>
          <TableHead>Ref</TableHead>
          <TableHead>{sec.title}</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {list.map(({ id, source }) => (
          <SourceRow
            key={id}
            sec={sec}
            id={id}
            source={source}
            check={checks?.find((c) => c.id === id)}
          />
        ))}
        {suggest ? (
          <TableRow className="bg-surface-sunken hover:bg-surface-sunken">
            <TableCell data-label="">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className={cn(mono, "font-semibold text-fg")}>{SUGGESTED.label}</span>
                <span className="text-xs text-fg-muted">{SUGGESTED.description}</span>
              </div>
            </TableCell>
            <TableCell data-label="Ref">
              <span className={cn(mono, "text-fg-secondary")}>{SUGGESTED.ref}</span>
            </TableCell>
            <TableCell data-label="Skills" className="text-xs text-fg-muted">
              Suggested
            </TableCell>
            <TableCell className="text-right">
              <Button
                variant="outline"
                size="sm"
                aria-label={`Add ${SUGGESTED.label}`}
                onClick={onSuggested}
              >
                Add
              </Button>
            </TableCell>
          </TableRow>
        ) : null}
      </TableBody>
    </Table>
  );
}

/** SourceRow is one source: repository and folder, ref and commit, counts.
 * The repository links to the source's page, and so does a click anywhere
 * else on the row. */
function SourceRow({
  sec,
  id,
  source,
  check,
}: {
  sec: Section;
  id: string;
  source: Source;
  check: SourceCheck | undefined;
}) {
  const missing = missingNames(source).length;
  const [updating, setUpdating] = useState(false);
  const navigate = useNavigate();
  return (
    <TableRow
      className="cursor-pointer"
      onClick={rowClick(() => void navigate({ to: sourcePath(sec), params: { id } }))}
    >
      <TableCell data-label="">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Link
            to={sourcePath(sec)}
            params={{ id }}
            className={cn(
              mono,
              "w-fit font-semibold break-all text-accent-text hover:text-accent-hover",
            )}
          >
            {sourceTitle(source)}
          </Link>
          <span className={cn(mono, "text-fg-muted")}>
            {id} · {isWellKnown(source) ? "website" : source.path || "/"}
            {source.format ? ` · ${source.format}` : ""}
          </span>
        </div>
      </TableCell>
      <TableCell data-label="Ref">
        <div className="flex flex-col gap-1">
          <span className="flex flex-wrap gap-x-1.5 font-mono text-xs" title={source.commit}>
            <span className="break-all text-fg-secondary">
              {isWellKnown(source) ? "index" : source.ref}
            </span>
            <span className="text-fg-muted">{shortCommit(source.commit)}</span>
          </span>
          <CheckNote source={source} check={check} />
        </div>
      </TableCell>
      <TableCell data-label={sec.title} className="text-xs text-fg-secondary">
        {sourceSummary(source, sec)}
        {missing ? <span className="text-warn"> · {missing} missing</span> : null}
      </TableCell>
      <TableCell className="text-right">
        <Button
          variant="outline"
          size="sm"
          aria-label={`Update ${id}`}
          onClick={() => setUpdating(true)}
        >
          Update
        </Button>
        {updating ? (
          <UpdateDialog
            sec={sec}
            id={id}
            source={source}
            changeRef={false}
            onClose={() => setUpdating(false)}
          />
        ) : null}
      </TableCell>
    </TableRow>
  );
}

/** AttachedTable is every attached skill, by name, with its source. */
function AttachedTable({
  rows,
  packages,
  sec,
}: {
  rows: AttachedRow[];
  packages: AgentPackage[];
  sec: Section;
}) {
  return (
    <Table aria-label={`Attached ${sec.units}`}>
      <TableHeader>
        <TableRow>
          <TableHead>{sec.unit[0]!.toUpperCase() + sec.unit.slice(1)}</TableHead>
          <TableHead>Source</TableHead>
          <TableHead>Attached to</TableHead>
          <TableHead>Enabled</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={`${r.id}/${r.name}`}>
            <TableCell data-label="">
              <div
                className={cn(
                  "flex min-w-0 flex-col gap-0.5",
                  !r.attachment.enabled && "opacity-70",
                )}
              >
                <Link
                  to={sourcePath(sec)}
                  params={{ id: r.id }}
                  search={{ q: r.name }}
                  className={cn(
                    mono,
                    "w-fit font-semibold text-accent-text hover:text-accent-hover",
                  )}
                >
                  {r.name}
                </Link>
                <span className={cn("text-xs", r.missing ? "text-warn" : "text-fg-muted")}>
                  {r.missing ? "No longer in its source" : r.found?.description}
                </span>
              </div>
            </TableCell>
            <TableCell data-label="Source">
              <Link
                to={sourcePath(sec)}
                params={{ id: r.id }}
                className={cn(mono, "font-medium text-fg-secondary hover:text-accent-text")}
              >
                {r.id}
              </Link>
            </TableCell>
            <TableCell data-label="Attached to" className="text-xs text-fg-secondary">
              {targetsText(r.attachment, reachFor(sec, packages, r.source).agents)}
            </TableCell>
            <TableCell data-label="Enabled">
              <AttachedSwitch
                sec={sec}
                id={r.id}
                name={r.name}
                attachment={r.attachment}
                onApply={applyAndNotify}
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
