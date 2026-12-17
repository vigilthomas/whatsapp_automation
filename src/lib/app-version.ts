// ============================================================
// Which build is this? (See `env` in next.config.ts.)
//
// APP_BUILD_ID is written into the code at build time, so a browser tab
// keeps the id of the build it loaded while GET /api/version answers with
// the id of the build now running. Different ids = the server was updated
// under an open tab (components/layout/update-notice.tsx).
// ============================================================

export const APP_BUILD_ID = process.env.APP_BUILD_ID || "dev";

/** Whether an /api/version answer names another build. Anything unreadable (proxy error page, half-started server) is "no". */
export function isOtherBuild(answer: unknown, mine: string = APP_BUILD_ID): boolean {
  const version = (answer as { version?: unknown } | null)?.version;
  return typeof version === "string" && version !== "" && version !== mine;
}
