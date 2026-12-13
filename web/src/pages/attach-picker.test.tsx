import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AgentPackage, Attachment } from "@/api/types";
import { AttachPicker } from "./attach-picker";

const agent = (pkg: string, name: string, via?: string[]): AgentPackage => ({
  package: pkg,
  name,
  kind: "agent",
  version: "1",
  enabled: true,
  bins: [],
  keys: [],
  skills_dir: `~/.${pkg}/skills`,
  skills_via: via,
});
const AGENTS = [agent("a", "Alpha"), agent("b", "Beta", ["a"]), agent("c", "Gamma")];

const box = (name: RegExp) => screen.getByRole("checkbox", { name });
const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });

function picker(
  props: {
    attachment?: Attachment | null;
    taken?: Record<string, string>;
    wsTaken?: Record<string, string>;
    risky?: string[];
  } = {},
) {
  const onSave = vi.fn(async () => true);
  const onClose = vi.fn();
  render(
    <AttachPicker
      name="notes"
      source="acme-eng-skills"
      attachment={props.attachment ?? null}
      agents={AGENTS}
      unsupported={[{ agent: agent("x", "Xeno"), note: "Doesn't support skills" }]}
      taken={props.taken ?? {}}
      workspaces={["api", "web"]}
      wsTaken={props.wsTaken ?? {}}
      risky={props.risky}
      onSave={onSave}
      onClose={onClose}
    />,
  );
  return { onSave, onClose };
}

describe("AttachPicker", () => {
  it("asks to trust risky keys before it attaches", async () => {
    const { onSave } = picker({ risky: ["hooks", "permissionMode"] });
    expect(screen.getByText("hooks, permissionMode")).toBeTruthy();
    fireEvent.click(box(/^All agents/));
    expect(button("Attach").disabled).toBe(true);
    fireEvent.click(box(/^I trust these keys/));
    fireEvent.click(button("Attach"));
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith(null, {}));
  });

  it("asks nothing when changing a risky attachment", () => {
    picker({ risky: ["hooks"], attachment: { enabled: true, agents: null } });
    expect(screen.queryByText(/I trust these keys/)).toBeNull();
  });

  it("starts with nothing ticked, and Attach waits for a pick", () => {
    picker();
    expect(box(/^All agents, including ones added later/).getAttribute("aria-checked")).toBe(
      "false",
    );
    for (const name of [/^Alpha/, /^Gamma/, /^api/])
      expect(box(name).getAttribute("aria-checked")).toBe("false");
    expect(box(/^Xeno/).hasAttribute("data-disabled")).toBe(true);
    expect(button("Attach").disabled).toBe(true);
    expect(screen.getByText("Tick the agents or workspaces that get notes.")).toBeTruthy();
  });

  it("attaches to every agent, including later ones", async () => {
    const { onSave, onClose } = picker();
    fireEvent.click(box(/^All agents/));
    fireEvent.click(button("Attach"));
    await vi.waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(onSave).toHaveBeenCalledWith(null, {});
  });

  it("lists today's agents once All is unticked", async () => {
    const { onSave } = picker();
    fireEvent.click(box(/^All agents/));
    fireEvent.click(box(/^All agents/));
    fireEvent.click(box(/^Gamma/));
    fireEvent.click(button("Attach"));
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith(["a", "b"], {}));
  });

  it("locks the agents another source provides", () => {
    picker({ taken: { a: "other", b: "other" } });
    expect(box(/^All agents/).hasAttribute("data-disabled")).toBe(true);
    expect(box(/^Alpha/).hasAttribute("data-disabled")).toBe(true);
    expect(box(/^Alpha/).getAttribute("aria-checked")).toBe("false");
    expect(screen.getAllByText("Gets notes from other")).toHaveLength(2);
    expect(box(/^Gamma/).getAttribute("aria-checked")).toBe("false");
  });

  it("shows an agent reached through another's folder as ticked and locked", () => {
    picker({ attachment: { enabled: true, agents: ["a"] } });
    expect(box(/^Beta/).getAttribute("aria-checked")).toBe("true");
    expect(box(/^Beta/).hasAttribute("data-disabled")).toBe(true);
    expect(screen.getByText("Through Alpha")).toBeTruthy();
  });

  it("turns Save into Detach once no agent is left", async () => {
    const { onSave } = picker({ attachment: { enabled: true, agents: ["c"] } });
    expect(button("Save")).toBeTruthy();
    fireEvent.click(box(/^Gamma/));
    fireEvent.click(button("Detach"));
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith([], {}));
  });

  it("cannot attach to no agent", () => {
    picker({ taken: { "*": "o", a: "o", b: "o", c: "o" } });
    expect(button("Attach").disabled).toBe(true);
  });

  it("attaches to a workspace, vendored", async () => {
    const { onSave } = picker();
    fireEvent.click(box(/^api/));
    fireEvent.click(screen.getByRole("button", { name: "Vendor" }));
    fireEvent.click(button("Attach"));
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith([], { api: "vendor" }));
  });

  it("locks a workspace another source provides", () => {
    picker({ wsTaken: { web: "other" } });
    expect(box(/^web/).hasAttribute("data-disabled")).toBe(true);
    expect(screen.getByText("Gets notes from other")).toBeTruthy();
  });

  it("detaches once no agent and no workspace is left", async () => {
    const { onSave } = picker({
      attachment: { enabled: true, agents: [], workspaces: { api: "link" } },
    });
    expect(button("Save")).toBeTruthy();
    fireEvent.click(box(/^api/));
    fireEvent.click(button("Detach"));
    await vi.waitFor(() => expect(onSave).toHaveBeenCalledWith([], {}));
  });
});
