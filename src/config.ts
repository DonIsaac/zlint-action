import path from 'path'
import os from 'os'
import { randomUUID } from 'crypto'
import { promises as fs, constants } from 'fs'
import * as core from '@actions/core'
import * as tc from '@actions/tool-cache'

import { GitHubApi } from './github-api'
import { issueUrl } from './util'
import {
    sha256File,
    verifyAttestation,
    verifyPublishedDigest,
} from './verify'

type SemVer = `v${number}.${number}.${number}`
export type Version = 'latest' | SemVer
export interface Config {
    /** Path to zlint binary */
    binary: string
    /**
     * Only lint changed files when job is triggered by a pull request.
     */
    diffOnly: boolean
}

export async function getConfig(): Promise<Config> {
    core.startGroup('Configuring ZLint')
    try {
        let { binary, version: versionArg, diffOnly, token, verify } =
            getInput()
        if (binary) {
            core.info(`Using existing binary at '${binary}'`)
            binary = path.resolve(binary)
            await verifyExistingBinary(binary)
            core.info('Binary found')
            return { binary, diffOnly }
        }

        const version = verifyVersion(versionArg)
        return {
            binary: await downloadBinary(version, { token, verify }),
            diffOnly,
        }
    } finally {
        core.endGroup()
    }
}
const getInput = () => ({
    binary: core.getInput('binary'),
    version: core.getInput('version') || 'latest',
    diffOnly: isYes(core.getInput('diff-only')),
    token: core.getInput('github-token'),
    // fail closed: only an explicit "no" disables verification
    verify: !isNo(core.getInput('verify')),
})

const yes = new Set(['yes', 'y', 'true', '1'])
const isYes = (opt: string) => Boolean(opt) && yes.has(opt.toLowerCase())
const no = new Set(['no', 'n', 'false', '0'])
const isNo = (opt: string) => Boolean(opt) && no.has(opt.toLowerCase())

interface DownloadOptions {
    /** GitHub token used for API requests. May be empty. */
    token: string
    /** Verify the binary's digest and attestation before using it. */
    verify: boolean
}

export async function downloadBinary(
    version: Version,
    { token, verify }: DownloadOptions
): Promise<string> {
    const api = new GitHubApi(token)
    const assetName = getAssetName()

    // Resolve `latest` to a concrete tag so the binary, its published digest,
    // and its attestation all refer to the same release.
    const release = await api.getRelease(version)
    const tag = release.tag_name
    if (version === 'latest') core.info(`Latest ZLint release is ${tag}`)
    const asset = release.assets.find(a => a.name === assetName)
    if (!asset) {
        throw new ConfigError(
            `ZLint ${tag} does not have a '${assetName}' binary. Available binaries: ${release.assets.map(a => a.name).join(', ')}`
        )
    }

    const url = `https://github.com/DonIsaac/zlint/releases/download/${tag}/${assetName}?source=github-actions`
    core.info(`Downloading ZLint binary from ${url}`)
    // Keep the asset's file name (including `.exe` on Windows) so the binary
    // can be spawned directly.
    const tempDir = process.env.RUNNER_TEMP || os.tmpdir()
    const dest = path.join(tempDir, randomUUID(), assetName)
    const bin = await tc.downloadTool(url, dest)

    if (verify) {
        await verifyBinary(api, bin, tag, asset.name, asset.digest)
    } else {
        core.warning(
            'Skipping ZLint binary verification because `verify` is false.'
        )
    }

    await fs.chmod(bin, 0o755)
    return bin
}

async function verifyBinary(
    api: GitHubApi,
    bin: string,
    tag: string,
    assetName: string,
    publishedDigest: string | null
): Promise<void> {
    const digest = await sha256File(bin)
    core.info(`Downloaded ${assetName} has sha256:${digest}`)

    if (publishedDigest) {
        verifyPublishedDigest(digest, publishedDigest, assetName)
        core.info('sha256 matches the digest published on the GitHub release')
    } else {
        core.warning(
            `GitHub did not publish a digest for ${assetName} in ${tag}; relying on the artifact attestation alone.`
        )
    }

    const bundles = await api.getAttestations(`sha256:${digest}`)
    const tempDir = process.env.RUNNER_TEMP || os.tmpdir()
    const signer = await verifyAttestation({
        digest,
        tag,
        bundles,
        tuf: { cachePath: path.join(tempDir, 'zlint-action', 'sigstore-tuf') },
    })
    core.info(`Verified build provenance attestation signed by ${signer}`)
}

/** Name of the release asset for the current platform, e.g. `zlint-linux-x86_64`. */
export function getAssetName(): string {
    const { os, arch } = getOsAndArch()
    const ext = os === 'windows' ? '.exe' : ''
    return `zlint-${os}-${arch}${ext}`
}

function getOsAndArch() {
    const { platform, arch: cpuArch } = process

    let os: string
    switch (platform) {
        case 'win32':
            os = 'windows'
            break
        case 'darwin':
            os = 'macos'
            break
        case 'linux':
            os = 'linux'
            break
        default: {
            const url = issueUrl({
                title: `github actions: OS not supported (${platform}-${cpuArch})`,
            })
            core.setFailed(
                `ZLint does not currently support ${platform}. Please open an issue on github: ${url}`
            )
            process.exit(1)
        }
    }

    let arch: string
    switch (cpuArch) {
        // TODO: is 'arm' ok?
        case 'arm64':
            arch = 'aarch64'
            break
        case 'x64':
            arch = 'x86_64'
            break
        default: {
            const url = issueUrl({
                title: `github actions: CPU arch not supported (${platform}-${cpuArch})`,
            })
            core.setFailed(
                `ZLint does not currently support ${cpuArch}. Please open an issue on github: ${url}`
            )
            process.exit(1)
        }
    }

    return { os, arch }
}

const SEMVER_REGEX = /^v(\d+)\.(\d+)\.(\d+)$/
const isSemVer = (version: string): version is SemVer =>
    SEMVER_REGEX.test(version)
function verifyVersion(version: string): Version {
    core.info(`Verifying version: ${version}`)
    if (version === 'latest') return version

    // add leading `v` if missing
    const firstChar = version.charCodeAt(0)
    const startsWithNumber = firstChar >= 48 && firstChar <= 57
    if (!startsWithNumber) version = `v${version}`
    if (!isSemVer(version)) {
        throw new ConfigError(
            `Invalid version: ${version}. Please use 'v.major.minor.patch' or 'latest'.`
        )
    }

    return version
}

/**
 * Ensure a binary at `binaryPath` exists and is executable by the current user.
 * @param binaryPath Path to the binary to verify. May be relative to the cwd.
 */
async function verifyExistingBinary(binaryPath: string) {
    try {
        const perms = await fs.stat(binaryPath)
        if (!(perms.mode & constants.S_IXUSR)) {
            throw new ConfigError(
                `ZLint binary at '${binaryPath}' is not executable.`
            )
        }
    } catch (e) {
        if (e instanceof ConfigError) throw e

        const error = new ConfigError(
            `Could not find ZLint binary at '${binaryPath}'.`
        )
        error.cause = e
        throw error
    }
}

export class ConfigError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'ConfigError'
    }
}
