// Simple channel icons: lucide does not ship brand logos.

export function InstagramGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className={className} aria-hidden>
      <rect x="3" y="3" width="18" height="18" rx="5" />
      <circle cx="12" cy="12" r="4" />
      <circle cx="17.5" cy="6.5" r="0.6" fill="currentColor" stroke="none" />
    </svg>
  )
}

export function TikTokGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M14 3v11.5a3.5 3.5 0 1 1-3.5-3.5" />
      <path d="M14 3c.4 2.6 2.2 4.4 5 4.6" />
    </svg>
  )
}

export function FacebookGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M13.5 21v-7.5h2.6l.4-3h-3V8.6c0-.9.3-1.5 1.6-1.5h1.6V4.4c-.3 0-1.2-.1-2.3-.1-2.3 0-3.9 1.4-3.9 4v2.2H8v3h2.5V21h3z" />
    </svg>
  )
}

export function WhatsAppGlyph({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden>
      <path d="M3 21l1.6-4.7A8.5 8.5 0 1 1 8 19.6L3 21z" />
      <path d="M9 9.5c.3 2 2.5 4.2 4.5 4.5l1.2-1.2-1.8-1-.8.6c-.7-.3-1.4-1-1.7-1.7l.6-.8-1-1.8L9 9.5z" fill="currentColor" stroke="none" />
    </svg>
  )
}

/** Small square with the channel icon and its color, for the channel cards. */
export function ChannelBadge({ channel, className }: { channel: "instagram" | "facebook" | "tiktok" | "whatsapp"; className?: string }) {
  const Icon = channel === "instagram" ? InstagramGlyph : channel === "facebook" ? FacebookGlyph : channel === "whatsapp" ? WhatsAppGlyph : TikTokGlyph
  return (
    <span
      className={
        "grid size-8 shrink-0 place-items-center rounded-sm text-white " +
        (channel === "instagram"
          ? "bg-[linear-gradient(135deg,#f9a03f,#e1306c_55%,#8a3ab9)]"
          : channel === "facebook"
            ? "bg-[#1877f2]"
            : channel === "whatsapp"
              ? "bg-[#25d366]"
              : "bg-[#111]") +
        (className ? ` ${className}` : "")
      }
    >
      <Icon className="size-4" />
    </span>
  )
}
