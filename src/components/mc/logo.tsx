import { cn } from "@/lib/utils"

/** Square icon: a chat bubble with a lightning bolt. Only for small spaces, like the browser tab. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden className={cn("size-8 shrink-0", className)}>
      <rect width="32" height="32" rx="9" fill="var(--tk-brand)" />
      <path
        d="M9 9.5h14a2.5 2.5 0 0 1 2.5 2.5v7.5A2.5 2.5 0 0 1 23 22h-7.2l-4.6 3.6c-.5.4-1.2 0-1.2-.6V22H9a2.5 2.5 0 0 1-2.5-2.5V12A2.5 2.5 0 0 1 9 9.5Z"
        fill="#fff"
      />
      <path d="M13.2 11.2v2.3M18.8 11.2v2.3" stroke="var(--tk-brand)" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M11.8 13.5h8.4v1.7a4.2 4.2 0 0 1-8.4 0v-1.7Z" fill="var(--tk-brand)" />
    </svg>
  )
}

/** Plugchat logo: the word Plugchat. */
export function Logo({ className, size = "md" }: { className?: string; size?: "sm" | "md" | "lg" }) {
  return (
    <span className={cn("inline-grid select-none justify-items-start leading-none", className)} aria-label="Plugchat">
      <span
        aria-hidden
        className={cn(
          "font-extrabold tracking-[-0.045em]",
          size === "sm" && "text-lg",
          size === "md" && "text-[1.375rem]",
          size === "lg" && "text-[2.25rem]",
        )}
      >
        Plug<span className="text-brand">chat</span>
      </span>
    </span>
  )
}
