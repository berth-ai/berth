import type { Job } from "./types";

const TITLES: Record<string, string> = {
  update: "Agent update",
  rollback: "Agent rollback",
  gc: "Clean up agent versions",
  "mcp.setup": "MCP setup",
  "tools.add": "Add tool",
  "tools.remove": "Remove tool",
  "preset.install": "Install preset",
};

export function jobTitle(job: Job): string {
  if (job.verb === "forge.login") {
    return (job.args ?? []).some((a) => a.endsWith("glab"))
      ? "Sign in to GitLab"
      : "Sign in to GitHub";
  }
  return TITLES[job.verb] ?? job.verb;
}

/** jobCommand is the command a job runs, as the operator would type it. */
export function jobCommand(job: Job): string {
  const args = job.args ?? [];
  return job.group === "agents"
    ? `berth ${args.join(" ")}`
    : args.map((a) => a.replace(/^.*\//, "")).join(" ");
}

/** jobsInterval polls the job list every second while a job runs (spec §4.2). */
export function jobsInterval(jobs: Job[] | undefined): number {
  return (jobs ?? []).some((j) => j.state === "running") ? 1000 : 5000;
}

/** jobResultText explains a failed job's result, or returns null. */
export function jobResultText(job: Job): string | null {
  const e = job.result?.error;
  if (!e) return null;
  return (e.step ? `${e.step}: ` : "") + (e.message || e.code);
}

/** runningIn is the running job of a group, if any. The broker runs one job
 * per group at a time and refuses a second one. */
export function runningIn(jobs: Job[] | undefined, group: string): Job | undefined {
  return (jobs ?? []).find((j) => j.state === "running" && j.group === group);
}

/** bareName drops a NAME@VERSION's version; a scoped npm name keeps its leading @. */
export function bareName(target: string): string {
  const at = target.lastIndexOf("@");
  return at > 0 ? target.slice(0, at) : target;
}

/** updateTargets is what a running update job moves: the names it was given,
 * without versions. An update with no names moves every pin. */
export function updateTargets(job: Job | undefined): string[] | "all" {
  if (job?.verb !== "update") return [];
  const names = (job.args ?? []).slice(1).filter((a) => !a.startsWith("-"));
  return names.length ? names.map(bareName) : "all";
}

/** toolTargets is the tools a running tools.add or preset.install job installs,
 * from its mise use -g NAME@VERSION… command. */
export function toolTargets(job: Job | undefined): string[] {
  if (job?.verb !== "tools.add" && job?.verb !== "preset.install") return [];
  return (job.args ?? []).filter((a) => a.lastIndexOf("@") > 0).map(bareName);
}
