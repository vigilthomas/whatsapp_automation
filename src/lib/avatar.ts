/** Avatar colour and initials for a person without a photo. Pure. */

const AVATAR_COLORS = ["#0E9F9A", "#3E6FB5", "#D98A3B", "#7A6FD9", "#C25573", "#2F8F6A"];

/** The same seed (an id) always gets the same colour. */
export function avatarColor(seed: string): string {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) | 0;
  return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
}

export function initialsOf(name: string): string {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w.charAt(0).toUpperCase())
      .join("") || "?"
  );
}
