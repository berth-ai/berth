import type {
  AgentPackage,
  Attachment,
  Found,
  SkillMode,
  Source,
  WorkspaceMcpFile,
  WorkspaceReport,
} from "@/api/types";
import { availableLabel } from "./mcp-logic";
import { type Section, SKILLS } from "./section-logic";
import { agentsOf, type Sources, sourceList, whoText } from "./sources-logic";

export const MODE_LABELS: Record<SkillMode, string> = { link: "Link", vendor: "Vendor" };

/** workspacesOf is where an attachment reaches, by workspace id. */
export const workspacesOf = (a: Attachment | null | undefined): Record<string, SkillMode> =>
  a?.workspaces ?? {};

/** wsConflicts maps each workspace another source already gives name to,
 * to that source (one provider per name per workspace). */
export function wsConflicts(
  sources: Sources,
  sourceId: string,
  name: string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { id, source } of sourceList(sources)) {
    if (id === sourceId) continue;
    for (const ws of Object.keys(workspacesOf(source.attached?.[name]))) out[ws] ??= id;
  }
  return out;
}

/** targetsText names who an attachment reaches: its agents, then its
 * workspaces, vendored ones marked. */
export function targetsText(a: Attachment, agents: AgentPackage[]): string {
  const ws = Object.entries(workspacesOf(a))
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([id, mode]) => (mode === "vendor" ? `${id} (vendored)` : id));
  const picks = agentsOf(a);
  const who = picks !== null && picks.length === 0 && ws.length ? "" : whoText(a, agents);
  return [who, ws.join(", ")].filter(Boolean).join(" · ");
}

const at = (sourceId: string, name: string, v: object | null) => ({
  skills: { sources: { [sourceId]: { attached: { [name]: v } } } },
});

/** wsPatch attaches name to workspace ws in mode, or detaches it from ws
 * (mode null). A new attachment reaches only ws; one left reaching
 * nothing is removed. */
export function wsPatch(
  sourceId: string,
  name: string,
  ws: string,
  mode: SkillMode | null,
  current: Attachment | null,
) {
  if (mode)
    return at(
      sourceId,
      name,
      current
        ? { workspaces: { [ws]: mode } }
        : { enabled: true, agents: [], workspaces: { [ws]: mode } },
    );
  const picks = current ? agentsOf(current) : [];
  const others = Object.keys(workspacesOf(current)).filter((w) => w !== ws);
  if (picks !== null && picks.length === 0 && others.length === 0) return at(sourceId, name, null);
  return at(sourceId, name, { workspaces: { [ws]: null } });
}

export interface WsSkillRow {
  key: string;
  sourceId: string;
  name: string;
  source: Source;
  attachment: Attachment;
  mode: SkillMode;
  found: Found | null;
  missing: boolean;
}

/** workspaceSkills lists the skills attached to workspace ws, across
 * sources, by name then source. */
export const workspaceSkills = (sources: Sources, ws: string): WsSkillRow[] =>
  sourceList(sources)
    .flatMap(({ id, source }) =>
      Object.entries(source.attached ?? {}).flatMap(([name, attachment]) => {
        const mode = workspacesOf(attachment)[ws];
        if (!mode) return [];
        const found = source.found?.[name] ?? null;
        return [
          {
            key: `${id}/${name}`,
            sourceId: id,
            name,
            source,
            attachment,
            mode,
            found,
            missing: !found || Boolean(found.error),
          },
        ];
      }),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.sourceId.localeCompare(b.sourceId));

/** PlacedEntry is one item Berth placed in a workspace, skill or
 * definition: where it put it, as paths relative to the workspace. */
export interface PlacedEntry {
  name: string;
  mode: SkillMode;
  edited: boolean;
  where: string[];
}

/** placedEntries reads a report's section for sec, by "<source>/<name>". */
export function placedEntries(
  report: WorkspaceReport | undefined,
  sec: Section = SKILLS,
): Record<string, PlacedEntry> {
  const out: Record<string, PlacedEntry> = {};
  if (sec.key === "skills")
    for (const [k, e] of Object.entries(report?.skills.entries ?? {}))
      out[k] = {
        name: e.name,
        mode: e.mode,
        edited: Boolean(e.edited),
        where: [e.dir, ...(e.links ?? [])].filter((p): p is string => Boolean(p)),
      };
  else
    for (const [k, e] of Object.entries(report?.subagents?.entries ?? {}))
      out[k] = {
        name: e.name,
        mode: e.mode,
        edited: Boolean(e.edited),
        where: Object.keys(e.files ?? {}).sort(),
      };
  return out;
}

/** reportSection is the skipped paths and error of a report's section. */
export const reportSection = (report: WorkspaceReport | undefined, sec: Section = SKILLS) =>
  (sec.key === "skills" ? report?.skills : report?.subagents) ?? {};

export interface StrandedRow {
  key: string;
  sourceId: string;
  entry: PlacedEntry;
}

/** strandedSkills lists the report's entries no attachment explains any
 * more: detached, but kept because of local edits. */
export function strandedSkills(
  report: WorkspaceReport | undefined,
  rows: WsSkillRow[],
  sec: Section = SKILLS,
): StrandedRow[] {
  const known = new Set(rows.map((r) => r.key));
  return Object.entries(placedEntries(report, sec))
    .filter(([key]) => !known.has(key))
    .map(([key, entry]) => ({ key, sourceId: key.split("/")[0] ?? "", entry }))
    .sort((a, b) => a.key.localeCompare(b.key));
}

