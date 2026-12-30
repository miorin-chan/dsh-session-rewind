import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-session-query'
import type {} from '@deepseek-ai/dsh-workspace'
import { registerFetchRoutes } from '@miorin/dsh-http-bridge/host'
import { acpOwnership } from '../lib/acp.js'
import { createRewindHostHandlers, FILE_PATH, PREPARE_PATH } from '../lib/rewind-host.js'

export const inject = ['connection', 'attachments', 'sessionQuery'] satisfies (keyof Context)[]
type PluginContext = Pick<Context, (typeof inject)[number] | 'effect' | 'get' | 'waterfall'>

/** Mount authenticated rewind preparation and file-read routes on the Host. */
export function apply(ctx: PluginContext): void {
  const lifetime = new AbortController()
  const { handlePrepare, handleFile } = createRewindHostHandlers({
    sessionQuery: ctx.sessionQuery,
    attachments: ctx.attachments,
    queryActivity: sessionId => ctx.waterfall('workspace/session-activity', { sessionId }, () => Promise.resolve([])),
    acpOwnership: sessionId => acpOwnership(ctx, sessionId),
    signal: lifetime.signal,
  })

  ctx.effect(() => {
    const offRoutes = registerFetchRoutes(ctx.connection, [
      {
        path: PREPARE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        handle: request => handlePrepare(request),
      },
      {
        path: FILE_PATH,
        methods: ['GET'],
        requestBody: 'buffered',
        handle: request => handleFile(request),
      },
    ], {
      signal: lifetime.signal,
      description: 'dsh-session-rewind: host rewind routes',
    })
    return () => {
      lifetime.abort()
      return offRoutes()
    }
  }, 'dsh-session-rewind: host rewind routes')
}
