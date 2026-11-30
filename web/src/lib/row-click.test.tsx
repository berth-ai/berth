import { fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { describe, expect, it, vi } from "vitest";
import { rowClick } from "./row-click";

function Row({ go, portal }: { go: () => void; portal?: boolean }) {
  return (
    <div data-testid="row" onClick={rowClick(go)}>
      <span>Name</span>
      <button type="button">Action</button>
      <a href="#x">Link</a>
      <span role="switch" aria-checked="false">
        Toggle
      </span>
      {portal ? createPortal(<p>In a dialog</p>, document.body) : null}
    </div>
  );
}

describe("rowClick", () => {
  it("runs on a click on the row's plain content", () => {
    const go = vi.fn();
    render(<Row go={go} />);
    fireEvent.click(screen.getByText("Name"));
    expect(go).toHaveBeenCalledOnce();
  });

  it("leaves buttons, links and switches their own clicks", () => {
    const go = vi.fn();
    render(<Row go={go} />);
    fireEvent.click(screen.getByText("Action"));
    fireEvent.click(screen.getByText("Link"));
    fireEvent.click(screen.getByText("Toggle"));
    expect(go).not.toHaveBeenCalled();
  });

  it("ignores clicks that bubble from a portal", () => {
    const go = vi.fn();
    render(<Row go={go} portal />);
    fireEvent.click(screen.getByText("In a dialog"));
    expect(go).not.toHaveBeenCalled();
  });
});
