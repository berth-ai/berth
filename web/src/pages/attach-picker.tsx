import { useState } from "react";
import type { AgentPackage, Attachment, SkillMode } from "@/api/types";
import { BusyButton } from "@/components/busy-button";
import { Segmented } from "@/components/segmented";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { WorkspaceChecklist } from "@/components/workspace-checklist";
import { InlineAlert } from "@/components/inline-alert";
import { cn } from "@/lib/utils";
import { MODE_LABELS, workspacesOf } from "./attachments-logic";
import { type Reach, type Section, SKILLS } from "./section-logic";
import { viaNotes } from "./skills-logic";
import { agentsOf, pickAgent } from "./sources-logic";

/** AttachPicker chooses who gets one skill, or subagent definition, of a
 * source (DESIGN.md §4).
 * A new attachment starts with no agent and no workspace ticked. "All
 * agents, including ones added later" is null; unticking it lists
 * today's agents. An agent another source already gives the skill to is
 * locked with that source's name; one that sees the skill through another
 * agent's folder shows ticked and locked. Saving no agent and no
 * workspace detaches. Workspaces get the skill linked (hidden from git) or
 * vendored (copied in). A definition that sets risky keys is attached only
 * once the user ticks that they trust them. */
export function AttachPicker({
  sec = SKILLS,
  name,
  source,
  attachment,
  agents,
  unsupported,
  risky = [],
  taken,
  workspaces,
  wsTaken,
  onSave,
  onClose,
}: {
  sec?: Section;
  name: string;
  source: string;
  attachment: Attachment | null;
  agents: AgentPackage[];
  /** unsupported is the agents that can't take it, each with why. */
  unsupported: Reach["unsupported"];
  /** risky is the definition's keys that run code or widen permissions. */
  risky?: string[];
  taken: Record<string, string>;
  workspaces: string[];
  wsTaken: Record<string, string>;
  onSave: (agents: string[] | null, workspaces: Record<string, SkillMode>) => Promise<boolean>;
  onClose: () => void;
}) {
  const all = agents.map((a) => a.package);
  const blocked = Object.keys(taken).length > 0;
  const [value, setValue] = useState<string[] | null>(() =>
    attachment ? agentsOf(attachment) : [],
  );
  const [busy, setBusy] = useState(false);
  const [trusted, setTrusted] = useState(attachment !== null);
  const [ws, setWs] = useState<Record<string, SkillMode>>(() => ({ ...workspacesOf(attachment) }));
  const ticked = new Set(value ?? all);
  const through = viaNotes(value, agents);
  const none = value !== null && value.length === 0 && Object.keys(ws).length === 0;
  const verb = attachment ? (none ? "Detach" : "Save") : "Attach";

  const save = async () => {
    setBusy(true);
    const ok = await onSave(value, ws);
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => (open || busy ? undefined : onClose())}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{attachment ? `Who gets ${name}` : `Attach ${name}`}</DialogTitle>
        </DialogHeader>
        <p className="text-xs text-fg-muted">
          From <span className="font-mono">{source}</span>. Each agent loads it from its{" "}
          {sec.folder}; a workspace gets it in its agents' project folders.
        </p>
        {risky.length && !attachment ? (
          <>
            <InlineAlert tone="warn">
              {name} sets <span className="font-mono">{risky.join(", ")}</span>, which can run code
              or let the agent do more without asking.
            </InlineAlert>
            <Label className="flex items-center gap-2 leading-[inherit] font-normal">
              <Checkbox
                checked={trusted}
                disabled={busy}
                onCheckedChange={(on) => setTrusted(on)}
              />
              I trust these keys from {source}
            </Label>
          </>
        ) : null}
        <fieldset className="flex flex-col gap-2" disabled={busy}>
          <legend className="mb-1 font-medium">Agents</legend>
          <Label className="flex flex-wrap items-center gap-2 leading-[inherit] font-normal">
            <Checkbox
              checked={value === null}
              disabled={busy || blocked}
              onCheckedChange={(on) => setValue(on ? null : all)}
            />
            All agents, including ones added later
            {blocked ? (
              <span className="text-xs text-fg-muted">
                Another source gives {name} to some agents
              </span>
            ) : null}
          </Label>
          {agents.map((a) => {
            const other = taken[a.package];
            const note = other ? `Gets ${name} from ${other}` : through[a.package];
            const on = !other && (ticked.has(a.package) || Boolean(through[a.package]));
            return (
              <Label
                key={a.package}
                className={cn(
                  "flex flex-wrap items-center gap-2 leading-[inherit] font-normal",
                  other && "text-fg-muted",
                )}
              >
                <Checkbox
                  checked={on}
                  disabled={busy || Boolean(note)}
                  onCheckedChange={(c) => setValue(pickAgent(value, all, a.package, c))}
                />
                {a.name}
                {note ? <span className="text-xs text-fg-muted">{note}</span> : null}
              </Label>
            );
          })}
          {unsupported.map(({ agent: a, note }) => (
            <Label
              key={a.package}
              className="flex items-center gap-2 leading-[inherit] font-normal text-fg-muted"
            >
              <Checkbox checked={false} disabled />
              {a.name}
              <span className="text-xs">{note}</span>
            </Label>
          ))}
        </fieldset>
        <WorkspaceChecklist
          workspaces={workspaces}
          checked={Object.keys(ws)}
          taken={wsTaken}
          takenText={(other) => `Gets ${name} from ${other}`}
          disabled={busy}
          onToggle={(id, on) =>
            setWs((cur) => {
              const next = { ...cur };
              if (on) next[id] = "link";
              else delete next[id];
              return next;
            })
          }
          extra={(id) => (
            <Segmented
              size="sm"
              label={`How ${id} gets ${name}`}
              value={ws[id] ?? "link"}
              onChange={(m) => setWs((cur) => ({ ...cur, [id]: m }))}
              options={(["link", "vendor"] as const).map((m) => ({
                value: m,
                label: MODE_LABELS[m],
              }))}
              className="w-36"
            />
          )}
          note={modeNote(sec)}
        />
        {!attachment && none ? (
          <p className="text-xs text-fg-muted">Tick the agents or workspaces that get {name}.</p>
        ) : null}
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <BusyButton
            busy={busy}
            busyLabel={`${verb === "Attach" ? "Attaching" : verb === "Save" ? "Saving" : "Detaching"}…`}
            disabled={!attachment && (none || (risky.length > 0 && !trusted))}
            onClick={() => void save()}
          >
            {verb}
          </BusyButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** modeNote explains Link and Vendor for a section. */
export const modeNote = (sec: Section) =>
  sec.key === "skills"
    ? "Link keeps the skill in Berth's store and hides the link from git; it works only inside the container. Vendor copies the files into the repository for you to commit."
    : "Link keeps the definition in Berth's store and hides the link from git; it works only inside the container. Vendor copies the file into each agent's project folder for you to commit.";
