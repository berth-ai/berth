import type { Config } from "@/api/types";
import { workspaceSummary } from "./workspaces-logic";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "@/api/types";
import { DeleteFolderDialog, WorkspacePage } from "./workspace";

const navigate = vi.fn();
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: string }) => <span>{children}</span>,
}));
let registered = true;
vi.mock("@/api/run-job", () => ({ runJob: vi.fn() }));
vi.mock("@/api/queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/api/queries")>()),
  refreshWorkspaces: vi.fn(),
  useConfig: () => ({
    data: {
      config: { frontends: {}, workspaces: registered ? { api: { path: "acme/api" } } : {} },
    },
  }),
  useStatus: () => ({}),
  useWorkspaceStatus: () => ({}),
}));

const job = (state: string, result: Job["result"]): Job => ({
  id: 2,
  verb: "workspaces.forget",
  group: "workspaces",
  args: [],
  state,
  started_at: "",
  finished_at: "",
  exit_code: state === "succeeded" ? 0 : 1,
  log_truncated: false,
  result,
  log: "",
});

const confirmField = () => screen.getByLabelText("Type acme/api to confirm");

describe("DeleteFolderDialog", () => {
  beforeEach(async () => {
    const { runJob } = await import("@/api/run-job");
    vi.mocked(runJob).mockReset();
  });

  it("deletes only once the folder's path is typed", async () => {
    const { runJob } = await import("@/api/run-job");
    vi.mocked(runJob).mockResolvedValue(job("succeeded", { deleted: true }));
    const onDone = vi.fn();
    render(<DeleteFolderDialog id="api" path="acme/api" onClose={() => {}} onDone={onDone} />);
    const del = screen.getByRole<HTMLButtonElement>("button", { name: "Delete folder" });
    expect(del.disabled).toBe(true);
    fireEvent.change(confirmField(), { target: { value: "acme" } });
    expect(del.disabled).toBe(true);
    fireEvent.change(confirmField(), { target: { value: "acme/api" } });
    expect(del.disabled).toBe(false);
    fireEvent.click(del);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(runJob).toHaveBeenCalledWith(
      "workspaces.forget",
      { id: "api", delete: true, confirm: "acme/api" },
      expect.any(Function),
    );
  });

  it("lists what it could not delete and then only offers Done", async () => {
    const { runJob } = await import("@/api/run-job");
    vi.mocked(runJob).mockImplementation(async (_verb, _body, onUpdate) => {
      const j = job("failed", {
        error: {
          code: "delete_incomplete",
          message:
            "Berth forgot api, but agent could not delete everything in /workspaces/acme/api",
          left: ["acme/api/locked/f"],
        },
      });
      onUpdate?.(j);
      return j;
    });
    const onDone = vi.fn();
    render(<DeleteFolderDialog id="api" path="acme/api" onClose={() => {}} onDone={onDone} />);
    fireEvent.change(confirmField(), { target: { value: "acme/api" } });
    fireEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    expect(await screen.findByText("acme/api/locked/f")).toBeTruthy();
    expect(screen.getByText(/could not delete everything/)).toBeTruthy();
    expect(screen.getByText(/on the host/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete folder" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(onDone).toHaveBeenCalled();
  });
});

it("summarizes configured assignments without exposing variable values", () => {
  const source = { attached: { global: {}, local: { workspaces: { api: "link" } } } };
  const cfg = {
    skills: { sources: { s: source } },
    subagents: { sources: {} },
    mcp: { servers: { off: { enabled: false } }, workspaces: { off: ["api"] } },
    workspaces: {
      api: { instructions: { shared: true }, env: { KEY: { secret: true, value: "hidden" } } },
    },
  } as unknown as Config;
  expect(workspaceSummary(cfg, "api")).toEqual({
    skills: 1,
    subagents: 0,
    mcp: 1,
    instructions: "Shared",
    env: 1,
  });
  expect(workspaceSummary({ ...cfg, skills: undefined }, "api").skills).toBeUndefined();
});

it.each(["delete_incomplete", "bad_output"])(
  "keeps the path through a config refresh after %s",
  async (code) => {
    const { runJob } = await import("@/api/run-job");
    vi.mocked(runJob)
      .mockReset()
      .mockResolvedValue(
        job("failed", {
          error: { code, message: "Cleanup failed", left: ["locked"] },
        }),
      );
    const page = () => <WorkspacePage id="api" tab="overview" onTab={() => {}} />;
    const { rerender } = render(page());
    fireEvent.click(screen.getByText("More actions"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete folder" }));
    fireEvent.change(await screen.findByLabelText("Type acme/api to confirm"), {
      target: { value: "acme/api" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete folder" }));
    await screen.findByText("locked");
    registered = false;
    rerender(page());
    expect(screen.getByText(/Inspect .*acme\/api/)).toBeTruthy();
    expect(screen.getByText("locked")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete folder" })).toBeNull();
    fireEvent.click(screen.getByText("Done"));
    expect(navigate).toHaveBeenCalledWith({ to: "/workspaces" });
    expect(runJob).toHaveBeenCalledOnce();
    registered = true;
  },
);

it("allows cancellation after an ordinary deletion error", async () => {
  const { runJob } = await import("@/api/run-job");
  vi.mocked(runJob)
    .mockReset()
    .mockResolvedValue(job("failed", { error: { code: "busy", message: "Try again" } }));
  const close = vi.fn();
  render(<DeleteFolderDialog id="api" path="acme/api" onClose={close} onDone={vi.fn()} />);
  fireEvent.change(confirmField(), { target: { value: "acme/api" } });
  fireEvent.click(screen.getByRole("button", { name: "Delete folder" }));
  await screen.findByText("Try again");
  fireEvent.click(screen.getByText("Cancel"));
  expect(close).toHaveBeenCalledOnce();
  expect(runJob).toHaveBeenCalledOnce();
});
