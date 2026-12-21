# zlint-action

Github Actions task for [ZLint](https://github.com/DonIsaac/zlint).

## Example

```yaml
# .github/workflows/zlint.yml
name: ZLint

on: [push, pull_request]

jobs:
  zlint:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: ZLint
        uses: DonIsaac/zlint-action@v1
        with:
          # When true (the default value), only files changed in a PR get
          # linted. Has no effect on pushes.
          # Non-zig files are ignored regardless of this setting.
          diff-only: true
```

## Inputs

| Input          | Default               | Description                                                                                                                         |
| -------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `version`      | `latest`              | ZLint version to download, e.g. `v0.10.0`.                                                                                          |
| `binary`       |                       | Path to an existing ZLint binary. Skips downloading (and verification).                                                             |
| `diff-only`    | `true`                | When triggered by a `pull_request`, only lint changed files.                                                                        |
| `github-token` | `${{ github.token }}` | Token used to look up releases and attestations via the GitHub API. Only needs read access to public repositories.                  |
| `verify`       | `true`                | Verify the downloaded binary before running it (see below). Set to `false` to skip verification (not recommended).                  |

## Binary verification

When `verify` is enabled (the default), the action refuses to run a downloaded
ZLint binary unless:

1. its sha256 matches the digest GitHub recorded for the release asset, and
2. it has a [GitHub artifact attestation](https://docs.github.com/en/actions/security-for-github-actions/using-artifact-attestations)
   (SLSA build provenance) for that sha256, signed via Sigstore by
   `DonIsaac/zlint`'s `.github/workflows/release.yaml` workflow for the
   requested release tag.

This is equivalent to running:

```sh
gh attestation verify zlint-linux-x86_64 \
  --repo DonIsaac/zlint \
  --signer-workflow DonIsaac/zlint/.github/workflows/release.yaml \
  --source-ref refs/tags/v0.10.0
```

but does not require the `gh` CLI to be installed on the runner.
