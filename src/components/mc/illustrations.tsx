import { cn } from "@/lib/utils"

/**
 * Line illustrations for empty states: 3 px ink line, one accent color, pastel background.
 * They are decoration: the title and text next to them say everything, so they are hidden from screen readers.
 */
export type IllustrationName = "chat" | "flow" | "person"

const INK = "#0B1020"

function Chat() {
  return (
    <svg viewBox="0 0 240 160" aria-hidden className="h-full w-full">
      <g fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <path d="M58 28H150a22 22 0 0 1 22 22v32a22 22 0 0 1-22 22H104l-24 20v-20H58a22 22 0 0 1-22-22V50a22 22 0 0 1 22-22Z" fill="#fff" />
        <path d="M62 58h72M62 76h44" />
        <path d="M172 66h22c12 0 14 18 26 18" />
        <path d="M214 72v24M226 72v24" />
        <path d="M208 96h24" />
      </g>
      <circle cx="150" cy="76" r="8" fill="#3D5BF5" />
      <path d="M186 22l4 8M198 28l-3 8M176 30l-1 8" stroke="#F58A3C" strokeWidth="3" strokeLinecap="round" />
    </svg>
  )
}

function Flow() {
  return (
    <svg viewBox="0 0 240 160" aria-hidden className="h-full w-full">
      <g fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <rect x="16" y="56" width="52" height="40" rx="12" fill="#fff" />
        <rect x="94" y="20" width="52" height="40" rx="12" fill="#fff" />
        <rect x="94" y="100" width="52" height="40" rx="12" fill="#fff" />
        <rect x="172" y="56" width="52" height="40" rx="12" fill="#fff" />
        <path d="M68 76h12q8 0 8-8V50q0-10 6-10M146 40h12q14 0 14 24v4M146 120h12q14 0 14-24v-4M68 76h12q8 0 8 8v26q0 10 6 10" />
      </g>
      <circle cx="42" cy="76" r="7" fill="#3D5BF5" />
      <circle cx="198" cy="76" r="7" fill="#F58A3C" />
    </svg>
  )
}

function Person() {
  return (
    <svg viewBox="0 0 240 160" aria-hidden className="h-full w-full">
      <g fill="none" stroke={INK} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="96" cy="46" r="18" fill="#fff" />
        <path d="M78 40q8-16 28-10q10 4 10 14M92 48v2M104 48v2M94 58q4 3 8 0" />
        <path d="M76 138V92q0-18 20-18t20 18v46" />
        <path d="M116 108l40-6 8 30-52 6" fill="#fff" />
        <path d="M30 140h190" />
      </g>
      <circle cx="140" cy="116" r="6" fill="#3D5BF5" />
    </svg>
  )
}

const ART = { chat: Chat, flow: Flow, person: Person }
const BG = { chat: "bg-[#E6EBFE]", flow: "bg-[#DDF3E8]", person: "bg-[#FBF0C4]" }

export function Illustration({ name, className }: { name: IllustrationName; className?: string }) {
  const Art = ART[name]
  return (
    <div className={cn("h-36 w-full max-w-xs rounded-2xl p-3", BG[name], className)}>
      <Art />
    </div>
  )
}
