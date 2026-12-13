import { Link, useNavigate } from "@tanstack/react-router";
import { ChevronLeft, ExternalLink, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useId, useRef, useState } from "react";
import { keys, queryClient, useConfig, useStatus } from "@/api/queries";
import { verb } from "@/api/request";
import { runJob } from "@/api/run-job";
import type { AgentPackage, DiffRow, Job, SkillMode, Source, SourceDiff } from "@/api/types";
import { BusyButton } from "@/components/busy-button";
import { useConfirm } from "@/components/confirm";
import { EmptyState } from "@/components/empty-state";
import { Facts, Mono } from "@/components/facts";
import { FormField, fieldProps } from "@/components/form-field";
import { InlineAlert } from "@/components/inline-alert";
import { LoadingRows } from "@/components/loading";
import { LogViewer } from "@/components/log-viewer";
import { Page, PageHeader } from "@/components/page";
import { PanelCard } from "@/components/panel-card";
import { Segmented } from "@/components/segmented";
import { StatusBadge } from "@/components/status-badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
import { errorText } from "@/lib/errors";
import { count } from "@/lib/format";
import { notify } from "@/lib/notify";
import { useTitle } from "@/lib/use-title";
import { cn } from "@/lib/utils";
import { applyAndNotify, BG } from "./apply-notify";
import { AttachPicker } from "./attach-picker";
import { AttachedSwitch } from "./attached-switch";
import { targetsText, wsConflicts } from "./attachments-logic";
import {
  exportPath,
  formatLabel,
  listPath,
  reachFor,
  type Section,
  SKILLS,
  sourcesOf,
} from "./section-logic";
import {
  commitUrl,
  isWellKnown,
  refError,
  repoHome,
  shortCommit,
  sourceTitle,
  treeUrl,
} from "./skills-logic";
import {
  attachPatch,
  conflicts,
  detachPatch,
  diffOf,
  dropsAttached,
  filterRows,
  inSection,
  foundRows,
  missingNames,
  type SkillFilter,
  sourceResult,
  sourceSummary,
  updatedText,
  whoText,
} from "./sources-logic";

const mono = "font-mono text-xs";

/** attachedText is the toast after the Attach picker saved. */
function attachedText(
  name: string,
  next: string[] | null,
  ws: Record<string, SkillMode>,
  agents: AgentPackage[],
): string {
  const ids = Object.keys(ws).sort();
  if (next !== null && !next.length && !ids.length) return `${name} detached.`;
  const where = ids.length ? ids.join(", ") : "";
  if (next === null) return `${name} is attached to all agents${where ? ` and ${where}` : ""}.`;
  if (!next.length) return `${name} is attached to ${where}.`;
  return `${name} is attached to ${whoText({ enabled: true, agents: next }, agents)}${where ? ` and ${where}` : ""}.`;
}

/** ExternalAnchor opens href in a new tab, marked with an icon. */
function ExternalAnchor({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 font-medium break-all text-accent-text hover:text-accent-hover"
    >
      {children}
      <ExternalLink aria-hidden className="size-3 shrink-0" strokeWidth={1.8} />
    </a>
  );
}

const BackTo = ({ sec }: { sec: Section }) => (
  <Link
    to={listPath(sec)}
    className={buttonVariants({ variant: "ghost", size: "sm", className: "-ml-2" })}
  >
    <ChevronLeft aria-hidden className="size-3.25" strokeWidth={1.6} />
    {sec.title}
  </Link>
);

/** SourcePage is one skill source: its facts, its last scan with who gets
 * each skill, searchable and narrowed to the attached ones, the
 * attachments an update left missing, and Update, Change ref and Remove
 * (DESIGN.md §4). query prefills the search. With sec, it is a source of
 * that section: a subagents source also shows its format and marks the
 * definitions that set risky keys. */
