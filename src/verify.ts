import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { bundleFromJSON, type SerializedBundle } from '@sigstore/bundle'
import { getTrustedRoot, type TUFOptions } from '@sigstore/tuf'
import {
    Verifier,
    toSignedEntity,
    toTrustMaterial,
    type TrustMaterial,
    type VerificationPolicy,
} from '@sigstore/verify'

import { ZLINT_REPO } from './github-api'

/** OIDC issuer for GitHub Actions workflow identities. */
const GITHUB_ACTIONS_ISSUER = 'https://token.actions.githubusercontent.com'
/** Workflow in DonIsaac/zlint that builds and attests release binaries. */
const RELEASE_WORKFLOW = '.github/workflows/release.yaml'
/**
 * Numeric repository ID of DonIsaac/zlint. Pinning this (in addition to the
 * repo name in the certificate SAN) means a deleted-and-recreated repository
 * with the same name could not produce valid attestations.
 */
const ZLINT_REPO_ID = '881112315'
/** Fulcio certificate extension: Source Repository Identifier. */
const OID_SOURCE_REPOSITORY_IDENTIFIER = [1, 3, 6, 1, 4, 1, 57264, 1, 15]

const IN_TOTO_PAYLOAD_TYPE = 'application/vnd.in-toto+json'
const IN_TOTO_STATEMENT_V1 = 'https://in-toto.io/Statement/v1'
const SLSA_PROVENANCE_V1 = 'https://slsa.dev/provenance/v1'

export class VerificationError extends Error {
    constructor(message: string) {
        super(message)
        this.name = 'VerificationError'
    }
}

/** Compute the hex-encoded sha256 digest of a file. */
export async function sha256File(file: string): Promise<string> {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk)
    return hash.digest('hex')
}

/**
 * Check a binary's sha256 against the digest GitHub recorded for the release
 * asset when it was uploaded.
 *
 * @param actual hex-encoded sha256 of the downloaded file
 * @param published the asset's `digest` field from the releases API (`sha256:<hex>`)
 */
export function verifyPublishedDigest(
    actual: string,
    published: string,
    assetName: string
): void {
    const [algo, expected] = published.split(':', 2)
    if (algo !== 'sha256' || !expected) {
        throw new VerificationError(
            `Release asset '${assetName}' has an unsupported digest '${published}'.`
        )
    }
    if (expected.toLowerCase() !== actual.toLowerCase()) {
        throw new VerificationError(
            `sha256 mismatch for '${assetName}': GitHub reports sha256:${expected}, but the downloaded file is sha256:${actual}. The download may be corrupted or tampered with.`
        )
    }
}

/** The certificate identity that must have signed a ZLint release attestation. */
export function signerPolicy(tag: string): VerificationPolicy {
    const san = `https://github.com/${ZLINT_REPO}/${RELEASE_WORKFLOW}@refs/tags/${tag}`
    return {
        subjectAlternativeName: new RegExp(`^${escapeRegExp(san)}$`),
        extensions: { issuer: GITHUB_ACTIONS_ISSUER },
        oids: [
            {
                oid: { id: OID_SOURCE_REPOSITORY_IDENTIFIER },
                value: Buffer.from(ZLINT_REPO_ID),
            },
        ],
    }
}

export interface AttestationOptions {
    /** hex-encoded sha256 of the binary */
    digest: string
    /** Release tag the binary came from, e.g. `v0.10.0` */
    tag: string
    /** Sigstore bundles from the GitHub attestations API */
    bundles: unknown[]
    /** Pre-fetched trust material. Fetched from Sigstore's TUF repository if omitted. */
    trustMaterial?: TrustMaterial
    tuf?: TUFOptions
}

/**
 * Verify that at least one attestation bundle is a valid Sigstore-signed SLSA
 * provenance statement for `digest`, signed by DonIsaac/zlint's release
 * workflow for `tag`.
 *
 * @returns the verified certificate SAN
 */
export async function verifyAttestation(
    opts: AttestationOptions
): Promise<string> {
    const { digest, tag, bundles } = opts
    if (bundles.length === 0) {
        throw new VerificationError(
            `No GitHub artifact attestations found for sha256:${digest} in ${ZLINT_REPO}. Refusing to run an unverified binary.`
        )
    }

    const trustMaterial =
        opts.trustMaterial ??
        toTrustMaterial(await getTrustedRoot(opts.tuf ?? {}))
    const verifier = new Verifier(trustMaterial)
    const policy = signerPolicy(tag)

    const failures: string[] = []
    for (const [i, raw] of bundles.entries()) {
        try {
            return verifyOne(verifier, policy, raw, digest)
        } catch (e) {
            failures.push(
                `  attestation ${i + 1}: ${e instanceof Error ? e.message : String(e)}`
            )
        }
    }
    throw new VerificationError(
        `None of the ${bundles.length} attestation(s) for sha256:${digest} could be verified as coming from ${ZLINT_REPO}'s release workflow for ${tag}:\n${failures.join('\n')}`
    )
}

function verifyOne(
    verifier: Verifier,
    policy: VerificationPolicy,
    raw: unknown,
    digest: string
): string {
    const bundle = bundleFromJSON(raw as SerializedBundle)
    if (bundle.content.$case !== 'dsseEnvelope') {
        throw new VerificationError('bundle does not contain a DSSE envelope')
    }

    // Checks the signature, certificate chain to Fulcio, transparency log
    // inclusion, timestamps, and the signer identity policy.
    const signer = verifier.verify(toSignedEntity(bundle), policy)

    // The signature covers the in-toto statement; make sure that statement is
    // actually about this binary.
    const envelope = bundle.content.dsseEnvelope
    if (envelope.payloadType !== IN_TOTO_PAYLOAD_TYPE) {
        throw new VerificationError(
            `unexpected payload type '${envelope.payloadType}'`
        )
    }
    const statement = JSON.parse(envelope.payload.toString('utf8')) as {
        _type?: string
        predicateType?: string
        subject?: Array<{ name?: string; digest?: Record<string, string> }>
    }
    if (statement._type !== IN_TOTO_STATEMENT_V1) {
        throw new VerificationError(
            `unexpected statement type '${statement._type}'`
        )
    }
    if (statement.predicateType !== SLSA_PROVENANCE_V1) {
        throw new VerificationError(
            `unexpected predicate type '${statement.predicateType}'`
        )
    }
    const matches = statement.subject?.some(
        s => s.digest?.sha256?.toLowerCase() === digest.toLowerCase()
    )
    if (!matches) {
        throw new VerificationError(
            `attestation subject does not include sha256:${digest}`
        )
    }

    return signer.identity?.subjectAlternativeName ?? '<unknown signer>'
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
