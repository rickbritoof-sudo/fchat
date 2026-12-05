import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar"
import { FacebookGlyph, InstagramGlyph, WhatsAppGlyph } from "@/components/mc/channel-icons"
import { cn } from "@/lib/utils"

export type AvatarChannel = "instagram" | "facebook" | "whatsapp"

/** Up to two initials of the name (or @username), uppercase. "?" when there is nothing. */
export function initialsOf(label: string | null | undefined): string {
  const words = (label ?? "").replace(/^@/, "").replace(/[._-]+/g, " ").trim().split(/\s+/).filter(Boolean)
  if (!words.length) return "?"
  const first = words[0][0] ?? ""
  const last = words.length > 1 ? (words[words.length - 1][0] ?? "") : ""
  return (first + last).toUpperCase() || "?"
}

/** A stable pastel for the initials, so the same person always has the same color. */
const FALLBACKS = ["bg-[#E6EBFE] text-[#1F34B0]", "bg-[#DDF3E8] text-[#0F5C38]", "bg-[#FDE6DA] text-[#8A3410]", "bg-[#EBE5FB] text-[#4A2C9E]", "bg-[#FBF0C4] text-[#6B5200]"]
export function fallbackTone(seed: string): string {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  return FALLBACKS[h % FALLBACKS.length]
}

const BADGE: Record<AvatarChannel, { bg: string; Icon: typeof InstagramGlyph }> = {
  instagram: { bg: "bg-[#e1306c]", Icon: InstagramGlyph },
  facebook: { bg: "bg-[#1877f2]", Icon: FacebookGlyph },
  whatsapp: { bg: "bg-[#25d366]", Icon: WhatsAppGlyph },
}

/**
 * The one way to draw a contact: profile photo when there is one, otherwise colored initials,
 * with a small badge for the channel. Instagram photo links expire, so the initials are a real
 * fallback (the image simply fails to load), not only for contacts without a photo.
 */
export function ContactAvatar({
  name,
  src,
  channel,
  size = "default",
  className,
}: {
  name: string | null | undefined
  src?: string | null
  channel?: AvatarChannel | null
  size?: "default" | "sm" | "lg"
  className?: string
}) {
  const badge = channel ? BADGE[channel] : null
  return (
    <span className={cn("relative inline-flex shrink-0", className)}>
      <Avatar size={size}>
        {src && <AvatarImage src={src} alt="" referrerPolicy="no-referrer" />}
        <AvatarFallback className={cn("font-semibold", fallbackTone(name ?? "?"))}>{initialsOf(name)}</AvatarFallback>
      </Avatar>
      {badge && (
        <span className={cn("absolute -right-0.5 -bottom-0.5 grid size-4 place-items-center rounded-full text-white ring-2 ring-card", badge.bg)}>
          <badge.Icon className="size-2.5" />
        </span>
      )}
    </span>
  )
}
