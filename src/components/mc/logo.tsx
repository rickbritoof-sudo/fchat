import { useId } from "react"
import { cn } from "@/lib/utils"

/** Plugchat symbol: a "P" that is a chat bubble, with a plug at the bottom. Gradient fill. Ids are per-instance so several can sit on one page. */
export function LogoMark({ className }: { className?: string }) {
  const id = useId().replace(/:/g, "")
  return (
    <svg viewBox="0 0 120 120" aria-hidden className={cn("size-8 shrink-0", className)}>
      <defs>
        <linearGradient id={id} gradientUnits="userSpaceOnUse" x1="22" y1="104" x2="100" y2="14">
          <stop offset="0" stopColor="#1FC8E8" />
          <stop offset=".35" stopColor="#3D5BF5" />
          <stop offset=".68" stopColor="#D6307A" />
          <stop offset="1" stopColor="#F58A3C" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${id})`}
        fillRule="evenodd"
        d="M36 14H72A28 28 0 0 1 72 70H44V84Q44 88 40 88H28Q24 88 24 84V26Q24 14 36 14ZM54 32H72A10 10 0 0 1 72 52H55L48.5 57.5Q45 60 45 56V41Q45 32 54 32Z"
      />
      <path fill={`url(#${id})`} d="M25 86V99a3 3 0 0 0 6 0V86ZM37 86V99a3 3 0 0 0 6 0V86Z" />
    </svg>
  )
}

/** Plugchat logo: symbol + the word Plugchat. */
export function Logo({ className, size = "md" }: { className?: string; size?: "sm" | "md" | "lg" }) {
  return (
    <span className={cn("inline-flex select-none items-center gap-2 leading-none", className)} aria-label="Plugchat">
      <LogoMark className={cn(size === "sm" && "size-7", size === "md" && "size-8", size === "lg" && "size-12")} />
      <span
        aria-hidden
        className={cn(
          "font-extrabold tracking-[-0.045em] text-foreground",
          size === "sm" && "text-lg",
          size === "md" && "text-[1.375rem]",
          size === "lg" && "text-[2.25rem]",
        )}
      >
        Plugchat
      </span>
    </span>
  )
}
