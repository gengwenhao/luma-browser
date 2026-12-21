"""Authenticated requests stay on their respective hosts. Public downloads have no credentials."""

import io
import subprocess
import sys
import time

import requests

from assets import github_files, sha
from source import OWNER, PROJECT, require


GITEE_SERVICE = 'io.github.' + PROJECT.replace('/', '.') + '.gitee'


def gitee_credential(override=None):
    """Resolve the release credential only when an authenticated Gitee action needs it."""
    if override:
        return override
    if sys.platform == 'darwin':
        result = subprocess.run(
            ['/usr/bin/security', 'find-generic-password', '-s', GITEE_SERVICE, '-a', OWNER, '-w'],
            capture_output=True, timeout=60)
        if result.returncode == 0 and result.stdout.strip():
            return result.stdout.strip().decode('utf-8')
        require(result.returncode == 44, 'Cannot read the Luma Gitee credential from Keychain.')
    raise RuntimeError('Set GITEE_TOKEN or configure the Luma Gitee credential in macOS Keychain.')


class Hosting:
    def __init__(self, gitee_token=None):
        self.gitee_token = gitee_token
        self.github_token = subprocess.check_output(
            ['gh', 'auth', 'token', '--hostname', 'github.com'], text=True, timeout=20,
            stderr=subprocess.PIPE).strip()
        self.headers = {'Authorization': 'Bearer ' + self.github_token, 'X-GitHub-Api-Version': '2026-03-10'}
        user = self.request('https://api.github.com/user', headers=self.headers)
        require(user['login'] == OWNER, 'Check the GitHub CLI account.')

    @staticmethod
    def request(url, method='GET', optional=False, **kwargs):
        response = requests.request(method, url, allow_redirects=False, timeout=(20, 900), **kwargs)
        if optional and response.status_code == 404:
            return None
        require(200 <= response.status_code < 300, f'{method} {url.split("?")[0]} HTTP {response.status_code}')
        return response.json()

    def github(self, path, **kwargs):
        return self.request('https://api.github.com/repos/' + PROJECT + path, headers=self.headers, **kwargs)

    def gitee(self, path, **kwargs):
        url = 'https://gitee.com/api/v5/repos/' + PROJECT + path
        if 'data' in kwargs or 'files' in kwargs:
            require(self.gitee_token, 'GITEE_TOKEN is required to publish Gitee releases.')
            kwargs['data'] = {**kwargs.get('data', {}), 'access_token': self.gitee_token}
        if 'files' in kwargs:
            # A multipart bytes body uses one socket write with the 20 s connect timeout.
            # A file-like body lets urllib3 send smaller blocks with a known Content-Length.
            form = requests.Request('POST', url, data=kwargs.pop('data'), files=kwargs.pop('files')).prepare()
            kwargs['data'] = io.BytesIO(form.body)
            kwargs['headers'] = {'Content-Type': form.headers['Content-Type']}
        return self.request(url, **kwargs)

    @classmethod
    def check_gitee(cls, token):
        require(token and token.isascii() and token.isprintable(), 'Check GITEE_TOKEN format.')
        user = cls.request('https://gitee.com/api/v5/user',
                           headers={'Authorization': 'Bearer ' + token})
        require(user['login'] == OWNER, 'Check the Gitee API account.')

    def upload(self, release_id, path):
        url = f'https://uploads.github.com/repos/{PROJECT}/releases/{release_id}/assets'
        mime = 'application/zip' if path.suffix == '.zip' else 'text/plain'
        with path.open('rb') as stream:
            return self.request(url, method='POST', headers={**self.headers, 'Content-Type': mime},
                                params={'name': path.name}, data=stream)


def build(api, tag, commit):
    workflow = '/actions/workflows/desktop.yml'
    runs = api.github(f'{workflow}/runs?event=workflow_dispatch&head_sha={commit}')['workflow_runs']
    existing = next((r for r in runs if r['head_branch'] == tag and r['head_sha'] == commit), None)
    if existing and existing['conclusion'] in (None, 'success'):
        run = existing['id']
    else:
        run = api.github(workflow + '/dispatches', method='POST', json={'ref': tag})['workflow_run_id']
    print(f'https://github.com/{PROJECT}/actions/runs/{run}', flush=True)
    for _ in range(120):
        info = api.github(f'/actions/runs/{run}')
        require(info['head_sha'] == commit and info['event'] == 'workflow_dispatch' and
                info['head_branch'] == tag, 'Unexpected workflow target')
        if info['status'] == 'completed':
            require(info['conclusion'] == 'success', 'Desktop build failed.')
            return run
        time.sleep(15)
    raise RuntimeError('Build still running. Rerun publish to resume.')


def check_release(item, tag, commit):
    require(item['tag_name'] == tag and item['target_commitish'] == commit and
            item['author']['login'] == OWNER and not item['prerelease'], 'Conflicting release metadata')


def matching_asset(asset, file):
    return (asset['state'] == 'uploaded' and asset['size'] == file.stat().st_size
            and asset['digest'] == 'sha256:' + sha(file))


def publish_github(api, tag, commit, files, notes):
    page = api.github('/releases?per_page=100')
    draft = next((r for r in page if r['tag_name'] == tag), None)
    if not draft:
        draft = api.github('/releases', method='POST', json={
            'tag_name': tag, 'target_commitish': commit, 'name': 'Luma Browser ' + tag,
            'body': notes, 'draft': True})
    check_release(draft, tag, commit)
    require(draft['draft'] and draft['body'].strip() == notes.strip(), 'Check existing draft and notes')
    endpoint = '/releases/' + str(draft['id'])
    for path in files:
        asset = next((a for a in draft['assets'] if a['name'] == path.name), None)
        if not asset:
            print('GitHub upload', path.name, flush=True)
            asset = api.upload(draft['id'], path)
        require(matching_asset(asset, path), f'Conflicting asset {path.name}')
    final = api.github(endpoint)
    check_release(final, tag, commit)
    require(final['draft'] and github_files(final, tag) == {p.name: sha(p) for p in files},
            'Draft changed before publishing')
    return api.github(endpoint, method='PATCH', json={'draft': False, 'make_latest': 'true'})


def mirror(api, github, files):
    tag = github['tag_name']
    release = api.gitee('/releases/tags/' + tag, optional=True)
    if not release:
        params = {k: github[k] for k in ('name', 'tag_name', 'body', 'target_commitish')}
        release = api.gitee('/releases', method='POST', data=params)
    check_release(release, tag, github['target_commitish'])
    present = {a['name'] for a in release['assets']}
    for file in files:
        if file.name in present:
            continue
        print('Gitee upload', file.name, flush=True)
        with file.open('rb') as stream:
            api.gitee(f"/releases/{release['id']}/attach_files", method='POST',
                      data={}, files={'file': (file.name, stream)})
