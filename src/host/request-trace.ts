/**
 * Layer 3 — Pure In-Memory Request Trace Ring Buffer (ZERO disk writes).
 *
 * Captures the most recent outgoing LLM requests per Tavern session so the
 * Request Inspector UI can display exact rewritten messages, token breakdown,
 * stripped CoT/context counts, and active SPreset/ChatSquash modes without ever
 * touching DSH session logs or disk storage.
 */

import type { RequestTraceEntry, StreamDiagnostic } from '../core/index'

const MAX_TRACES_PER_SESSION = 12
const MAX_DIAGNOSTICS_PER_SESSION = 12
const MAX_TRACKED_SESSIONS = 24

export class RequestTraceStore {
  private readonly bySession = new Map<string, RequestTraceEntry[]>()
  private readonly diagHistoryBySession = new Map<string, StreamDiagnostic[]>()
  private readonly activeDiagBySession = new Map<string, StreamDiagnostic | null>()

  record(entry: RequestTraceEntry): void {
    if (!entry.sessionId) return
    const existing = this.bySession.get(entry.sessionId)
    if (existing) {
      // Refresh LRU insertion order
      this.bySession.delete(entry.sessionId)
      existing.unshift(entry)
      if (existing.length > MAX_TRACES_PER_SESSION) {
        existing.length = MAX_TRACES_PER_SESSION
      }
      this.bySession.set(entry.sessionId, existing)
    } else {
      if (this.bySession.size >= MAX_TRACKED_SESSIONS) {
        const oldestKey = this.bySession.keys().next().value
        if (typeof oldestKey === 'string') {
          this.bySession.delete(oldestKey)
        }
      }
      this.bySession.set(entry.sessionId, [entry])
    }
  }

  recordDiagnostic(diag: StreamDiagnostic): void {
    if (!diag.sessionId) return
    const existing = this.diagHistoryBySession.get(diag.sessionId)
    if (existing) {
      this.diagHistoryBySession.delete(diag.sessionId)
      existing.unshift(diag)
      if (existing.length > MAX_DIAGNOSTICS_PER_SESSION) {
        existing.length = MAX_DIAGNOSTICS_PER_SESSION
      }
      this.diagHistoryBySession.set(diag.sessionId, existing)
    } else {
      if (this.diagHistoryBySession.size >= MAX_TRACKED_SESSIONS) {
        const oldestKey = this.diagHistoryBySession.keys().next().value
        if (typeof oldestKey === 'string') {
          this.diagHistoryBySession.delete(oldestKey)
          this.activeDiagBySession.delete(oldestKey)
        }
      }
      this.diagHistoryBySession.set(diag.sessionId, [diag])
    }
    this.activeDiagBySession.set(diag.sessionId, diag.isAbnormal ? diag : null)
  }

  getActiveDiagnostic(sessionId: string): StreamDiagnostic | null {
    return this.activeDiagBySession.get(sessionId) ?? null
  }

  getLatestDiagnostic(sessionId: string): StreamDiagnostic | null {
    const list = this.diagHistoryBySession.get(sessionId)
    return list && list.length > 0 ? list[0] ?? null : null
  }

  listDiagnostics(sessionId: string): StreamDiagnostic[] {
    return [...(this.diagHistoryBySession.get(sessionId) ?? [])]
  }

  dismissDiagnostic(sessionId: string, diagId?: string): void {
    const current = this.activeDiagBySession.get(sessionId)
    if (!current) return
    if (!diagId || current.id === diagId) {
      this.activeDiagBySession.set(sessionId, null)
    }
  }

  list(sessionId: string): RequestTraceEntry[] {
    return [...(this.bySession.get(sessionId) ?? [])]
  }

  clear(sessionId: string): void {
    this.bySession.delete(sessionId)
    this.diagHistoryBySession.delete(sessionId)
    this.activeDiagBySession.delete(sessionId)
  }

  clearAll(): void {
    this.bySession.clear()
    this.diagHistoryBySession.clear()
    this.activeDiagBySession.clear()
  }
}
