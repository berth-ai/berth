import { Link, useNavigate } from "@tanstack/react-router";
import { ExternalLink } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { refreshWorkspaces, useConfig, useStatus, useWorkspaceStatus } from "@/api/queries";
import { runJob } from "@/api/run-job";
import type { Job, Workspace, WorkspaceState } from "@/api/types";
import { BusyButton } from "@/components/busy-button";
import { useConfirm } from "@/components/confirm";
import { EmptyState } from "@/components/empty-state";
import { Facts, Mono } from "@/components/facts";
import { FormField, fieldProps } from "@/components/form-field";
import { InlineAlert } from "@/components/inline-alert";
import { WorkspaceActions, terminalOff } from "@/components/workspace-actions";
import { LoadingRows } from "@/components/loading";
import { LogViewer } from "@/components/log-viewer";
import { Page, PageHeader } from "@/components/page";
import { PanelCard } from "@/components/panel-card";
import { Segmented } from "@/components/segmented";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectItem,
  SelectContent,
} from "@/components/ui/select";
import { Input } from "@/components/ui/input";
import { notify } from "@/lib/notify";
import { useTitle } from "@/lib/use-title";
import { FrontendOff, keepRightClick } from "./frontend";
import { repoLabel } from "./skills-logic";
import { SessionBadge } from "./workspaces";
import { WorkspaceEnv } from "./workspace-env";
import { WorkspaceInstructions } from "./workspace-instructions";
import { WorkspaceMcp } from "./workspace-mcp";
import { OrcaFact } from "./workspace-orca";
import { WorkspaceSkills, WorkspaceSubagents } from "./workspace-skills";
import {
  workspaceSummary,
  gitSummary,
  sessionName,
  terminalPath,
  type WorkspaceTab,
} from "./workspaces-logic";

const views: { value: WorkspaceTab; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "terminal", label: "Terminal" },
  { value: "skills", label: "Skills" },
  { value: "subagents", label: "Subagents" },
  { value: "mcp", label: "MCP" },
  { value: "instructions", label: "Instructions" },
  { value: "env", label: "Env" },
];
const settings = views.filter(
  (view): view is { value: keyof ReturnType<typeof workspaceSummary>; label: string } =>
    view.value !== "overview" && view.value !== "terminal",
);

