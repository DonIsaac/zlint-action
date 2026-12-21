/**
 * Shared module mocks for `@actions/*` and `node:child_process`.
 *
 * `mock.module` is process-wide in `bun test`, so every test file imports this
 * module (before importing anything from `src/`) instead of registering its
 * own mocks. Call `resetMocks()` in a `beforeEach` hook.
 */
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { mock } from 'bun:test'

/** Action inputs returned by the mocked `core.getInput`. */
export const inputs: Record<string, string> = {}

export const core = {
    getInput: mock((name: string) => inputs[name] ?? ''),
    info: mock((_message: string) => {}),
    debug: mock((_message: string) => {}),
    error: mock((_message: string | Error) => {}),
    setFailed: mock((_message: string | Error) => {}),
    startGroup: mock((_name: string) => {}),
    endGroup: mock(() => {}),
}
mock.module('@actions/core', () => core)

export const context: {
    eventName: string
    payload: { pull_request?: { base: { ref: string } } }
} = { eventName: 'push', payload: {} }
mock.module('@actions/github', () => ({ context }))

export const exec = mock(
    async (_cmd: string, _args?: string[]): Promise<number> => 0
)
mock.module('@actions/exec', () => ({ exec }))

export const tc = {
    downloadTool: mock(async (_url: string): Promise<string> => {
        throw new Error('downloadTool not stubbed')
    }),
}
mock.module('@actions/tool-cache', () => tc)

export class FakeChild extends EventEmitter {
    stdout = new PassThrough()
    kill = mock(() => true)
    constructor(
        readonly command: string,
        readonly args: string[],
        readonly options: Record<string, unknown>
    ) {
        super()
    }
}

/** How spawned processes should behave. Applies to every spawned process. */
export const spawnBehavior: {
    exitCode: number | null
    error?: Error
} = { exitCode: 0 }

export const spawned: FakeChild[] = []
export const spawn = mock(
    (command: string, args: string[], options: Record<string, unknown>) => {
        const child = new FakeChild(command, args, options)
        spawned.push(child)
        setTimeout(() => {
            if (spawnBehavior.error) child.emit('error', spawnBehavior.error)
            else child.emit('exit', spawnBehavior.exitCode, null)
        }, 0)
        return child
    }
)
mock.module('node:child_process', () => ({ spawn }))

export function resetMocks() {
    for (const key of Object.keys(inputs)) delete inputs[key]
    for (const fn of Object.values(core)) fn.mockClear()
    context.eventName = 'push'
    context.payload = {}
    exec.mockClear()
    exec.mockImplementation(async () => 0)
    tc.downloadTool.mockReset()
    tc.downloadTool.mockImplementation(async () => {
        throw new Error('downloadTool not stubbed')
    })
    spawn.mockClear()
    spawned.length = 0
    spawnBehavior.exitCode = 0
    spawnBehavior.error = undefined
}
