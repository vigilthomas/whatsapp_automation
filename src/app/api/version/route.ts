import { NextResponse } from 'next/server'
import { APP_BUILD_ID } from '@/lib/app-version'

/**
 * The build now running, for open tabs to compare with their own
 * (components/layout/update-notice.tsx). Public and skipped by the
 * middleware: every open tab asks once a minute, and the id says nothing
 * beyond when the app was built. `no-store` comes from next.config.ts.
 */
export const dynamic = 'force-dynamic'

export function GET() {
  return NextResponse.json({ version: APP_BUILD_ID })
}
