import { keys, queryClient } from "@/api/queries";
import type { Status, WorkspaceState } from "@/api/types";
import { launchIn } from "@/api/workspaces";
import { launchAgents } from "@/pages/workspaces-logic";
import { LaunchMenu } from "./launch-menu";
import { Button } from "./ui/button";

export const terminalOff = (status: Status | undefined) =>
  !!status && !status.services?.some((s) => s.name === "ttyd");

export function WorkspaceActions({
  id,
  state,
  status,
  openTerminal,
  inTerminal,
  onMenuChange,
}: {
  id: string;
  state: WorkspaceState | undefined;
  status: Status | undefined;
  openTerminal: () => void;
  inTerminal?: boolean;
  onMenuChange?: (open: boolean) => void;
}) {
  const missing = state?.exists === false && !state.unknown;
  if (!missing && terminalOff(status))
    return inTerminal ? null : (
      <Button
        size="sm"
        variant="outline"
        aria-label={`Enable Terminal for ${id}`}
        onClick={openTerminal}
      >
        Enable Terminal
      </Button>
    );
  const running = !missing && state?.session && !state.unknown;
  const text = running ? "New window" : "Launch";
  return (
    <>
      {running && !inTerminal ? (
        <Button
          size="sm"
          variant="outline"
          aria-label={`Resume ${id}`}
          onClick={() => {
            openTerminal();
            void queryClient.invalidateQueries({ queryKey: keys.workspaceStatus });
          }}
        >
          Resume
        </Button>
      ) : null}
      <LaunchMenu
        text={text}
        label={`${text} in ${id}`}
        agents={launchAgents(status?.packages ?? [])}
        disabled={missing || !status}
        onOpenChange={onMenuChange}
        onLaunch={(agent) => void launchIn(id, agent).then((ok) => ok && openTerminal())}
      />
    </>
  );
}
