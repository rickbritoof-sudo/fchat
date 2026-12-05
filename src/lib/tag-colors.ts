// The palette of tag colors (same pastels as the status colors in DESIGN.md, always with dark text).
export const TAG_COLORS = ["blue", "green", "orange", "violet", "yellow", "red", "gray"] as const
export type TagColor = (typeof TAG_COLORS)[number]

export function isTagColor(v: unknown): v is TagColor {
  return typeof v === "string" && (TAG_COLORS as readonly string[]).includes(v)
}

/** Chip classes for a tag; a tag without color is gray. */
export const TAG_CHIP: Record<TagColor, string> = {
  blue: "bg-[#E6EBFE] text-[#1F34B0]",
  green: "bg-[#DDF3E8] text-[#0F5C38]",
  orange: "bg-[#FDE6DA] text-[#8A3410]",
  violet: "bg-[#EBE5FB] text-[#4A2C9E]",
  yellow: "bg-[#FBF0C4] text-[#6B5200]",
  red: "bg-[#FDE3E3] text-[#9B1C1C]",
  gray: "bg-muted text-muted-foreground",
}

export const TAG_DOT: Record<TagColor, string> = {
  blue: "bg-[#3D5BF5]",
  green: "bg-[#1F9D5C]",
  orange: "bg-[#F58A3C]",
  violet: "bg-[#7C5CE0]",
  yellow: "bg-[#E0B000]",
  red: "bg-[#D63030]",
  gray: "bg-[#9AA0AB]",
}

export function chipClass(color: string | null | undefined): string {
  return TAG_CHIP[isTagColor(color) ? color : "gray"]
}
