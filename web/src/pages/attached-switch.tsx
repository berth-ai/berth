import { useState } from "react";
import type { Attachment } from "@/api/types";
import { OnOffSwitch } from "@/components/on-off-switch";
import { type Section, SKILLS } from "./section-logic";
import { enabledPatch, inSection } from "./sources-logic";

/** AttachedSwitch turns one attachment on or off, saving at once. */
export function AttachedSwitch({
  sec = SKILLS,
  id,
  name,
  attachment,
  onApply,
}: {
  sec?: Section;
  id: string;
  name: string;
  attachment: Attachment;
  onApply: (patch: object, done: string) => Promise<unknown>;
}) {
  const [pending, setPending] = useState<boolean | null>(null);
  const toggle = async (on: boolean) => {
    setPending(on);
    await onApply(
      inSection(sec, enabledPatch(id, name, on)),
      `${name}${on ? " is on." : " is off."}`,
    );
    setPending(null);
  };
  return (
    <OnOffSwitch
      checked={pending ?? attachment.enabled}
      disabled={pending !== null}
      label={`${attachment.enabled ? "Turn off" : "Turn on"} ${name}`}
      onCheckedChange={(on) => void toggle(on)}
    />
  );
}
