import { createFileRoute, Navigate } from "@tanstack/react-router";
import { SUBAGENTS } from "@/pages/section-logic";
import { SourcePage } from "@/pages/source";

export const Route = createFileRoute("/subagents/$id")({
  validateSearch: (search: Record<string, unknown>): { q?: string } =>
    typeof search.q === "string" && search.q ? { q: search.q.slice(0, 64) } : {},
  component: SubagentSourceRoute,
});

function SubagentSourceRoute() {
  const { id } = Route.useParams();
  const { q } = Route.useSearch();
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) return <Navigate to="/subagents" replace />;
  return <SourcePage key={id} sec={SUBAGENTS} id={id} query={q} />;
}