export function SourcePage({
  sec = SKILLS,
  id,
  query: initialQuery = "",
}: {
  sec?: Section;
  id: string;
  query?: string;
}) {
  const config = useConfig();
  const status = useStatus();
  const navigate = useNavigate();
  const [picking, setPicking] = useState<string | null>(null);
  const [updating, setUpdating] = useState<"update" | "ref" | null>(null);
  const [removing, setRemoving] = useState(false);
  const [confirmDialog, confirm] = useConfirm();
  const [query, setQuery] = useState(initialQuery);
  const [filter, setFilter] = useState<SkillFilter>("all");
  const sources = sourcesOf(config.data?.config, sec);
  const source = sources?.[id];
  const unitTitle = sec.unit[0]!.toUpperCase() + sec.unit.slice(1);
  useTitle(source ? sourceTitle(source) : `${unitTitle} source`);
  const packages = status.data?.packages ?? [];
  const { agents, unsupported } = reachFor(sec, packages, source);
  const apply = (patch: { skills: object }, done: string) =>
    applyAndNotify(inSection(sec, patch), done);

  if (!config.data)
    return (
      <Page>
        <LoadingRows n={3} />
      </Page>
    );
  if (!source)
    return (
      <Page>
        <PageHeader title={`${unitTitle} source`} back={<BackTo sec={sec} />} />
        <EmptyState
          text={`There is no source named ${id}.`}
          action={
            <Link to={listPath(sec)} className="font-medium text-accent-text">
              Back to {sec.title}
            </Link>
          }
        />
      </Page>
    );

  const missing = missingNames(source);
  const all = foundRows(source).filter((r) => !missing.includes(r.name));
  const rows = filterRows(all, query, filter);
  const q = query.trim().toLowerCase();
  const missingShown = missing.filter((n) => !q || n.includes(q));
  const attachedCount = all.filter((r) => r.attachment).length;
  const site = isWellKnown(source);
  const folderUrl = site ? null : treeUrl(source.repo, source.commit, source.path);
  const commitLink = site ? null : commitUrl(source.repo, source.commit);
  const detach = (name: string) =>
    confirm({
      title: `Detach ${name}?`,
      body: `Berth removes it from every agent and workspace and deletes its copy. A vendored copy with local edits stays until you resolve it on the workspace's ${sec.title} tab.`,
      confirm: "Detach",
      danger: true,
      action: () => apply(detachPatch(id, name), `${name} detached.`),
    });

  return (
    <Page>
      <PageHeader
        title={sourceTitle(source)}
        description={
          site
            ? `${id} · the skills this website publishes`
            : `${id} · ${source.path || "the whole repository"} at ${source.ref}`
        }
        back={<BackTo sec={sec} />}
        actions={
          <>
            <Button onClick={() => setUpdating("update")}>Update</Button>
            {site ? null : (
              <Button variant="outline" onClick={() => setUpdating("ref")}>
                Change ref
              </Button>
            )}
            <Button variant="outline" onClick={() => setRemoving(true)}>
              Remove
            </Button>
          </>
        }
      />
      <PanelCard title="Source">
        <Facts
          rows={
            site
              ? [
                  [
                    "Index",
                    <ExternalAnchor key="index" href={source.repo}>
                      <Mono>{source.repo}</Mono>
                    </ExternalAnchor>,
                  ],
                  ["Digest", <Mono key="digest">{source.commit}</Mono>],
                  ["Store", <Mono key="store">{exportPath(sec, id, "<skill>")}</Mono>],
                ]
              : [
                  [
                    "Repository",
                    <ExternalAnchor key="repo" href={repoHome(source.repo)}>
                      <Mono>{source.repo}</Mono>
                    </ExternalAnchor>,
                  ],
                  ["Ref", <Mono key="ref">{source.ref}</Mono>],
                  [
                    "Commit",
                    commitLink ? (
                      <ExternalAnchor key="commit" href={commitLink}>
                        <Mono>{source.commit}</Mono>
                      </ExternalAnchor>
                    ) : (
                      <Mono key="commit">{source.commit}</Mono>
                    ),
                  ],
                  [
                    "Folder",
                    folderUrl ? (
                      <ExternalAnchor key="folder" href={folderUrl}>
                        <Mono>{source.path || "/"}</Mono>
                      </ExternalAnchor>
                    ) : (
                      <Mono key="folder">{source.path || "/"}</Mono>
                    ),
                  ],
                  ...(source.format
                    ? ([["Format", <Mono key="format">{formatLabel(source.format)}</Mono>]] as [
                        string,
                        ReactNode,
                      ][])
                    : []),
                  [
                    "Store",
                    <Mono key="store">{exportPath(sec, id, `<${sec.unit}>`, source.format)}</Mono>,
                  ],
                ]
          }
        />
      </PanelCard>
      {missing.length ? (
        <InlineAlert tone="warn">
          {missing.join(", ")} {missing.length === 1 ? "is" : "are"} attached but no longer in this
          source at {shortCommit(source.commit)}. Agents keep the copy they have until you detach{" "}
          {missing.length === 1 ? "it" : "them"}.
        </InlineAlert>
      ) : null}
      {sec.key === "subagents" && agents.length === 0 ? (
        <InlineAlert tone="info">
          No installed agent reads {source.format} definitions, so they can go only to workspaces
          for now.
        </InlineAlert>
      ) : null}
      <PanelCard
        title={sec.title}
        badge={<span className="text-xs text-fg-muted">{sourceSummary(source, sec)}</span>}
        actions={
          <div className="flex flex-wrap items-center gap-2.5">
            <Input
              type="search"
              aria-label={`Search ${sec.units}`}
              placeholder={`Search ${sec.units}`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="h-7 w-48 max-sm:w-full"
            />
            <Segmented
              size="sm"
              label="Show"
              value={filter}
              onChange={setFilter}
              options={[
                { value: "all", label: `All ${all.length}` },
                { value: "attached", label: `Attached ${attachedCount}` },
              ]}
              className="w-44"
            />
          </div>
        }
      >
        {missingShown.length === 0 && rows.length === 0 ? (
          <EmptyState
            text={
              query.trim()
                ? `No ${sec.unit} matches "${query.trim()}".`
                : filter === "attached"
                  ? `No ${sec.unit} from this source is attached yet.`
                  : `This source holds no ${sec.units} at its commit.`
            }
            action={
              query.trim() || filter === "attached" ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setQuery("");
                    setFilter("all");
                  }}
                >
                  Show all {sec.units}
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table aria-label={`${sec.title} in this source`}>
            <TableHeader>
              <TableRow>
                <TableHead>{unitTitle}</TableHead>
                <TableHead>Attached to</TableHead>
                <TableHead>Enabled</TableHead>
                <TableHead>
                  <span className="sr-only">Actions</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {missingShown.map((name) => {
                const attachment = source.attached?.[name] ?? { enabled: false };
                return (
                  <TableRow key={`missing-${name}`}>
                    <TableCell data-label="">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className={cn(mono, "font-semibold text-fg")}>{name}</span>
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-warn">
                          <TriangleAlert aria-hidden className="size-3" strokeWidth={2} />
                          Missing from {shortCommit(source.commit)}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell data-label="Attached to" className="text-xs text-fg-secondary">
                      {targetsText(attachment, agents)}
                    </TableCell>
                    <TableCell data-label="Enabled">
                      <AttachedSwitch
                        sec={sec}
                        id={id}
                        name={name}
                        attachment={attachment}
                        onApply={applyAndNotify}
                      />
                    </TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Detach ${name}`}
                        onClick={() => detach(name)}
                      >
                        Detach
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
              {rows.map(({ name, found, attachment }) => {
                const filesUrl = site
                  ? (found.url ?? null)
                  : treeUrl(source.repo, source.commit, found.path);
                return (
                  <TableRow key={name}>
                    <TableCell data-label="">
                      <div
                        className={cn(
                          "flex min-w-0 flex-col gap-0.5",
                          attachment && !attachment.enabled && "opacity-70",
                        )}
                      >
                        <span className="inline-flex items-center gap-1.5">
                          {/* A broken row's key is made up from its folder (with -2
                              when a skill already has that name); show the folder. */}
                          <span className={cn(mono, "font-semibold text-fg")}>
                            {found.error ? found.path || "/" : name}
                          </span>
                          {filesUrl ? (
                            <a
                              href={filesUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`View ${name}'s files`}
                              title="View its files"
                              className="text-fg-muted hover:text-accent-text"
                            >
                              <ExternalLink aria-hidden className="size-3" strokeWidth={1.8} />
                            </a>
                          ) : null}
                          {found.risky?.length ? <StatusBadge state="risky" small /> : null}
                        </span>
                        <span
                          className={cn("text-xs", found.error ? "text-warn" : "text-fg-muted")}
                        >
                          {found.error ?? found.description}
                        </span>
                        {found.risky?.length && !found.error ? (
                          <span className="text-xs text-warn">
                            Sets <span className="font-mono">{found.risky.join(", ")}</span>
                          </span>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell
                      data-label="Attached to"
                      className={cn("text-xs", attachment ? "text-fg-secondary" : "text-fg-muted")}
                    >
                      {found.error
                        ? "Can't be attached"
                        : attachment
                          ? targetsText(attachment, agents)
                          : "Not attached"}
                    </TableCell>
                    <TableCell data-label="Enabled">
                      {attachment ? (
                        <AttachedSwitch
                          sec={sec}
                          id={id}
                          name={name}
                          attachment={attachment}
                          onApply={applyAndNotify}
                        />
                      ) : null}
                    </TableCell>
                    <TableCell className="text-right">
                      {found.error ? null : (
                        <Button
                          variant="outline"
                          size="sm"
                          aria-label={`${attachment ? "Change who gets" : "Attach"} ${name}`}
                          onClick={() => setPicking(name)}
                        >
                          {attachment ? "Edit…" : "Attach…"}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </PanelCard>
      {picking ? (
        <AttachPicker
          sec={sec}
          name={picking}
          source={id}
          attachment={source.attached?.[picking] ?? null}
          agents={agents}
          unsupported={unsupported}
          risky={source.found?.[picking]?.risky ?? []}
          taken={conflicts(sources, id, picking, agents)}
          workspaces={Object.keys(config.data.config.workspaces ?? {}).sort()}
          wsTaken={wsConflicts(sources, id, picking)}
          onSave={(next, ws) =>
            apply(
              attachPatch(id, picking, next, source.attached?.[picking] ?? null, ws),
              attachedText(picking, next, ws, agents),
            )
          }
          onClose={() => setPicking(null)}
        />
      ) : null}
      {updating ? (
        <UpdateDialog
          sec={sec}
          id={id}
          source={source}
          changeRef={updating === "ref"}
          onClose={() => setUpdating(null)}
        />
      ) : null}
      {removing ? (
        <RemoveSourceDialog
          sec={sec}
          id={id}
          source={source}
          onClose={() => setRemoving(false)}
          onRemoved={() => void navigate({ to: listPath(sec) })}
        />
      ) : null}
      {confirmDialog}
    </Page>
  );
}

/** UpdateDialog previews a source at its ref, or at a new one (changeRef),
 * shows what changes and applies exactly the previewed commit. */
export function UpdateDialog({
  sec = SKILLS,
  id,
  source,
  changeRef,
  onClose,
}: {
  sec?: Section;
  id: string;
  source: Source;
  changeRef: boolean;
  onClose: () => void;
}) {
  const [ref, setRef] = useState(source.ref);
  const [diff, setDiff] = useState<SourceDiff | null>(null);
  const [error, setError] = useState("");
  const [failed, setFailed] = useState("");
  const [job, setJob] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const refId = useId();

  const site = isWellKnown(source);
  const preview = async () => {
    const r = ref.trim();
    const e = site ? "" : refError(r);
    setError(e);
    setFailed("");
    if (e) return;
    setBusy(true);
    const finished = await runJob(
      `${sec.key}.sources.preview`,
      site ? { id } : { id, ref: r },
      setJob,
    );
    setBusy(false);
    if (!finished) return;
    const d = diffOf(finished);
    if (finished.state !== "succeeded" || !d) {
      setFailed(
        finished.result?.error?.message ?? "The preview failed; open Activity for its log.",
      );
      return;
    }
    setDiff(d);
    setJob(null);
  };

  const update = async () => {
    if (!diff) return;
    setBusy(true);
    const finished = await runJob(
      `${sec.key}.sources.update`,
      site ? { id, commit: diff.commit } : { id, ref: diff.ref, commit: diff.commit },
      setJob,
    );
    setBusy(false);
    void queryClient.invalidateQueries({ queryKey: keys.config });
    if (!finished) return;
    if (finished.state !== "succeeded") {
      setFailed(finished.result?.error?.message ?? "The update failed; open Activity for its log.");
      return;
    }
    notify(updatedText(sourceResult(finished)) + BG);
    onClose();
  };

  // An Update previews once, on open; Change ref waits for the new ref.
  const previewed = useRef(false);
  const previewOnOpen = useEffectEvent(() => void preview());
  useEffect(() => {
    if (changeRef || previewed.current) return;
    previewed.current = true;
    previewOnOpen();
  }, [changeRef]);

  const lost = diff ? dropsAttached(diff) : [];
  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{changeRef ? `Change ref for ${id}` : `Update ${id}`}</DialogTitle>
        </DialogHeader>
        {changeRef && !diff ? (
          <FormField
            id={refId}
            label="Ref"
            hint="A branch, tag or commit. Berth shows what changes before it moves."
            error={error}
          >
            <Input
              {...fieldProps(refId, error)}
              value={ref}
              className={mono}
              spellCheck={false}
              autoComplete="off"
              onChange={(ev) => setRef(ev.target.value)}
            />
          </FormField>
        ) : null}
        {!changeRef && !diff && busy ? (
          <p className="text-fg-muted">
            {site ? "Reading the site's skills index…" : `Checking ${source.ref} for new commits…`}
          </p>
        ) : null}
        {diff && !diff.changed ? (
          <p>
            Already up to date: {site ? "the site's index" : diff.ref} is still{" "}
            <code className={mono}>{shortCommit(diff.commit)}</code>.
          </p>
        ) : null}
        {diff?.changed ? <DiffView diff={diff} sec={sec} /> : null}
        {lost.length ? (
          <InlineAlert tone="warn">
            {lost.join(", ")} {lost.length === 1 ? "is" : "are"} attached and will be missing:
            agents keep their copy until you detach {lost.length === 1 ? "it" : "them"}.
          </InlineAlert>
        ) : null}
        {failed ? <InlineAlert tone="bad">{failed}</InlineAlert> : null}
        {job?.log ? <LogViewer text={job.log} truncated={job.log_truncated} /> : null}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {diff && !diff.changed ? "Close" : "Cancel"}
          </Button>
          {changeRef && !diff ? (
            <BusyButton busy={busy} busyLabel="Checking…" onClick={() => void preview()}>
              Preview
            </BusyButton>
          ) : null}
          {diff?.changed ? (
            <BusyButton busy={busy} busyLabel="Updating…" onClick={() => void update()}>
              Update to {shortCommit(diff.commit)}
            </BusyButton>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** DiffView is a preview's commit range and each kind of change. */
function DiffView({ diff, sec }: { diff: SourceDiff; sec: Section }) {
  const kinds: [string, DiffRow[]][] = [
    ["Added", diff.added],
    ["Removed", diff.removed],
    ["Moved", diff.moved],
    [
      sec.key === "skills" ? "Description changed" : "Description or risky keys changed",
      diff.described,
    ],
  ];
  const changes = kinds.filter(([, rows]) => rows.length);
  return (
    <div className="flex flex-col gap-3">
      {diff.from === diff.commit ? (
        <p>
          {diff.ref} is the commit Berth already has,{" "}
          <code className={mono}>{shortCommit(diff.commit)}</code>; Berth follows {diff.ref} from
          now on.
        </p>
      ) : (
        <p>
          {diff.ref}: <code className={mono}>{shortCommit(diff.from)}</code> →{" "}
          <code className={mono}>{shortCommit(diff.commit)}</code>
        </p>
      )}
      {changes.length ? (
        changes.map(([title, rows]) => (
          <section key={title} aria-label={title} className="flex flex-col gap-1">
            <h3 className="text-xs font-medium text-fg-muted">
              {title} ({rows.length})
            </h3>
            <ul className="flex flex-col">
              {rows.map((r) => (
                <li
                  key={r.name}
                  className="flex flex-wrap items-baseline gap-x-2 border-b border-line py-1.5 last:border-b-0"
                >
                  <span className={cn(mono, "font-semibold text-fg")}>{r.name}</span>
                  {r.attached ? (
                    <span className="text-xs font-medium text-accent-text">attached</span>
                  ) : null}
                  {r.risky?.length ? <StatusBadge state="risky" small /> : null}
                  <span className={cn("text-xs", r.error ? "text-warn" : "text-fg-muted")}>
                    {r.from ? `${r.from} → ${r.path}` : (r.error ?? r.description ?? r.path)}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))
      ) : (
        <p className="text-fg-muted">No {sec.unit} changed between these commits.</p>
      )}
    </div>
  );
}

/** RemoveSourceDialog removes a source; with skills attached, the user
 * types its id first. */
export function RemoveSourceDialog({
  sec = SKILLS,
  id,
  source,
  onClose,
  onRemoved,
}: {
  sec?: Section;
  id: string;
  source: Source;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const attached = Object.keys(source.attached ?? {}).length;
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const inputId = useId();

  const remove = async () => {
    setBusy(true);
    try {
      await verb(`${sec.key}.sources.remove`, { id });
      notify(`${id} removed.${BG}`);
      await queryClient.invalidateQueries({ queryKey: keys.config });
      onRemoved();
    } catch (err) {
      setFailed(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Remove {id}?</DialogTitle>
        </DialogHeader>
        <p>
          {attached
            ? `Berth detaches its ${count(attached, sec.unit, sec.units)} from every agent and deletes their copies.`
            : "Nothing from it is attached; Berth forgets the source."}
        </p>
        {attached ? (
          <FormField id={inputId} label={`Type ${id} to confirm`}>
            <Input
              {...fieldProps(inputId, undefined)}
              value={typed}
              className={mono}
              spellCheck={false}
              autoComplete="off"
              onChange={(ev) => setTyped(ev.target.value)}
            />
          </FormField>
        ) : null}
        {failed ? <InlineAlert tone="bad">{failed}</InlineAlert> : null}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <BusyButton
            variant="destructive"
            busy={busy}
            busyLabel="Removing…"
            disabled={attached > 0 && typed.trim() !== id}
            onClick={() => void remove()}
          >
            Remove source
          </BusyButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