export interface SkillState {
  label: string;
  tone: "ok" | "warn" | "info" | "idle";
  edited: boolean;
  detail?: string;
}

/** skillState says what Berth did with an attached skill or definition
 * in a workspace, from its last report. */
export function skillState(
  row: WsSkillRow,
  report: WorkspaceReport | undefined,
  sec: Section = SKILLS,
): SkillState {
  if (!row.attachment.enabled) return { label: "Off", tone: "idle", edited: false };
  const entry = placedEntries(report, sec)[row.key];
  if (entry?.edited)
    return {
      label: "Local edits",
      tone: "warn",
      edited: true,
      detail: `${entry.where.join(", ") || row.name} differs from the copy Berth made; Berth leaves it as it is.`,
    };
  if (row.missing) return { label: "Missing from source", tone: "warn", edited: false };
  const skipped = Object.entries(reportSection(report, sec).skipped ?? {}).find(([p]) =>
    sec.key === "skills"
      ? p.endsWith(`/${row.name}`)
      : (p.split("/").pop() ?? "").split(".")[0] === row.name,
  );
  if (entry && entry.mode === row.mode)
    return {
      label: row.mode === "vendor" ? "Vendored" : "Linked",
      tone: "ok",
      edited: false,
      detail: entry.where.join(", "),
    };
  if (skipped)
    return {
      label: "Already in the folder",
      tone: "warn",
      edited: false,
      detail: `${skipped[0]}: ${skipped[1]}`,
    };
  return {
    label: "Waiting",
    tone: "info",
    edited: false,
    detail: "Berth places it in the background.",
  };
}

export interface FindRow {
  sourceId: string;
  name: string;
  found: Found;
  source: Source;
  taken: string; // the other source that gives name to the workspace, or ""
  attached: boolean; // this source already gives it to the workspace
}

/** findable lists every valid found skill whose name or description
 * matches query, for the Attach skill dialog, by name then source. */
export function findable(sources: Sources, ws: string, query: string): FindRow[] {
  const q = query.trim().toLowerCase();
  return sourceList(sources)
    .flatMap(({ id, source }) =>
      Object.entries(source.found ?? {})
        .filter(
          ([name, f]) =>
            !f.error && (!q || name.includes(q) || (f.description ?? "").toLowerCase().includes(q)),
        )
        .map(([name, found]) => ({
          sourceId: id,
          name,
          found,
          source,
          taken: wsConflicts(sources, id, name)[ws] ?? "",
          attached: Boolean(workspacesOf(source.attached?.[name])[ws]),
        })),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.sourceId.localeCompare(b.sourceId));
}

/** toggled adds or removes ws from a server's sorted workspace list. */
export function toggled(list: string[] | undefined, ws: string, on: boolean): string[] {
  const set = new Set(list ?? []);
  if (on) set.add(ws);
  else set.delete(ws);
  return [...set].sort();
}

/** mcpWorkspacesPatch sets a server's workspaces; none removes the entry. */
export const mcpWorkspacesPatch = (server: string, list: string[]) => ({
  mcp: { workspaces: { [server]: list.length ? [...list].sort() : null } },
});

/** mcpTargetsText names a server's agents, then its workspaces; no agent
 * is left out once a workspace has it. */
export function mcpTargetsText(
  reach: string[] | null,
  workspaces: string[] | undefined,
  agents: AgentPackage[],
): string {
  const ws = (workspaces ?? []).join(", ");
  if (reach !== null && !reach.length) return ws || "Not attached";
  return [availableLabel(reach, agents), ws].filter(Boolean).join(" · ");
}

/** mcpFileNote says how a project file relates to git. */
export function mcpFileNote(f: WorkspaceMcpFile): string {
  if (f.created) return "Created by Berth, hidden from git.";
  if (f.tracked) return "Tracked by git: Berth's entries show in git diff.";
  return "Your file: Berth merges its entries and leaves the rest.";
}

/** resolvedText is the toast after Overwrite or Stop managing. */
export const resolvedText = (action: "overwrite" | "release", name: string, ws: string) =>
  action === "overwrite"
    ? `Berth replaces ${name} in ${ws} with the source's copy in the background.`
    : `${name} in ${ws} is yours now; Berth no longer manages it.`;

/** trustNote names the enabled agents that trust a workspace whose
 * project file Berth writes (Codex), or "". */
export function trustNote(agents: AgentPackage[]): string {
  const names = agents.filter((a) => a.enabled && a.mcp_trust).map((a) => a.name);
  return names.length ? `${names.join(" and ")} will trust each workspace you tick.` : "";
}

// What an agent does with its project MCP file on its own, by file.
const ASKS: Record<string, (file: string) => string> = {
  ".mcp.json": (file) => `asks before it starts servers from ${file}.`,
  ".gemini/settings.json": (file) => `reads ${file} once you trust the folder when it asks.`,
};

/** mcpNotes explains, per enabled agent with a project file, what it does
 * with the servers Berth writes there; trusted says Berth marked the folder
 * trusted for the agents that need it. */
export function mcpNotes(packages: AgentPackage[], trusted: boolean): string[] {
  const out: string[] = [];
  for (const a of packages) {
    if (!a.enabled || !a.mcp_project) continue;
    const ask = ASKS[a.mcp_project];
    if (ask) out.push(`${a.name} ${ask(a.mcp_project)}`);
    if (a.mcp_trust)
      out.push(
        trusted
          ? `${a.name} trusts this folder while a server is attached here.`
          : `${a.name} will trust this folder once a server is attached here.`,
      );
  }
  return out;
}
