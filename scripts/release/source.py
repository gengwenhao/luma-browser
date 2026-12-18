"""Fast-forward only. Read refs with Git, transfer the approved refs with Dulwich."""

import io
import re
import subprocess
from pathlib import Path

import dulwich
from dulwich import porcelain

OWNER = 'gengwenhao'
PROJECT = f'{OWNER}/luma-browser'
MAIN = 'refs/heads/main'
REMOTES = {
    'origin': f'https://github.com/{PROJECT}.git',
    'gitee': f'git@gitee.com:{PROJECT}.git',
}


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def git(*args):
    return subprocess.check_output(['git', *args], text=True, timeout=60).strip()


def head():
    require(git('symbolic-ref', 'HEAD') == MAIN, 'Switch to main before syncing.')
    require(not git('status', '--porcelain'), 'Commit or set aside local changes first.')
    return git('rev-parse', 'HEAD')


def refs(remote, tag=None):
    names = [MAIN]
    if tag:
        names.extend([f'refs/tags/{tag}', f'refs/tags/{tag}^{{}}'])
    rows = git('ls-remote', '--exit-code', remote, *names).splitlines()
    return {name: oid for oid, name in (row.split() for row in rows)}


def targets(commit, tag=None):
    expected = {MAIN: commit}
    if tag:
        ref = 'refs/tags/' + tag
        require(git('rev-parse', ref + '^{}') == commit, f'{tag} does not match HEAD')
        expected[ref] = git('rev-parse', ref)
    return expected


def pending(current, expected):
    require(MAIN in current, 'Remote main is missing.')
    if current[MAIN] != expected[MAIN]:
        # An absent object or a divergent history is a hard stop.
        git('merge-base', '--is-ancestor', current[MAIN], expected[MAIN])
    for ref, oid in expected.items():
        if ref != MAIN:
            require(current.get(ref, oid) == oid, f'Conflicting tag {ref}')
    return [ref for ref, oid in expected.items() if current.get(ref) != oid]


def check_remotes():
    for remote, url in REMOTES.items():
        for options in (['--all'], ['--push', '--all']):
            require(git('remote', 'get-url', *options, remote) == url, f'Check {remote} URL')


def preflight(api):
    require(dulwich.__version__ == (0, 24, 10), 'Dulwich 0.24.10 required.')
    hook = Path(git('rev-parse', '--git-path', 'hooks/pre-push'))
    require(not hook.exists() and not hook.is_symlink(), 'Review required pre-push hook first.')
    signing = git('config', '--default', 'false', '--get', 'push.gpgSign')
    require(signing.lower() in ('false', 'no', 'off', '0'), 'This repository requires push signatures.')
    files = subprocess.check_output(['git', 'ls-files', '-z'])
    attrs = subprocess.check_output(['git', 'check-attr', '-z', '--stdin', 'filter'], input=files)
    require(b'lfs' not in attrs.split(b'\0')[2::3], 'LFS requires separate review.')
    print('Git identity:', git('config', '--get', 'user.name'), 'HEAD author:', git('log', '-1', '--format=%an'))
    ssh = subprocess.run(['ssh', '-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12',
                          'git@gitee.com'], capture_output=True, text=True, timeout=20)
    greeting = re.sub(r'\x1b\[[0-9;]*m', '', ssh.stdout + ssh.stderr)
    require(f'(@{OWNER})' in greeting and 'successfully authenticated' in greeting, 'Check Gitee SSH user.')
    repo = api.github('')
    require(repo['full_name'] == PROJECT and repo['permissions']['push'] and
            repo['default_branch'] == 'main' and not repo['private'], 'Check GitHub repository permissions.')
    require(not api.github('/branches/main')['protected'] and not api.github('/rules/branches/main')
            and not api.gitee('/branches/main')['protected'], 'Review branch protections first.')


def sync(api, commit, tag=None):
    expected = targets(commit, tag)
    # Check both sides before writing either one.
    for name in REMOTES:
        pending(refs(name, tag), expected)
    for name, url in REMOTES.items():
        missing = pending(refs(name, tag), expected)
        if not missing:
            print(name, 'already synced')
            continue
        require(head() == commit and targets(commit, tag) == expected, 'Local ref changed')
        auth = dict(username=OWNER, password=api.github_token) if name == 'origin' else {}
        try:
            result = porcelain.push('.', remote_location=url, refspecs=[f'{r}:{r}' for r in missing],
                                    force=False, outstream=io.BytesIO(), errstream=io.BytesIO(), **auth)
            require(not any((result.ref_status or {}).values()), f'{name} rejected refs')
        finally:
            after = refs(name, tag)
            print(name, 'remote refs', {r: after.get(r) for r in expected}, flush=True)
        require(not pending(after, expected), f'{name} read-back mismatch')
