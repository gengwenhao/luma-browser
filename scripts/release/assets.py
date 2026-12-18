"""The same manifest is used for Actions artifacts and both public downloads."""

import hashlib
import re
import time
from concurrent.futures import ThreadPoolExecutor
from zipfile import ZipFile

import requests

from source import PROJECT, require

PLATFORMS = ('Windows-x64', 'macOS-arm64', 'macOS-x64')
CHECKSUMS = 'SHA256SUMS.txt'


def package_names(tag):
    require(re.fullmatch(r'v\d+\.\d+\.\d+', tag), 'Use a stable tag such as v0.1.1.')
    return [f'Luma-{tag[1:]}-{target}.zip' for target in PLATFORMS]


def sha(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def manifest(files):
    return ''.join(f'{sha(path)}  {path.name}\n' for path in sorted(files)).encode()


def validate_zip(path, filename):
    with ZipFile(path) as bundle:
        root = 'Luma/' if 'Windows' in filename else 'Luma.app/Contents/'
        launcher = 'Luma.exe' if 'Windows' in filename else 'MacOS/Luma'
        require(root + launcher in bundle.namelist(), f'Missing launcher in {filename}')
        require(bundle.testzip() is None, f'Corrupt ZIP {filename}')


def download(url, path, digest, auth=None):
    # Never trust a partial file or reuse a public download from a previous verification.
    part = path.with_suffix(path.suffix + '.part')
    part.unlink(missing_ok=True)
    for attempt in range(3):
        offset = part.stat().st_size if part.exists() else 0
        headers = dict(auth or {})
        if offset:
            headers['Range'] = f'bytes={offset}-'
        try:
            with requests.get(url, headers=headers, stream=True, timeout=(20, 120)) as response:
                response.raise_for_status()
                require(response.url.startswith('https://'), 'Expected an HTTPS download')
                resume = response.status_code == 206
                if resume:
                    require(response.headers['Content-Range'].startswith(f'bytes {offset}-'), 'Invalid range')
                with part.open('ab' if resume else 'wb') as stream:
                    for block in response.iter_content(256 * 1024):
                        stream.write(block)
            require(sha(part) == digest, f'SHA-256 mismatch for {path.name}')
            part.replace(path)
            return
        except requests.RequestException:
            if attempt == 2:
                raise
            time.sleep(3 * (attempt + 1))


def collect(api, run, tag, folder):
    artifacts = api.github(f'/actions/runs/{run}/artifacts')['artifacts']
    require(len(artifacts) == len(PLATFORMS), 'Unexpected Actions artifacts')
    by_name = {item['name']: item for item in artifacts}
    files = []
    for platform, name in zip(PLATFORMS, package_names(tag)):
        artifact = by_name['Luma-' + platform]
        digest = artifact['digest'].removeprefix('sha256:')
        require(not artifact['expired'] and re.fullmatch('[a-f0-9]{64}', digest),
                'Missing or expired artifact digest')
        archive = folder / (name + '.artifact')
        if not archive.exists() or sha(archive) != digest:
            url = f"https://api.github.com/repos/{PROJECT}/actions/artifacts/{artifact['id']}/zip"
            download(url, archive, digest, api.headers)
        dest = folder / name
        with ZipFile(archive) as wrapper:
            require(wrapper.namelist() == [name], 'Unexpected artifact contents')
            dest.write_bytes(wrapper.read(name))
        validate_zip(dest, name)
        files.append(dest)
    checksums = folder / CHECKSUMS
    checksums.write_bytes(manifest(files))
    return files + [checksums]


def github_files(release, tag):
    names = package_names(tag) + [CHECKSUMS]
    assets = {a['name']: a for a in release['assets']}
    require(set(assets) == set(names) and len(assets) == len(names), 'Unexpected release assets.')
    for item in assets.values():
        require(item['state'] == 'uploaded' and re.fullmatch('sha256:[a-f0-9]{64}', item['digest']),
                'Incomplete GitHub release.')
    return {name: assets[name]['digest'][7:] for name in names}


def verify(site, tag, folder, digests):
    folder = folder / site
    folder.mkdir(parents=True, exist_ok=True)

    def check(name):
        dest = folder / name
        download(f'https://{site}.com/{PROJECT}/releases/download/{tag}/{name}', dest, digests[name])
        if name.endswith('.zip'):
            validate_zip(dest, name)
        return dest

    checksum = check(CHECKSUMS)
    with ThreadPoolExecutor(max_workers=3) as pool:
        files = list(pool.map(check, package_names(tag)))
    require(manifest(files) == checksum.read_bytes(), 'Invalid SHA256SUMS.txt')
    print(f'PASS https://{site}.com/{PROJECT}/releases/tag/{tag}  3 ZIP + SHA256SUMS.txt', flush=True)
    return files + [checksum]
