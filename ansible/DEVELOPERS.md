# Deploying a development version with Ansible

This page explains how to provision a test machine with RoomCurve code from
your checkout or from a branch/commit in a git repository.

Run Ansible from the repository root with `uvx` pinned to Ansible Core 2.19 or
newer:

```bash
uvx --from 'ansible-core>=2.19' ansible-playbook \
  -i ansible/inventory/hosts.ini \
  ansible/site.yml
```

Create `ansible/inventory/hosts.ini` from
`ansible/inventory/hosts.ini.example` and adjust the host/user for the test
machine.

## Local checkout mode (including uncommitted changes)

`roomcurve_source_mode: local` is the default. Ansible copies the local
checkout containing `ansible/` to the target:

- `app/` goes to `/opt/roomcurve/app/`
- `server/headless.js` goes to `/opt/roomcurve/server/headless.js`
- `package.json`, `LICENSE.txt` and `THIRD-PARTY.txt` are copied as well

Because the files are copied from the working tree, this mode includes
uncommitted edits. It is the usual choice while developing and testing:

```bash
uvx --from 'ansible-core>=2.19' ansible-playbook \
  -i ansible/inventory/hosts.ini \
  ansible/site.yml \
  -e roomcurve_source_mode=local
```

When the runtime files change, the role notifies the
`Restart RoomCurve Server` handler and restarts the user service.

## Release/git mode (pushed branch, tag or commit)

`roomcurve_source_mode: release` fetches a git ref on the **target**, copies
the runtime files from that checkout, and restarts RoomCurve Server. The
default repository is the upstream project; to test a branch or commit on
upstream (or replace the URL with your own fork):

```bash
uvx --from 'ansible-core>=2.19' ansible-playbook \
  -i ansible/inventory/hosts.ini \
  ansible/site.yml \
  -e roomcurve_source_mode=release \
  -e roomcurve_repo=https://github.com/orlandinialle12/RoomCurve.git \
  -e roomcurve_version=<branch-name>
```

To pin an exact commit or tag instead of a moving branch:

```bash
uvx --from 'ansible-core>=2.19' ansible-playbook \
  -i ansible/inventory/hosts.ini \
  ansible/site.yml \
  -e roomcurve_source_mode=release \
  -e roomcurve_repo=https://github.com/orlandinialle12/RoomCurve.git \
  -e roomcurve_version=<full-commit-hash-or-tag>
```

Notes:

- `roomcurve_version` is passed to Ansible's `ansible.builtin.git` module, so
  it accepts a branch, tag or commit hash.
- The target runs `git`, so it must be able to reach the repository. Use an
  HTTPS URL unless the target has an SSH deploy key. Private repositories need
  a deploy key or another way for the target to authenticate.
- Pushed commits only: uncommitted local changes are never part of release
  mode. Push first, or use local mode while iterating.
- Release mode uses `--depth 1`; the requested ref must be fetchable by the
  target (an exact commit should be on a branch or tag).
- To roll back, change `roomcurve_version` to a previous tag or commit and
  rerun `site.yml`.

## Preview changes first

Use `--check --diff` to see what would be copied or restarted without making
changes:

```bash
uvx --from 'ansible-core>=2.19' ansible-playbook \
  -i ansible/inventory/hosts.ini \
  ansible/site.yml \
  -e roomcurve_source_mode=release \
  -e roomcurve_repo=https://github.com/orlandinialle12/RoomCurve.git \
  -e roomcurve_version=<full-commit-hash-or-tag> \
  --check --diff
```

## Which playbook?

- `ansible/site.yml` deploys the RoomCurve server/runtime code and the base
  audio stack. Use this when testing changes to `app/` or
  `server/headless.js`, including the CamillaDSP output-routing guard.
- `ansible/receivers.yml` only manages the optional Bluetooth, AirPlay 2 and
  Spotify Connect receivers; it does not deploy RoomCurve application code.

For persistent development settings, put `roomcurve_source_mode`,
`roomcurve_repo` and `roomcurve_version` in `ansible/group_vars/all.yml`
instead of passing `-e` every time. Do not commit local inventory files or
secrets.

## Building and testing the ready-to-flash images

Image builds, boot tests, local package requirements and cleanup are documented
in [image/DEVELOPERS.md](image/DEVELOPERS.md).