export function WorkspacePage({
  id,
  tab,
  onTab,
}: {
  id: string;
  tab: WorkspaceTab;
  onTab: (t: WorkspaceTab) => void;
}) {
  useTitle(id);
  const config = useConfig();
  const status = useStatus();
  const states = useWorkspaceStatus();
  const navigate = useNavigate();
  const [confirm, ask] = useConfirm();
  // Keep the confirmed path mounted when the job refresh removes the registration.
  const [deleting, setDeleting] = useState<Workspace | null>(null);
  const registered = config.data?.config.workspaces?.[id];
  const ws = deleting ?? registered;
  const st = states.data?.workspaces[id];
  const toList = () => void navigate({ to: "/workspaces" });

  if (!config.data)
    return (
      <Page>
        <LoadingRows />
      </Page>
    );
  if (!ws)
    return (
      <Page>
        <PageHeader title="Workspace not found" />
        <PanelCard>
          <EmptyState
            text={`There is no workspace named ${id}.`}
            action={
              <Link to="/workspaces" className={buttonVariants({ variant: "outline" })}>
                Open Workspaces
              </Link>
            }
          />
        </PanelCard>
      </Page>
    );

  const forget = () =>
    ask({
      title: `Forget ${id}?`,
      body: `Berth stops its terminal session and forgets the workspace. Your files stay in /workspaces/${ws.path}. Adopting it again will not restore workspace settings, variables or assignments. Berth also removes the skills, subagents, links and MCP entries it placed there. A vendored copy you edited stays.`,
      confirm: "Forget",
      danger: true,
      action: async () => {
        const done = await runJob("workspaces.forget", { id });
        if (done?.state !== "succeeded") {
          if (done)
            notify(
              done.result?.error?.message ?? "The job failed; open Activity for its log.",
              "bad",
            );
          return false;
        }
        notify(`${id} forgotten; its folder stays.`);
        toList();
        void refreshWorkspaces();
      },
    });

  return (
    <Page>
      <PageHeader
        title={id}
        description={`/workspaces/${ws.path}`}
        actions={
          <WorkspaceActions
            id={id}
            state={st}
            status={status.data}
            inTerminal={tab === "terminal"}
            openTerminal={() => onTab("terminal")}
          />
        }
      />
      <div className="@container">
        <div className="@min-[40rem]:hidden">
          <Select
            items={views}
            value={tab}
            onValueChange={(value) => {
              if (value) onTab(value);
            }}
          >
            <SelectTrigger aria-label="Workspace view" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {views.map((v) => (
                <SelectItem key={v.value} value={v.value}>
                  {v.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="hidden @min-[40rem]:block">
          <Segmented
            label="Workspace view"
            value={tab}
            onChange={onTab}
            options={views}
            className="w-full max-w-[50rem]"
          />
        </div>
      </div>
      {tab === "terminal" ? (
        <WorkspaceTerminal id={id} st={st} />
      ) : tab === "skills" ? (
        <WorkspaceSkills id={id} />
      ) : tab === "subagents" ? (
        <WorkspaceSubagents id={id} />
      ) : tab === "mcp" ? (
        <WorkspaceMcp id={id} />
      ) : tab === "instructions" ? (
        <WorkspaceInstructions id={id} />
      ) : tab === "env" ? (
        <WorkspaceEnv id={id} />
      ) : (
        <Overview
          id={id}
          ws={ws}
          st={st}
          hostDir={status.data?.host?.workspaces_dir}
          orca={!!config.data.config.frontends.orca?.enabled}
          summary={workspaceSummary(config.data.config, id)}
          onForget={forget}
          onDelete={() => setDeleting(ws)}
        />
      )}
      {confirm}
      {deleting ? (
        <DeleteFolderDialog
          id={id}
          path={ws.path}
          removed={!registered}
          onClose={() => setDeleting(null)}
          onDone={() => {
            setDeleting(null);
            toList();
          }}
        />
      ) : null}
    </Page>
  );
}

function Overview({
  id,
  ws,
  st,
  hostDir,
  orca,
  summary,
  onForget,
  onDelete,
}: {
  id: string;
  ws: Workspace;
  st: WorkspaceState | undefined;
  hostDir: string | undefined;
  /** orca shows whether Orca has the workspace. */
  orca: boolean;
  summary: ReturnType<typeof workspaceSummary>;
  onForget: () => void;
  onDelete: () => void;
}) {
  return (
    <>
      {st && !st.unknown && !st.exists ? (
        <InlineAlert tone="bad">
          The folder /workspaces/{ws.path} is missing. Restore it on the host, or forget the
          workspace.
        </InlineAlert>
      ) : null}
      {st?.exists && !st.writable ? (
        <InlineAlert tone="warn">
          Berth can't write here: skills, subagents, MCP and instructions can't be attached until
          agent can write /workspaces/{ws.path}.
        </InlineAlert>
      ) : null}
      <PanelCard
        title="Overview"
        actions={
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button variant="outline" size="sm" aria-label={`More actions for ${id}`} />}
            >
              More actions
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onClick={onForget}>Forget</DropdownMenuItem>
              <DropdownMenuItem onClick={onDelete}>Delete folder</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        }
      >
        <Facts
          rows={[
            ["Source", ws.repo ? <Mono key="source">{repoLabel(ws.repo)}</Mono> : "Adopted folder"],
            ["Folder", <Mono key="folder">/workspaces/{ws.path}</Mono>],
            [
              "On the host",
              <Mono key="host">{`${(hostDir ?? "./workspaces").replace(/\/$/, "")}/${ws.path}`}</Mono>,
            ],
            ["Git", gitSummary(st)],
            [
              "Session",
              <span key="session" className="inline-flex flex-wrap items-center gap-2">
                <Mono>{sessionName(id)}</Mono>
                <SessionBadge st={st} />
                {st?.session && st.windows?.length ? <Mono>{st.windows.join(" · ")}</Mono> : null}
              </span>,
            ],
            ...(orca ? [["Orca", <OrcaFact key="orca" id={id} />] as [string, ReactNode]] : []),
          ]}
        />
      </PanelCard>
      <PanelCard title="Workspace settings">
        <p className="text-fg-secondary">
          Counts show configured assignments. Files or trust approvals may still be pending. Agents
          can also use shared workstation resources.
        </p>
        <Facts
          rows={settings.map(({ value, label }) => {
            const detail = summary[value] ?? "Unavailable";
            return [
              label,
              <Link
                key={value}
                to="/workspaces/$id"
                params={{ id }}
                search={{ tab: value }}
                replace
                className="text-accent-text underline"
                aria-label={`${label}: ${detail}`}
              >
                {detail}
              </Link>,
            ];
          })}
        />
      </PanelCard>
    </>
  );
}

function WorkspaceTerminal({ id, st }: { id: string; st: WorkspaceState | undefined }) {
  const status = useStatus();

  if (terminalOff(status.data)) return <FrontendOff label="Terminal" frontend="terminal" />;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
        <span>
          Session <span className="font-mono">{sessionName(id)}</span>
        </span>
        <ul aria-label="Windows" className="flex flex-wrap gap-1.5">
          {(st?.windows ?? []).map((w, i) => (
            <li
              key={`${i}-${w}`}
              className="rounded-sm bg-surface-sunken px-2 py-0.5 font-mono text-fg-secondary"
            >
              {w}
            </li>
          ))}
        </ul>
        <a
          href={terminalPath(id)}
          target="_blank"
          rel="noopener"
          className={buttonVariants({ variant: "outline", size: "sm", className: "ml-auto" })}
        >
          <ExternalLink aria-hidden className="size-3.25" strokeWidth={1.6} />
          Open in new tab
        </a>
      </div>
      <div className="flex h-[70dvh] min-h-80 overflow-hidden rounded-lg border bg-log-bg">
        {status.data ? (
          <iframe
            key={id}
            title={`Terminal for ${id}`}
            src={terminalPath(id)}
            className="size-full flex-1 border-0"
            onLoad={(e) => keepRightClick(e.currentTarget)}
          />
        ) : null}
      </div>
    </div>
  );
}

/** DeleteFolderDialog forgets workspace id and deletes its folder once the
 * user has typed the folder's path. When agent cannot delete everything,
 * the workspace is already forgotten: it lists what is left and offers
 * only Done. */
export function DeleteFolderDialog({
  id,
  path,
  removed = false,
  onClose,
  onDone,
}: {
  id: string;
  path: string;
  removed?: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<Job | null>(null);
  const inputId = useId();
  const error = job?.state === "failed" ? job.result?.error : undefined;
  // Removing the folder runs after unregistering. Even a timeout can leave
  // the workspace forgotten, with no explicit list of leftovers.
  const forgotten = error?.code === "delete_incomplete" || (removed && !busy);
  const run = async () => {
    setBusy(true);
    const done = await runJob("workspaces.forget", { id, delete: true, confirm: typed }, setJob);
    if (done) setJob(done);
    await refreshWorkspaces();
    setBusy(false);
    if (done?.state === "succeeded") {
      notify(`${id} forgotten and its folder deleted.`);
      onDone();
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open || busy) return;
        if (forgotten) onDone();
        else onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-1 overflow-y-auto wrap-anywhere sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Delete the folder of {id}?</DialogTitle>
        </DialogHeader>
        <p className="text-fg-secondary">
          Berth stops the session, forgets {id} and deletes{" "}
          <span className="font-mono">/workspaces/{path}</span> with every file in it, uncommitted
          work included. Workspace settings, variables, assignments and managed files are removed.
          This cannot be undone.
        </p>
        <FormField id={inputId} label={`Type ${path} to confirm`}>
          <Input
            {...fieldProps(inputId)}
            value={typed}
            className="font-mono text-xs"
            spellCheck={false}
            autoComplete="off"
            disabled={busy || forgotten}
            onChange={(e) => setTyped(e.target.value)}
          />
        </FormField>
        {error || forgotten ? (
          <InlineAlert tone="bad">
            <div className="flex flex-col gap-1">
              <span>{error?.message ?? "The job failed; open Activity for its log."}</span>
              {forgotten ? (
                <p>
                  Berth has forgotten this workspace. Inspect /workspaces/{path} in your mounted
                  workspaces directory on the host. Save any files you need before removing the
                  rest.
                </p>
              ) : null}
              {error?.left?.length ? (
                <ul aria-label="Left behind" className="font-mono text-xs">
                  {error.left.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          </InlineAlert>
        ) : null}
        {job?.log ? <LogViewer text={job.log} truncated={job.log_truncated} /> : null}
        <DialogFooter>
          {forgotten ? (
            <Button disabled={busy} onClick={onDone}>
              Done
            </Button>
          ) : (
            <>
              <Button variant="outline" disabled={busy} onClick={onClose}>
                Cancel
              </Button>
              <BusyButton
                variant="destructive"
                busy={busy}
                busyLabel="Deleting…"
                disabled={typed !== path}
                onClick={() => void run()}
              >
                Delete folder
              </BusyButton>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
