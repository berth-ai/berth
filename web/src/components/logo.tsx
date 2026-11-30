import { cn } from "@/lib/utils";

/** LogoMark is Berth's mark (DESIGN.md §1): a sage tile holding a dock, an
 * open-topped U, with a vessel moored inside it. */
export function LogoMark({ large, className }: { large?: boolean; className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={cn("flex-none", large ? "size-7" : "size-6", className)}
    >
      <rect width="24" height="24" rx="7" className="fill-primary" />
      <path
        d="M6.5 7.5v5.25A4.25 4.25 0 0 0 10.75 17h2.5a4.25 4.25 0 0 0 4.25-4.25V7.5"
        fill="none"
        strokeWidth="2.25"
        strokeLinecap="round"
        className="stroke-primary-foreground"
      />
      <path d="M9.75 10.5h4.5l-.9 2.75h-2.7z" className="fill-primary-foreground" />
    </svg>
  );
}
