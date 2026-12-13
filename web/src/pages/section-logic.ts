import type { AgentPackage, Config, Found, Source } from "@/api/types";
import { skillAgents, unsupportedAgents } from "./skills-logic";

/** SectionKey names a config section of sources: skills, or subagent
 * definitions. Both share sources, attachments and workspace modes. */
export type SectionKey = "skills" | "subagents";

/** Section is what the source pages say and call for one section. */
export interface Section {
  key: SectionKey;
  /** title is the page's name: Skills or Subagents. */
  title: string;
  unit: string;
  units: string;
  /** folder names, in a sentence, where an agent loads what it is given. */
  folder: string;
}

export const SKILLS: Section = {
  key: "skills",
  title: "Skills",
  unit: "skill",
  units: "skills",
  folder: "skills folder",
};

export const SUBAGENTS: Section = {
  key: "subagents",
  title: "Subagents",
  unit: "subagent",
  units: "subagents",
  folder: "agents folder",
};

/** sourcesOf is a section's sources in a config. */
export const sourcesOf = (cfg: Config | undefined, sec: Section) =>
  sec.key === "skills" ? cfg?.skills?.sources : cfg?.subagents?.sources;

/** listPath is a section's list page; sourcePath its source page's route. */
export const listPath = (sec: Section) => (sec.key === "skills" ? "/skills" : "/subagents");
export const sourcePath = (sec: Section) =>
  sec.key === "skills" ? ("/skills/$id" as const) : ("/subagents/$id" as const);

/** Format is one subagent definition format (config.SubagentFormats). */
export interface Format {
  id: string;
  label: string;
  /** ext is the file extension, dot included (subagents/format). */
  ext: string;
  /** dir is the project folder the format's agent reads, to guess it from a path. */
  dir: string;
}

export const FORMATS: Format[] = [
  { id: "claude-md", label: "Claude Code", ext: ".md", dir: ".claude/agents" },
  { id: "codex-toml", label: "Codex", ext: ".toml", dir: ".codex/agents" },
  { id: "copilot-agent-md", label: "Copilot CLI", ext: ".agent.md", dir: ".github/agents" },
  { id: "gemini-md", label: "Gemini CLI", ext: ".md", dir: ".gemini/agents" },
  { id: "opencode-md", label: "OpenCode", ext: ".md", dir: ".opencode/agents" },
];

/** formatLabel names a format by the agent that reads it, with its id. */
export function formatLabel(id: string | undefined): string {
  const f = FORMATS.find((x) => x.id === id);
  return f ? `${f.label} (${f.id})` : (id ?? "");
}

/** guessFormat picks a format from a source's path: the folder its
 * agent reads (".opencode/agent" too), or a folder named after the agent. */
export function guessFormat(path: string): string {
  const p = `/${path.trim().toLowerCase().replace(/\/+$/, "")}/`;
  for (const f of FORMATS) {
    const dir = f.dir.replace(/s$/, "");
    if (p.includes(`/${dir}/`) || p.includes(`/${dir}s/`)) return f.id;
  }
  for (const f of FORMATS) {
    const name = f.id.split("-")[0] ?? "";
    if (p.includes(`/${name}/`)) return f.id;
  }
  return "";
}

/** exportPath is where the agent's home keeps an attached skill
 * (skills.StoreDir) or definition (subagents.StoreDir). */
export function exportPath(sec: Section, id: string, name: string, format?: string): string {
  if (sec.key === "skills") return `~/.local/share/berth/skills/${id}/${name}`;
  const ext = FORMATS.find((f) => f.id === format)?.ext ?? "";
  return `~/.local/share/berth/subagents/${id}/${name}${ext}`;
}

/** Reach is the agents an attachment picker offers for a source, and the
 * ones it can't, each with why. */
export interface Reach {
  agents: AgentPackage[];
  unsupported: { agent: AgentPackage; note: string }[];
}

/** reachFor lists the agents that can take a source's items. A skill
 * reaches every agent with a skills folder; a definition only the agents
 * that read its format. The attach logic reads skills_via as "sees what
 * another agent gets", so a subagents row carries subagents_via there. */
export function reachFor(sec: Section, packages: AgentPackage[], source?: Source): Reach {
  if (sec.key === "skills")
    return {
      agents: skillAgents(packages),
      unsupported: unsupportedAgents(packages).map((agent) => ({
        agent,
        note: "Doesn't support skills",
      })),
    };
  const format = source?.format ?? "";
  const agents: AgentPackage[] = [];
  const unsupported: Reach["unsupported"] = [];
  for (const p of packages) {
    if (p.kind !== "agent") continue;
    if (p.subagents_format && p.subagents_format === format)
      agents.push({ ...p, skills_via: p.subagents_via });
    else
      unsupported.push({
        agent: p,
        note: p.subagents_format
          ? `Reads ${p.subagents_format} definitions`
          : "Doesn't support subagents",
      });
  }
  return { agents, unsupported };
}

/** subagentAgents is every agent that reads some subagent format. */
export const subagentAgents = (packages: AgentPackage[]) =>
  packages.filter((p) => p.kind === "agent" && p.subagents_format);

/** riskyText names a definition's risky keys, or "". */
export const riskyText = (f: Pick<Found, "risky"> | null | undefined) =>
  f?.risky?.length ? f.risky.join(", ") : "";

/** AgentSubagent is one definition an agent gets from a source. */
export interface AgentSubagent {
  sourceId: string;
  name: string;
  description: string;
  enabled: boolean;
  missing: boolean;
}

/** agentSubagents lists the definitions attached to agent p, through all
 * agents included, by name then source. */
export function agentSubagents(
  sources: Record<string, Source> | null | undefined,
  p: AgentPackage,
): AgentSubagent[] {
  if (!p.subagents_format) return [];
  const out: AgentSubagent[] = [];
  for (const [sourceId, s] of Object.entries(sources ?? {})) {
    if (s.format !== p.subagents_format) continue;
    for (const [name, a] of Object.entries(s.attached ?? {})) {
      const picks = a.agents ?? null;
      if (picks !== null && !picks.includes(p.package)) continue;
      const f = s.found?.[name];
      out.push({
        sourceId,
        name,
        description: f?.description ?? "",
        enabled: a.enabled,
        missing: !f || Boolean(f.error),
      });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name) || a.sourceId.localeCompare(b.sourceId));
}
