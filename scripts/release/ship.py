# /// script
# requires-python = ">=3.11"
# dependencies = ["dulwich==0.24.10", "requests==2.34.2"]
# ///
"""Release Luma from a reviewed checkout. With no action, only print the local plan."""

import argparse
import contextlib
import io
import json
import os
import subprocess
import sys
import unittest
from pathlib import Path
from urllib.request import getproxies

import requests

sys.dont_write_bytecode = True
from assets import collect, github_files, package_names, verify
from hosting import Hosting, build, check_release, gitee_credential, mirror, publish_github
from source import MAIN, PROJECT, REMOTES, check_remotes, git, head, preflight, refs, require, sync

MANIFESTS = [Path(p) for p in ('package.json', 'apps/desktop/package.json', 'packages/engine/package.json')]


def version(new=None):
    packages = [json.loads(path.read_text(encoding='utf8')) for path in MANIFESTS]
    current = packages[0]['version']
    require(all(p['version'] == current for p in packages), 'Workspace versions differ.')
    if new:
        package_names('v' + new)
        require(tuple(map(int, new.split('.'))) > tuple(map(int, current.split('.'))), 'Increase the version.')
        for path, package in zip(MANIFESTS, packages):
            package['version'] = new
            path.write_text(json.dumps(package, indent=2, ensure_ascii=False) + '\n', encoding='utf8')
    return 'v' + (new or current)


def qa(commit):
    report = Path('out/qa/claude/passed.json')

    def passed():
        result = json.loads(report.read_text()) if report.exists() else {}
        return result.get('commit') == commit and all(
            result.get('counts', {}).get(k, 0) > 0 for k in ('check', 'e2e', 'smoke'))

    if not passed():
        subprocess.run(['node', 'scripts/qa-cc.mjs', '--release'], check=True)
    require(passed() and head() == commit, 'Claude Code verification missing or checkout changed.')
    if not json.loads(report.read_text())['counts'].get('release'):
        test_release()
    print('Claude Code verified', commit[:8], flush=True)


def verify_tags(tag):
    ref = 'refs/tags/' + tag
    copies = [refs(name, tag) for name in REMOTES]
    require(ref in copies[0] and copies[0][ref] == copies[1].get(ref), 'Remote tags differ or are missing')
    return copies[0].get(ref + '^{}', copies[0][ref])


def notes(tag, run):
    return f"""Luma Browser {tag}

根据芯片选择 macOS arm64 或 x64，解压后打开 Luma.app。Windows x64 请完整解压后运行 Luma.exe。
校验值见 SHA256SUMS.txt。macOS 使用临时签名，未经 Apple 公证。Windows 版未签名。
应用仅供学习，请勿用于登录或处理敏感信息。

[三平台测试与打包](https://github.com/{PROJECT}/actions/runs/{run}) · [使用说明](https://github.com/{PROJECT}/blob/{tag}/README.md)"""


def test_release():
    tests = unittest.defaultTestLoader.discover('tests', pattern='test_release.py')
    with contextlib.redirect_stdout(io.StringIO()):
        result = unittest.TextTestRunner().run(tests)
    require(result.wasSuccessful() and result.testsRun and not result.skipped, 'Release tests failed.')
    print('PASS release tests', result.testsRun)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = ['plan', 'test', 'version', 'sync', 'publish', 'verify', 'check-gitee']
    parser.add_argument('action', nargs='?', choices=actions, default='plan')
    parser.add_argument('value', nargs='?', help='version X.Y.Z or verify vX.Y.Z')
    parser.add_argument('--github-only', action='store_true', help='Skip Gitee release assets, still sync both repos.')
    args = parser.parse_args()
    gitee_token = os.environ.pop('GITEE_TOKEN', None)
    require(not args.value or args.action in ('version', 'verify'), 'Unexpected argument')
    if args.action == 'check-gitee':
        Hosting.check_gitee(gitee_credential(gitee_token))
        print('Verified Gitee account for', PROJECT)
        return
    if args.action == 'test':
        test_release()
        return
    if args.action == 'version':
        require(args.value, 'Supply the next version, e.g. 0.1.2')
        print('Updated three manifests:', version(args.value))
        return
    tag = args.value or version()
    names = package_names(tag)
    print(git('log', '-1', '--format=%h %an %s'), flush=True)
    if args.action == 'plan':
        print(PROJECT, MAIN, tag, *names, sep='\n')
        print('Existing tag. Use verify or increase the version.' if git('tag', '-l', tag) else 'New local tag.')
        return

    if sys.platform == 'darwin' and 'https_proxy' not in os.environ:
        proxy = getproxies().get('https')
        if proxy:
            os.environ['https_proxy'] = proxy
    check_remotes()
    commit = verify_tags(tag) if args.action == 'verify' else head()
    publish = args.action == 'publish'
    if publish and git('tag', '-l', tag):
        require(git('rev-parse', tag + '^{}') == commit, 'Version is already tagged on a different commit.')
    api = Hosting()
    folder = Path('out/release') / tag
    if args.action != 'verify':
        preflight(api)
        if publish and not args.github_only:
            api.gitee_token = gitee_credential(gitee_token)
            api.check_gitee(api.gitee_token)
        qa(commit)
        if publish and not git('tag', '-l', tag):
            for remote in REMOTES:
                require('refs/tags/' + tag not in refs(remote, tag), 'Fetch the existing tag before publishing.')
            git('tag', '-a', tag, commit, '-m', 'Luma Browser ' + tag)
        sync(api, commit, tag if publish else None)
        if not publish:
            return
        require(verify_tags(tag) == commit, 'Tag read-back failed')

    folder.mkdir(parents=True, exist_ok=True)
    item = api.github('/releases/tags/' + tag, optional=True)
    if args.action == 'publish' and (not item or item['draft']):
        run = build(api, tag, commit)
        files = collect(api, run, tag, folder)
        require(head() == commit and verify_tags(tag) == commit, 'Release target changed.')
        item = publish_github(api, tag, commit, files, notes(tag, run))
    require(item and not item['draft'], 'No public GitHub release.')
    check_release(item, tag, commit)
    digests = github_files(item, tag)
    files = verify('github', tag, folder, digests)
    if not args.github_only:
        if args.action == 'publish':
            mirror(api, item, files)
        check_release(api.gitee('/releases/tags/' + tag), tag, commit)
        verify('gitee', tag, folder, digests)
    print('Verified', tag, commit, folder)


if __name__ == '__main__':
    try:
        main()
    except requests.RequestException as error:
        sys.exit('Network request failed: ' + type(error).__name__ + '. Retry the command to resume.')
    except (RuntimeError, OSError, subprocess.SubprocessError) as error:
        sys.exit(str(error))
