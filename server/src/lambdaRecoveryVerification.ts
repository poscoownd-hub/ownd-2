// Temporary handler, packaged only for an explicit recovery drill.
import { verifyPostgresRecovery } from "./verifyPostgresRecovery.ts"
export async function handler(_event: unknown, context: { callbackWaitsForEmptyEventLoop: boolean }) {
  context.callbackWaitsForEmptyEventLoop = false
  return verifyPostgresRecovery()
}
