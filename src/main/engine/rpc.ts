// JSON-RPC over stdio, one message per line: what the Codex app-server and ACP agents both speak.

import { AgentChild, str, type ChildOptions, type Incoming, type J, type ProcessEvent } from './claude'

/**
 * One agent CLI that talks JSON-RPC. `Ask` is what a driver keeps about a request of the agent's
 * that waits for the developer.
 */
export abstract class RpcChild<Ask extends { id: unknown }> extends AgentChild {
  private seq = 0
  /** Our requests without a response yet. */
  private calls = new Map<number, (result: J, error: string | null) => void>()
  /** The agent's requests the developer hasn't answered, by the id the engine knows them under. */
  protected asks = new Map<string, Ask>()
  protected turns = 0
  /** Tokens this process used. */
  protected tokens = { input: 0, output: 0 }

  /** `header` goes on every message: `{ jsonrpc: '2.0' }` for a server that insists on it. */
  constructor(program: string, args: string[], opts: ChildOptions, onEvent: (e: ProcessEvent) => void, private header: J = {}) {
    super(program, args, opts, onEvent)
  }

  protected abstract onRequest(id: unknown, method: string, params: J): void
  protected abstract onNotification(method: string, params: J): void

  protected write(v: J) {
    this.send(JSON.stringify({ ...this.header, ...v }))
  }

  protected call(method: string, params: J, done: (result: J, error: string | null) => void) {
    const id = ++this.seq
    this.calls.set(id, done)
    this.write({ method, id, params })
  }

  protected msg(msg: Incoming) {
    this.emit({ kind: 'message', msg })
  }

  /** Nothing can run: say so as a failed turn, which the engine reports and ends the session on. */
  protected fail(message: string) {
    this.msg({ kind: 'result', result: { subtype: 'failed', isError: true, result: message, totalCostUsd: 0, inputTokens: this.tokens.input, outputTokens: this.tokens.output, numTurns: Math.max(1, this.turns) } })
  }

  protected onLine(line: string) {
    let v: J
    try {
      v = JSON.parse(line) as J
    } catch {
      return this.emit({ kind: 'unparsed', line })
    }
    const params = (v.params ?? {}) as J
    if (typeof v.method === 'string') return v.id != null ? this.onRequest(v.id, v.method, params) : this.onNotification(v.method, params)
    const done = this.calls.get(v.id as number)
    if (!done) return
    this.calls.delete(v.id as number)
    done((v.result ?? {}) as J, v.error ? str((v.error as J).message) || 'The agent refused the request' : null)
  }

  /** Answers one of the agent's requests, once. */
  protected reply(requestId: string, body: (ask: Ask) => J) {
    const ask = this.asks.get(requestId)
    if (!ask) return
    this.asks.delete(requestId)
    this.write({ id: ask.id, ...body(ask) })
  }

  refuse(requestId: string, error: string) {
    this.reply(requestId, () => ({ error: { code: -32601, message: error } }))
  }

  closeStdin() {
    if (!this.stdinIsOpen) return
    super.closeStdin()
    // These servers exit at EOF; this is for one that doesn't.
    setTimeout(() => this.kill(), 5000).unref()
  }
}
