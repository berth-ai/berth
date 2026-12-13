import { describe, expect, it } from "vitest";
import type { AgentPackage, Source } from "@/api/types";
import {
  agentSubagents,
  exportPath,
  formatLabel,
  guessFormat,
  reachFor,
  riskyText,
  SKILLS,
  SUBAGENTS,
  sourcesOf,
} from "./section-logic";
import { detachPatch, inSection } from "./sources-logic";

const agent = (pkg: string, extra: Partial<AgentPackage> = {}): AgentPackage => ({
  package: pkg,
  name: pkg.toUpperCase(),
  kind: "agent",
  version: "1",
  enabled: true,
  bins: [],
  keys: [],
  ...extra,
});

const claude = agent("claude", {
  skills_dir: "~/.claude/skills",
  skills_via: ["other"],
  subagents_format: "claude-md",
  subagents_dir: "~/.claude/agents",
});
const codex = agent("codex", { skills_dir: "~/.codex/skills", subagents_format: "codex-toml" });
const bare = agent("bare");

const source = (format: string, attached: Source["attached"] = null): Source => ({
  repo: "https://example.com/acme/agents",
  ref: "main",
  path: "",
  format,
  commit: "abc",
  found: {
    reviewer: { path: "reviewer.md", description: "Reviews code", risky: ["hooks"] },
    planner: { path: "planner.md", description: "Plans work" },
  },
  attached,
});

describe("section logic", () => {
  it("guesses a format from a path", () => {
    expect(guessFormat(".claude/agents")).toBe("claude-md");
    expect(guessFormat("dotfiles/.codex/agents/")).toBe("codex-toml");
    expect(guessFormat(".opencode/agent")).toBe("opencode-md");
    expect(guessFormat(".github/agents")).toBe("copilot-agent-md");
    expect(guessFormat("agents/gemini")).toBe("gemini-md");
    expect(guessFormat("agents")).toBe("");
    expect(guessFormat("")).toBe("");
  });

  it("names formats and store paths", () => {
    expect(formatLabel("codex-toml")).toBe("Codex (codex-toml)");
    expect(formatLabel("future-md")).toBe("future-md");
    expect(exportPath(SKILLS, "acme", "pdf")).toBe("~/.local/share/berth/skills/acme/pdf");
    expect(exportPath(SUBAGENTS, "acme", "reviewer", "copilot-agent-md")).toBe(
      "~/.local/share/berth/subagents/acme/reviewer.agent.md",
    );
  });

  it("offers a definition only to the agents of its format", () => {
    const r = reachFor(SUBAGENTS, [claude, codex, bare], source("claude-md"));
    expect(r.agents.map((a) => a.package)).toEqual(["claude"]);
    // A subagents row never reads another agent's skills folder.
    expect(r.agents[0]?.skills_via).toBeUndefined();
    expect(r.unsupported.map((u) => `${u.agent.package}: ${u.note}`)).toEqual([
      "codex: Reads codex-toml definitions",
      "bare: Doesn't support subagents",
    ]);
    const s = reachFor(SKILLS, [claude, codex, bare]);
    expect(s.agents.map((a) => a.package)).toEqual(["claude", "codex"]);
    expect(s.unsupported.map((u) => u.agent.package)).toEqual(["bare"]);
  });

  it("moves patches into a section", () => {
    expect(inSection(SKILLS, detachPatch("x", "a"))).toEqual(detachPatch("x", "a"));
    expect(inSection(SUBAGENTS, detachPatch("x", "a"))).toEqual({
      subagents: { sources: { x: { attached: { a: null } } } },
    });
  });

  it("reads a section's sources", () => {
    const cfg = {
      skills: { sources: { s: source("") } },
      subagents: { sources: { d: source("claude-md") } },
    } as never;
    expect(Object.keys(sourcesOf(cfg, SKILLS) ?? {})).toEqual(["s"]);
    expect(Object.keys(sourcesOf(cfg, SUBAGENTS) ?? {})).toEqual(["d"]);
    expect(riskyText({ risky: ["hooks", "mcpServers"] })).toBe("hooks, mcpServers");
    expect(riskyText(null)).toBe("");
  });

  it("lists the definitions an agent gets", () => {
    const sources = {
      a: source("claude-md", {
        reviewer: { enabled: true, agents: null },
        gone: { enabled: true, agents: ["claude"] },
        planner: { enabled: false, agents: ["codex"] },
      }),
      b: source("codex-toml", { planner: { enabled: true, agents: null } }),
    };
    expect(
      agentSubagents(sources, claude).map(
        (r) => `${r.sourceId}/${r.name}:${r.enabled}:${r.missing}`,
      ),
    ).toEqual(["a/gone:true:true", "a/reviewer:true:false"]);
    expect(agentSubagents(sources, codex).map((r) => `${r.sourceId}/${r.name}`)).toEqual([
      "b/planner",
    ]);
    expect(agentSubagents(sources, bare)).toEqual([]);
  });
});
