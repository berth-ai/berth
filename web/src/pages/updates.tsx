import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Ellipsis } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { bareName, runningIn, updateTargets } from "@/api/jobs";
import { refreshStatus, useJobs, useStatus } from "@/api/queries";
import { verb } from "@/api/request";
import { runJob } from "@/api/run-job";
import type { AgentVersion, Job, Pin, Status, Track, UpdateCheck } from "@/api/types";
import { BusyButton } from "@/components/busy-button";
import { useConfirm } from "@/components/confirm";
import { EmptyState } from "@/components/empty-state";
import { Facts, Mono } from "@/components/facts";
import { FormField, fieldProps } from "@/components/form-field";
import { InlineAlert } from "@/components/inline-alert";
import { LoadingRows } from "@/components/loading";
import { Page, PageHeader } from "@/components/page";
import { PanelCard } from "@/components/panel-card";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { errorText } from "@/lib/errors";
import { describeSource, short, when } from "@/lib/format";
import { notify, type Tone } from "@/lib/notify";
import { useTitle } from "@/lib/use-title";
import { versionLabel } from "./agents-logic";
import {
  checkSummary,
  newestFirst,
  picked,
  pinRows,
  setBefore,
  setChanges,
  plural,
  updatable,
  updateAllBody,
} from "./updates-logic";

function finishJob(job: Job | null, okText: string): Promise<void> {
  if (job)
    notify(
      job.state === "succeeded" ? okText : "The job failed; open Activity for its log.",
      job.state === "succeeded" ? "ok" : "bad",
    );
  return refreshStatus();
}

/** start runs an update or rollback job and reports how it ended; it
 * resolves once the status shows the outcome. */
function start(name: string, body: unknown, okText: string): Promise<void> {
  notify("Started; follow it in Activity.", "info");
  return runJob(name, body).then((job) => finishJob(job, okText));
}

/** Moving is what an update in flight moves: pin names, or every pin. */
type Moving = string[] | "all";

