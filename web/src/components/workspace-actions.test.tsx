import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Status, WorkspaceState } from "@/api/types";
import { queryClient, keys } from "@/api/queries";
import { launchIn } from "@/api/workspaces";
import { WorkspaceActions } from "./workspace-actions";

vi.mock("@/api/workspaces", () => ({ launchIn: vi.fn() }));

const running = { exists: true, session: true } as WorkspaceState;
const status = { services: [{ name: "ttyd" }] } as Status;

it("resumes without launching even if the session ends", () => {
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const openTerminal = vi.fn();
  const props = { id: "api", state: running, status, openTerminal };
  const { rerender } = render(<WorkspaceActions {...props} />);
  expect(screen.getByText("New window")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Resume api" }));
  expect(openTerminal).toHaveBeenCalledOnce();
  expect(invalidate).toHaveBeenCalledWith({ queryKey: keys.workspaceStatus });
  invalidate.mockRestore();
  rerender(<WorkspaceActions {...props} inTerminal state={{ ...running, session: false }} />);
  expect(screen.queryByText("Resume")).toBeNull();
  expect(screen.getByText("Launch")).toBeTruthy();
  expect(launchIn).not.toHaveBeenCalled();
});

it("handles unknown, off and missing states", () => {
  const props = { id: "api", state: running, status, openTerminal: vi.fn() };
  const { rerender } = render(<WorkspaceActions {...props} state={undefined} />);
  expect(screen.queryByText("Resume")).toBeNull();
  rerender(<WorkspaceActions {...props} state={{ ...running, unknown: true }} />);
  expect(screen.queryByText("Resume")).toBeNull();
  rerender(<WorkspaceActions {...props} status={{ ...status, services: [] }} />);
  fireEvent.click(screen.getByText("Enable Terminal"));
  expect(props.openTerminal).toHaveBeenCalledOnce();
  rerender(
    <WorkspaceActions
      {...props}
      status={{ ...status, services: [] }}
      state={{ ...running, exists: false }}
    />,
  );
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Launch in api" }).disabled).toBe(
    true,
  );
});
