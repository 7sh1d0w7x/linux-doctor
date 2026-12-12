# openSUSE Build Service (OBS)

OBS builds RPMs for **Fedora, RHEL/CentOS, openSUSE and others** from one spec
and hosts a repository users can add. It is the COPR alternative that does
**not** need a Fedora account.

## Live project

- Project: `home:7sh1d0w7x:linvisor` — repository `Fedora_42`
- Web: <https://build.opensuse.org/project/show/home:7sh1d0w7x:linvisor>
- Users install it with:
  ```bash
  sudo dnf config-manager --add-repo \
    https://download.opensuse.org/repositories/home:/7sh1d0w7x:/linvisor/Fedora_42/home:7sh1d0w7x:linvisor.repo
  sudo dnf install linvisor
  ```

## One-time setup (already done)

1. openSUSE account: <https://id.opensuse.org/>.
2. `osc` installed and logged in (credentials in `~/.config/osc/oscrc`).

## Publishing a new version

The source services were not available on this OBS instance, so the tarball is
uploaded by hand. `linvisor.spec` here is a copy of
[`../linvisor.spec`](../linvisor.spec) — re-copy it on a version bump.

```bash
osc checkout home:7sh1d0w7x:linvisor
cd home:7sh1d0w7x:linvisor/linvisor
cp <repo>/packaging/obs/linvisor.spec .
curl -sLO https://github.com/7sh1d0w7x/linvisor/releases/download/v<version>/linvisor-<version>.tgz
osc add linvisor.spec linvisor-<version>.tgz
osc commit -m "linvisor <version>"
osc results home:7sh1d0w7x:linvisor
```

Add a repository per distro in the project (Fedora 42 is enabled; add
RHEL/CentOS or openSUSE chroots in the web UI when needed — the package is
`noarch` and needs Node ≥ 20 at runtime).