// Updates: every entity the image pins (agent CLIs, MCP servers, base
// tools, Orca) with the image's version, what runs, and the newest upstream; the
// installed sets and their history.
export function UpdatesPage() {
  useTitle("Updates");
  const status = useStatus();
  const st = status.data;
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState<{ tone: Tone; text: string } | null>(null);
  const [pick, setPick] = useState<Pin | null>(null);
  const [dialog, confirm] = useConfirm();
  // An agents job runs alone. The job list shows one started anywhere, even
  // before this page opened; pending covers the moment until it does.
  const jobs = useJobs();
  const live = runningIn(jobs.data?.jobs, "agents");
  const [pending, setPending] = useState<Moving | null>(null);
  const busy = Boolean(live) || pending !== null;
  const liveTargets = updateTargets(live);
  const moving: Moving =
    pending === "all" || liveTargets === "all" ? "all" : [...(pending ?? []), ...liveTargets];
  const isMoving = (p: Pin) => moving === "all" || moving.includes(p.name);
  const track = (what: Moving, job: Promise<void>) => {
    setPending(what);
    void job.finally(() => setPending(null));
  };
  const update = (body: { names: string[]; image?: boolean }, okText: string) =>
    track(body.names.map(bareName), start("update", body, okText));
  const agents = pinRows(st?.agents, st?.check, "agents");
  const tools = pinRows(st?.agents, st?.check, "tools");
  const orca = pinRows(st?.agents, st?.check, "orca");
  const all = updatable([...agents, ...tools, ...orca]);
  const anyPicked = [...agents, ...tools, ...orca].some(picked);

  const check = async (force: boolean) => {
    setChecking(true);
    try {
      const c = (await verb<{ check: UpdateCheck }>("update.check", { force })).check;
      if (force || c.update_available === null) setResult(checkSummary(c));
    } catch (err) {
      setResult({ tone: "bad", text: errorText(err) });
    }
    setChecking(false);
    void refreshStatus();
  };

  // The broker keeps a check for an hour; opening the page asks for it.
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    void check(false);
  }, []);

  const updateOne = (p: Pin, version?: string) => {
    const to = version ?? p.latest ?? "";
    const run = () => update({ names: [`${p.name}@${to}`] }, `${p.title} is at ${to}.`);
    if (version === undefined && p.update !== "major") return run();
    confirm({
      title: `Move ${p.title} to ${to}?`,
      body:
        p.update === "major" && version === undefined
          ? `This is a major version: ${p.title} may behave differently. Roll back if it does.`
          : `It installs beside the current version and switches atomically. A newer image keeps it until it ships ${to} or later.`,
      confirm: "Install",
      action: async () => {
        run();
        return true;
      },
    });
  };

  const toImage = (p: Pin) =>
    confirm({
      title: `Use the image's ${p.title}?`,
      body: `${p.title} returns to ${p.image} and follows the image again.`,
      confirm: "Use the image's",
      action: async () => {
        update({ image: true, names: [p.name] }, `${p.title} follows the image.`);
        return true;
      },
    });

  return (
    <Page>
      <PageHeader
        title="Updates"
        description="Agent CLIs, MCP servers, base tools and Orca start at the versions the image pins. Pick newer ones here; a newer image takes over once it ships them."
        actions={
          <>
            <BusyButton
              variant="outline"
              busy={checking}
              busyLabel="Checking…"
              onClick={() => void check(true)}
            >
              Check for updates
            </BusyButton>
            <BusyButton
              disabled={!all.length || busy}
              busy={moving === "all" || moving.length > 1}
              busyLabel="Updating…"
              onClick={() =>
                confirm({
                  title: `Install ${plural(all.length, "update", "updates")}?`,
                  body: updateAllBody(all),
                  confirm: "Update all",
                  action: async () => {
                    // The versions the dialog listed, not whatever is newest by then.
                    update(
                      { names: all.map((p) => `${p.name}@${p.latest}`) },
                      "Updates installed.",
                    );
                    return true;
                  },
                })
              }
            >
              Update all
            </BusyButton>
          </>
        }
      />
      <div aria-live="polite">
        {result ? <InlineAlert tone={result.tone}>{result.text}</InlineAlert> : null}
      </div>
      <PinTable
        title="Agents and MCP servers"
        label="Agent packages"
        rows={agents}
        loading={!st}
        checking={checking && !st?.check}
        busy={busy}
        isMoving={isMoving}
        onUpdate={updateOne}
        onPick={setPick}
        onImage={toImage}
      />
      <PinTable
        title="Base tools"
        label="Base tools"
        rows={tools}
        loading={!st}
        checking={checking && !st?.check}
        busy={busy}
        isMoving={isMoving}
        onUpdate={updateOne}
        onPick={setPick}
        onImage={toImage}
      />
      {orca.length ? (
        <PinTable
          title="Orca"
          label="Orca"
          rows={orca}
          loading={!st}
          checking={checking && !st?.check}
          busy={busy}
          isMoving={isMoving}
          onUpdate={updateOne}
          onPick={setPick}
          onImage={toImage}
        />
      ) : null}
      <SetsCard status={st} anyPicked={anyPicked} busy={busy} onJob={track} confirm={confirm} />
      <History status={st} />
      {pick ? (
        <PickDialog
          pin={pick}
          onClose={() => setPick(null)}
          onPicked={(v) => {
            setPick(null);
            updateOne(pick, v);
          }}
        />
      ) : null}
      {dialog}
    </Page>
  );
}

