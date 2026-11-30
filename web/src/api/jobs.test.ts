import { describe, expect, it } from "vitest";
import type { Job } from "./types";
import {
  jobCommand,
  jobResultText,
  jobsInterval,
  jobTitle,
  runningIn,
  toolTargets,
  updateTargets,
} from "./jobs";

const job = (over: Partial<Job>): Job => ({
  id: 1,
  verb: "update",
  group: "agents",
  args: ["update"],
  state: "running",
  started_at: "2026-10-03T12:00:00Z",
  finished_at: null,
  exit_code: null,
  result: null,
  log_truncated: false,
  ...over,
});

describe("jobs", () => {
  it("titles jobs like M3", () => {
    expect(jobTitle(job({}))).toBe("Agent update");
    expect(jobTitle(job({ verb: "forge.login", args: ["/usr/bin/glab", "auth", "login"] }))).toBe(
      "Sign in to GitLab",
    );
    expect(jobTitle(job({ verb: "forge.login", args: ["/usr/bin/gh", "auth", "login"] }))).toBe(
      "Sign in to GitHub",
    );
    expect(jobTitle(job({ verb: "mystery" }))).toBe("mystery");
  });

  it("shows the command as the operator would type it", () => {
    expect(jobCommand(job({ args: ["update", "--image"] }))).toBe("berth update --image");
    expect(
      jobCommand(job({ group: "tools", args: ["/opt/mise/bin/mise", "use", "-g", "node@24"] })),
    ).toBe("mise use -g node@24");
  });

  it("polls fast only while a job runs", () => {
    expect(jobsInterval([job({ state: "succeeded" })])).toBe(5000);
    expect(jobsInterval([job({ state: "succeeded" }), job({ state: "running" })])).toBe(1000);
    expect(jobsInterval(undefined)).toBe(5000);
  });

  it("explains a failed result", () => {
    expect(
      jobResultText(job({ result: { error: { code: "x", step: "switch", message: "no set" } } })),
    ).toBe("switch: no set");
    expect(jobResultText(job({ result: { error: { code: "x" } } }))).toBe("x");
    expect(jobResultText(job({ result: {} }))).toBeNull();
  });

  it("finds the running job of a group", () => {
    const done = job({ id: 1, state: "succeeded" });
    const live = job({ id: 2 });
    expect(runningIn([done, live], "agents")).toBe(live);
    expect(runningIn([done], "agents")).toBeUndefined();
    expect(runningIn([live], "tools")).toBeUndefined();
    expect(runningIn(undefined, "agents")).toBeUndefined();
  });

  it("names what an update job moves", () => {
    expect(
      updateTargets(job({ args: ["update", "--json", "@openai/codex@1.2.0", "orca@0.4.0"] })),
    ).toEqual(["@openai/codex", "orca"]);
    expect(updateTargets(job({ args: ["update", "--json", "--image", "orca"] }))).toEqual(["orca"]);
    expect(updateTargets(job({ args: ["update", "--json"] }))).toBe("all");
    expect(updateTargets(job({ verb: "rollback" }))).toEqual([]);
    expect(updateTargets(undefined)).toEqual([]);
  });

  it("names the tools a tools job installs", () => {
    const mise = "/opt/mise/bin/mise";
    expect(
      toolTargets(job({ verb: "tools.add", group: "tools", args: [mise, "use", "-g", "jq@1.7"] })),
    ).toEqual(["jq"]);
    expect(
      toolTargets(
        job({
          verb: "preset.install",
          group: "tools",
          args: [mise, "use", "-g", "go@1", "node@22"],
        }),
      ),
    ).toEqual(["go", "node"]);
    expect(toolTargets(job({ verb: "tools.remove", args: [mise, "unuse", "-g", "jq"] }))).toEqual(
      [],
    );
  });
});