function PinTable({
  title,
  label,
  rows,
  loading,
  checking,
  busy,
  isMoving,
  onUpdate,
  onPick,
  onImage,
}: {
  title: string;
  label: string;
  rows: Pin[];
  loading: boolean;
  checking: boolean;
  /** busy: an agents job is running, so another would be refused. */
  busy: boolean;
  isMoving: (p: Pin) => boolean;
  onUpdate: (p: Pin) => void;
  onPick: (p: Pin) => void;
  onImage: (p: Pin) => void;
}) {
  const n = updatable(rows).length;
  return (
    <PanelCard
      title={title}
      badge={
        n ? (
          <StatusBadge state="update" />
        ) : (
          <span className="text-xs text-fg-muted">{plural(rows.length, "entry", "entries")}</span>
        )
      }
    >
      {loading ? (
        <LoadingRows n={3} />
      ) : rows.length ? (
        <Table aria-label={label}>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Image</TableHead>
              <TableHead>Running</TableHead>
              <TableHead>Newest</TableHead>
              <TableHead>
                <span className="sr-only">Actions</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((p) => {
              const moving = isMoving(p);
              return (
                <TableRow key={p.name}>
                  <TableCell data-label="">
                    <strong className="block text-fg">{p.title}</strong>
                    {p.title !== p.name ? (
                      <span className="font-mono text-xs break-all text-fg-muted">{p.name}</span>
                    ) : null}
                  </TableCell>
                  <TableCell data-label="Image">
                    <Mono>{p.image}</Mono>
                  </TableCell>
                  <TableCell data-label="Running">
                    <Mono>{p.current}</Mono>
                    {picked(p) ? <span className="text-xs text-fg-muted"> · your pick</span> : null}
                  </TableCell>
                  <TableCell data-label="Newest">
                    {moving ? (
                      <StatusBadge state="updating" />
                    ) : (
                      <Newest p={p} checking={checking} />
                    )}
                  </TableCell>
                  <TableCell className="text-right whitespace-nowrap">
                    <span className="inline-flex items-center gap-1">
                      {p.update || moving ? (
                        <BusyButton
                          variant="outline"
                          size="sm"
                          aria-label={
                            moving ? `Updating ${p.title}` : `Update ${p.title} to ${p.latest}`
                          }
                          title={busy && !moving ? "Another update is running." : undefined}
                          disabled={busy}
                          busy={moving}
                          busyLabel="Updating…"
                          onClick={() => onUpdate(p)}
                        >
                          Update
                        </BusyButton>
                      ) : null}
                      <DropdownMenu>
                        <DropdownMenuTrigger
                          render={
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`More for ${p.title}`}
                            />
                          }
                        >
                          <Ellipsis aria-hidden className="size-3.5" strokeWidth={1.6} />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem disabled={busy} onClick={() => onPick(p)}>
                            Pick a version…
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            disabled={busy || !picked(p)}
                            onClick={() => onImage(p)}
                          >
                            Use the image's version
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </span>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      ) : (
        <EmptyState text="This image pins nothing here." />
      )}
    </PanelCard>
  );
}

function Newest({ p, checking }: { p: Pin; checking: boolean }) {
  if (p.error)
    return (
      <span className="text-xs text-warn" title={p.error}>
        Could not look up
      </span>
    );
  if (!p.latest)
    return <span className="text-xs text-fg-muted">{checking ? "Checking…" : "Not checked"}</span>;
  if (!p.update)
    return (
      <span className="text-xs text-fg-muted">
        <Mono>{p.latest}</Mono> · up to date
      </span>
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <Mono>{p.latest}</Mono>
      {p.update === "major" ? (
        <span className="text-xs text-warn">Major update</span>
      ) : (
        <StatusBadge state="update" />
      )}
    </span>
  );
}

function SetsCard({
  status,
  anyPicked,
  busy,
  onJob,
  confirm,
}: {
  status: Status | undefined;
  anyPicked: boolean;
  busy: boolean;
  onJob: (what: Moving, job: Promise<void>) => void;
  confirm: ReturnType<typeof useConfirm>[1];
}) {
  const cur = status?.agents?.current;
  const prev = status?.agents?.previous;
  const tools = status?.agents?.tools;
  const orca = status?.agents?.orca;
  const rollback = (track: Track) =>
    confirm({
      title: rollbackTitles[track],
      body:
        track === "orca"
          ? "Berth switches back to the previous Orca at once, offline, and restarts Orca. Restarts keep it."
          : "Berth switches back to the previous set at once, offline. Restarts keep it.",
      confirm: "Roll back",
      danger: true,
      action: async () => {
        onJob([], start("rollback", track === "agents" ? {} : { [track]: true }, "Rolled back."));
        return true;
      },
    });
  return (
    <PanelCard
      title="Installed sets"
      footer={
        <>
          <Button variant="outline" disabled={busy || !prev} onClick={() => rollback("agents")}>
            Roll back agents
          </Button>
          <Button
            variant="outline"
            disabled={busy || !tools?.previous}
            onClick={() => rollback("tools")}
          >
            Roll back base tools
          </Button>
          {orca ? (
            <Button
              variant="outline"
              disabled={busy || !orca.previous}
              onClick={() => rollback("orca")}
            >
              Roll back Orca
            </Button>
          ) : null}
          <Button
            variant="outline"
            disabled={busy || !anyPicked}
            onClick={() =>
              confirm({
                title: "Return everything to the image?",
                body: "Every agent, MCP server, base tool and Orca goes back to the version the image pins and follows the image again.",
                confirm: "Use the image's versions",
                action: async () => {
                  onJob("all", start("update", { image: true }, "Everything follows the image."));
                  return true;
                },
              })
            }
          >
            Use the image's versions
          </Button>
        </>
      }
    >
      {!status ? (
        <LoadingRows n={3} />
      ) : (
        <Facts
          rows={[
            [
              "Agents",
              cur ? (
                <span key="agents" className="flex flex-col gap-0.5">
                  <span>
                    {setChanges(cur, prev ?? undefined, pinTitles(status)) ||
                      "Same versions as before"}
                  </span>
                  <span className="text-xs text-fg-muted">
                    <Mono>{short(cur.hash)}</Mono> · {describeSource(cur.source)} · installed{" "}
                    {when(cur.installed_at)}
                  </span>
                </span>
              ) : (
                "No agent set is installed yet."
              ),
            ],
            ["Previous", prev ? <Mono key="prev">{short(prev.hash)}</Mono> : "None"],
            [
              "Base tools",
              tools?.current ? (
                <span key="tools">
                  <Mono>{toolList(tools.current)}</Mono> · installed{" "}
                  {when(tools.current.installed_at)}
                </span>
              ) : (
                "As in the image"
              ),
            ],
            [
              "Previous ",
              tools?.previous ? <Mono key="tprev">{toolList(tools.previous)}</Mono> : "None",
            ],
            ...(orca
              ? ([
                  [
                    "Orca",
                    orca.current ? (
                      <span key="orca">
                        <Mono>{orca.current.packages?.orca}</Mono> · installed{" "}
                        {when(orca.current.installed_at)}
                      </span>
                    ) : (
                      "Not installed; Berth installs it when Orca is switched on"
                    ),
                  ],
                  [
                    "Previous  ",
                    orca.previous ? (
                      <Mono key="oprev">{orca.previous.packages?.orca}</Mono>
                    ) : (
                      "None"
                    ),
                  ],
                ] satisfies [string, ReactNode][])
              : []),
          ]}
        />
      )}
    </PanelCard>
  );
}

const rollbackTitles: Record<Track, string> = {
  agents: "Roll back the agents?",
  tools: "Roll back the base tools?",
  orca: "Roll back Orca?",
};

/** pinTitles names packages by their pinned title. */
const pinTitles = (status: Status | undefined) =>
  new Map((status?.agents?.pins ?? []).map((p) => [p.name, p.title]));

const toolList = (v: AgentVersion) =>
  Object.entries(v.packages ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([n, ver]) => `${n} ${ver}`)
    .join(", ");

function PickDialog({
  pin,
  onClose,
  onPicked,
}: {
  pin: Pin;
  onClose: () => void;
  onPicked: (version: string) => void;
}) {
  const versions = useQuery({
    queryKey: ["update-versions", pin.track, pin.name],
    queryFn: () =>
      verb<{ versions: string[] }>("update.versions", { name: pin.name, track: pin.track }),
    staleTime: 60_000,
  });
  const list = newestFirst(versions.data?.versions ?? []);
  const [version, setVersion] = useState<string | null>(null);
  const chosen = version !== null && list.includes(version) ? version : (list[0] ?? null);
  const error = versions.isError ? errorText(versions.error) : "";
  const id = useId();
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Pick a version of {pin.title}</DialogTitle>
        </DialogHeader>
        <FormField
          id={id}
          label="Version"
          hint={`The image pins ${pin.image}; ${pin.current} runs now.`}
          error={error}
        >
          <Select value={chosen} onValueChange={(v) => setVersion(v)} disabled={!list.length}>
            <SelectTrigger {...fieldProps(id, error)} className="w-full font-mono text-xs">
              <SelectValue placeholder={versions.isFetching ? "Loading…" : ""} />
            </SelectTrigger>
            <SelectContent>
              {list.map((v) => (
                <SelectItem key={v} value={v} className="font-mono text-xs">
                  {v}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormField>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!chosen || chosen === pin.current}
            onClick={() => chosen && onPicked(chosen)}
          >
            Continue
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function History({ status }: { status: Status | undefined }) {
  const [dialog, confirm] = useConfirm();
  const versions = status?.agents?.versions ?? [];
  const titles = pinTitles(status);
  return (
    <PanelCard
      title="Agent set history"
      actions={
        <Button
          variant="outline"
          size="sm"
          onClick={() =>
            confirm({
              title: "Remove unused sets?",
              body: "Current, previous, any set in use, and the configured number of kept sets stay.",
              confirm: "Clean up",
              action: async () => {
                start("gc", {}, "Old versions removed.");
                return true;
              },
            })
          }
        >
          Clean up old versions
        </Button>
      }
    >
      {!status ? (
        <LoadingRows n={3} />
      ) : versions.length ? (
        <Table aria-label="Agent set history">
          <TableHeader>
            <TableRow>
              <TableHead>Status</TableHead>
              <TableHead>Changes</TableHead>
              <TableHead className="max-sm:hidden">Origin</TableHead>
              <TableHead>Installed</TableHead>
              <TableHead>
                <span className="sr-only">Packages</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {versions.map((v) => (
              <VersionRows
                key={v.hash}
                v={v}
                changes={setChanges(v, setBefore(v, versions), titles)}
                label={versionLabel(
                  v.hash,
                  status.agents?.current?.hash,
                  status.agents?.previous?.hash,
                )}
              />
            ))}
          </TableBody>
        </Table>
      ) : (
        <EmptyState text="No agent set is installed yet." />
      )}
      {dialog}
    </PanelCard>
  );
}

function VersionRows({ v, label, changes }: { v: AgentVersion; label: string; changes: string }) {
  const [open, setOpen] = useState(false);
  const detailId = useId();
  const pkgs = Object.keys(v.packages ?? {}).sort();
  return (
    <>
      <TableRow>
        <TableCell data-label="">
          <strong className="text-fg">{label}</strong>
        </TableCell>
        <TableCell data-label="Changes">
          <div className="flex flex-col gap-0.5">
            <span>{changes || "Same versions as before"}</span>
            <span className="font-mono text-xs text-fg-muted">{short(v.hash)}</span>
          </div>
        </TableCell>
        <TableCell data-label="Origin" className="max-sm:hidden!">
          {describeSource(v.source)}
        </TableCell>
        <TableCell data-label="Installed">{when(v.installed_at)}</TableCell>
        <TableCell className="text-right">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-expanded={open}
            aria-controls={open ? detailId : undefined}
            aria-label={`Package versions for ${short(v.hash)}`}
            onClick={() => setOpen((o) => !o)}
          >
            <ChevronRight
              aria-hidden
              className={
                open ? "size-3.5 rotate-90 transition-transform" : "size-3.5 transition-transform"
              }
            />
          </Button>
        </TableCell>
      </TableRow>
      {open ? (
        <TableRow id={detailId} className="hover:bg-transparent">
          <TableCell colSpan={5}>
            {pkgs.length ? (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(min(240px,100%),1fr))] gap-x-4 gap-y-0.5">
                {pkgs.map((n) => (
                  <div key={n} className="flex justify-between gap-3 font-mono text-xs">
                    <span className="break-all">{n}</span>
                    <span className="text-fg-muted">{v.packages?.[n]}</span>
                  </div>
                ))}
              </div>
            ) : (
              <span className="text-xs text-fg-muted">No package versions recorded.</span>
            )}
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}
