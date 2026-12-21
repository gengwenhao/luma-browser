"""Offline release checks. No Git transfers, hosted builds or external writes."""

import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, Mock, patch
from zipfile import ZipFile

import assets
import hosting
import ship
import source

TAG = 'v0.1.2'
COMMIT = 'a' * 40
RELEASE = dict(tag_name=TAG, target_commitish=COMMIT, author={'login': source.OWNER},
               name='Luma Browser ' + TAG, body='notes', prerelease=False, id=12)


def metadata(path):
    return dict(name=path.name, size=path.stat().st_size, state='uploaded',
                digest='sha256:' + assets.sha(path))


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name)

    def artifacts(self, api):
        rows = []
        for target, name in zip(assets.PLATFORMS, assets.package_names(TAG)):
            path = self.folder / name
            with ZipFile(path, 'w') as bundle:
                launcher = 'Luma/Luma.exe' if 'Windows' in name else 'Luma.app/Contents/MacOS/Luma'
                bundle.writestr(launcher, target)
            wrapper = self.folder / (name + '.artifact')
            with ZipFile(wrapper, 'w') as z:
                z.write(path, name)
            rows.append(dict(name='Luma-' + target, digest='sha256:' + assets.sha(wrapper), expired=False))
        api.github.return_value = {'artifacts': rows}
        with patch('assets.download', side_effect=AssertionError('unexpected network call')):
            files = assets.collect(api, 1, TAG, self.folder)
        api.reset_mock()
        return files

    def test_version_updates_three_manifests_without_touching_publish_policy(self):
        manifests = [self.folder / str(n) for n in range(3)]
        for path in manifests:
            path.write_text('{"version":"0.1.1","private":true}')
        with patch.object(ship, 'MANIFESTS', manifests):
            self.assertEqual(ship.version('0.1.2'), TAG)
            self.assertTrue(all(json.loads(p.read_text())['private'] for p in manifests))
            self.assertEqual(ship.version(), TAG)
            with self.assertRaises(RuntimeError):
                ship.version('0.1.1')

    def test_refuses_unsafe_paths_and_mismatched_targets(self):
        for tag in ['../tag', 'v1.2', 'v0.1.2/beta']:
            with self.assertRaises(RuntimeError):
                assets.package_names(tag)
        with self.assertRaises(RuntimeError):
            hosting.check_release(RELEASE, TAG, 'b' * 40)

    def test_existing_refs_and_conflicting_tags(self):
        branch, tag = source.MAIN, 'refs/tags/' + TAG
        target = {branch: COMMIT, tag: 'tag-id'}
        self.assertEqual(source.pending(target, target), [])
        self.assertEqual(source.pending({branch: COMMIT}, target), [tag])
        with self.assertRaises(RuntimeError):
            source.pending({branch: COMMIT, tag: 'other-id'}, target)

    def test_sync_stops_before_either_write_if_second_remote_diverged(self):
        with patch('source.refs', side_effect=[{source.MAIN: COMMIT}, {source.MAIN: 'other'}]), \
             patch('source.git', side_effect=RuntimeError('diverged')), patch('source.porcelain.push') as write:
            with self.assertRaises(RuntimeError):
                source.sync(Mock(), COMMIT)
            write.assert_not_called()

    def test_failed_matrix_never_counts_as_a_build(self):
        api = Mock()
        run = dict(id=3, head_sha=COMMIT, head_branch=TAG, conclusion=None)
        api.github.side_effect = [{'workflow_runs': [run]}, dict(run, event='workflow_dispatch',
                                  status='completed', conclusion='failure')]
        with self.assertRaisesRegex(RuntimeError, 'build failed'):
            hosting.build(api, TAG, COMMIT)

    def test_draft_resumes_only_missing_assets_and_checks_every_digest(self):
        api = Mock()
        files = self.artifacts(api)
        draft = dict(RELEASE, draft=True, assets=[metadata(files[0])])
        complete = dict(draft, assets=list(map(metadata, files)))
        api.github.side_effect = [[draft], complete, dict(complete, draft=False)]
        api.upload.side_effect = lambda _, path: metadata(path)
        result = hosting.publish_github(api, TAG, COMMIT, files, 'notes')
        self.assertFalse(result['draft'])
        self.assertEqual([args[0][1] for args in api.upload.call_args_list], files[1:])
        self.assertEqual(assets.github_files(result, TAG), {f.name: assets.sha(f) for f in files})
        self.assertEqual(files[-1].read_bytes(), assets.manifest(files[:-1]))

    def test_conflicting_draft_is_never_overwritten(self):
        api = Mock()
        files = self.artifacts(api)
        old = dict(metadata(files[0]), digest='sha256:' + '0' * 64)
        api.github.return_value = [dict(RELEASE, draft=True, assets=[old])]
        with self.assertRaisesRegex(RuntimeError, 'Conflicting asset'):
            hosting.publish_github(api, TAG, COMMIT, files, 'notes')
        api.upload.assert_not_called()
        self.assertEqual(api.github.call_count, 1)

    def test_mirror_retry_is_idempotent(self):
        api = Mock()
        files = self.artifacts(api)
        api.gitee.return_value = dict(RELEASE, assets=list(map(metadata, files)))
        hosting.mirror(api, RELEASE, files)
        api.gitee.assert_called_once_with('/releases/tags/' + TAG, optional=True)

    def test_outdated_checksum_list_fails_on_readback(self):
        api = Mock()
        files = self.artifacts(api)
        digests = {f.name: assets.sha(f) for f in files}
        files[-1].write_text('old checksums')
        with patch('assets.download', side_effect=lambda url, path, sha:
                   path.write_bytes((self.folder / path.name).read_bytes())):
            with self.assertRaisesRegex(RuntimeError, 'Invalid SHA256SUMS'):
                assets.verify('gitee', TAG, self.folder, digests)

    def test_no_gitee_secret_means_no_upload(self):
        api = object.__new__(hosting.Hosting)
        api.gitee_token = None
        with patch('requests.request') as request:
            with self.assertRaisesRegex(RuntimeError, 'GITEE_TOKEN'):
                api.gitee('/releases', method='POST', data={})
            request.assert_not_called()

    def test_gitee_upload_has_a_readable_body_and_fixed_multipart_length(self):
        api = object.__new__(hosting.Hosting)
        api.gitee_token = 'example'
        content = b'PK\x03\x04' + bytes(range(256)) * 1024
        with patch.object(api, 'request') as send:
            api.gitee('/releases/12/attach_files', method='POST', data={},
                      files={'file': ('Luma.zip', io.BytesIO(content))})
        call = send.call_args
        request = hosting.requests.Request(url=call.args[0], **call.kwargs).prepare()
        self.assertNotIn('example', request.url)
        self.assertNotIn('Transfer-Encoding', request.headers)
        self.assertTrue(request.headers['Content-Type'].startswith('multipart/form-data; boundary='))
        self.assertTrue(callable(getattr(request.body, 'read', None)))
        first = request.body.read(16384)
        self.assertEqual(len(first), 16384)
        body = first + request.body.read()
        self.assertEqual(int(request.headers['Content-Length']), len(body))
        self.assertIn(b'name="access_token"\r\n\r\nexample\r\n', body)
        self.assertIn(b'name="file"; filename="Luma.zip"\r\n\r\n' + content + b'\r\n', body)

    def test_configured_gitee_environment_skips_keychain(self):
        with patch('hosting.subprocess.run') as read:
            self.assertEqual(hosting.gitee_credential('from-environment'), 'from-environment')
            read.assert_not_called()

    def test_release_uses_only_the_luma_keychain_entry(self):
        with patch('hosting.sys.platform', 'darwin'), patch('hosting.subprocess.run') as read:
            read.return_value = Mock(returncode=0, stdout=b'from-keychain\n')
            self.assertEqual(hosting.gitee_credential(), 'from-keychain')
            self.assertEqual(read.call_args.args[0], [
                '/usr/bin/security', 'find-generic-password', '-s',
                'io.github.gengwenhao.luma-browser.gitee', '-a', source.OWNER, '-w'])
            self.assertTrue(read.call_args.kwargs['capture_output'])
            read.return_value = Mock(returncode=44, stdout=b'')
            with self.assertRaisesRegex(RuntimeError, 'GITEE_TOKEN'):
                hosting.gitee_credential()
            read.return_value = Mock(returncode=1, stdout=b'not-a-result')
            with self.assertRaisesRegex(RuntimeError, 'Cannot read'):
                hosting.gitee_credential()

    def test_other_platforms_never_invoke_macos_security(self):
        with patch('hosting.sys.platform', 'win32'), patch('hosting.subprocess.run') as read:
            with self.assertRaisesRegex(RuntimeError, 'GITEE_TOKEN'):
                hosting.gitee_credential()
            read.assert_not_called()

    def test_gitee_auth_check_is_read_only_and_rejects_wrong_owner(self):
        with patch('hosting.Hosting.request', return_value={'login': source.OWNER}) as get:
            hosting.Hosting.check_gitee('example')
            get.assert_called_once_with('https://gitee.com/api/v5/user',
                                        headers={'Authorization': 'Bearer example'})
            get.return_value = {'login': 'other-account'}
            with self.assertRaisesRegex(RuntimeError, 'Gitee API account'):
                hosting.Hosting.check_gitee('example')

    def test_sync_and_github_only_publish_skip_gitee_keychain(self):
        for argv in (['ship', 'sync'], ['ship', 'publish', '--github-only']):
            with patch('ship.sys.argv', argv), patch('ship.check_remotes'), patch('ship.version', return_value=TAG), \
                 patch('ship.git', return_value=''), patch('ship.head', return_value=COMMIT), \
                 patch('ship.Hosting'), patch('ship.preflight'), patch('ship.gitee_credential') as read, \
                 patch('ship.qa', side_effect=RuntimeError('stop before transfer')):
                with self.assertRaisesRegex(RuntimeError, 'stop before transfer'):
                    ship.main()
                read.assert_not_called()

    def test_gitee_resume_posts_only_missing_attachment(self):
        api = Mock()
        files = self.artifacts(api)
        api.gitee.return_value = dict(RELEASE, assets=list(map(metadata, files[:-1])))
        hosting.mirror(api, RELEASE, files)
        self.assertEqual(api.gitee.call_count, 2)
        call = api.gitee.call_args
        self.assertEqual(call.args, ('/releases/12/attach_files',))
        self.assertEqual(call.kwargs['files']['file'][0], assets.CHECKSUMS)

    def test_interrupted_download_resumes_at_the_received_offset(self):
        target = self.folder / 'readback'
        original = self.folder / 'original'
        original.write_bytes(b'abcdef')

        def broken():
            yield b'abc'
            raise assets.requests.ConnectionError()

        first, second = MagicMock(), MagicMock()
        for response in (first, second):
            response.__enter__.return_value = response
            response.url = 'https://example.org/package'
        first.status_code = 200
        first.iter_content.return_value = broken()
        second.status_code = 206
        second.headers = {'Content-Range': 'bytes 3-5/6'}
        second.iter_content.return_value = [b'def']
        with patch('assets.requests.get', side_effect=[first, second]) as get, patch('assets.time.sleep'):
            assets.download(first.url, target, assets.sha(original))
            self.assertEqual(get.call_args.kwargs['headers']['Range'], 'bytes=3-')
        self.assertEqual(target.read_bytes(), original.read_bytes())

    def test_sync_rechecks_remote_and_only_writes_the_missing_tag(self):
        branch = {source.MAIN: COMMIT}
        tag = 'refs/tags/' + TAG
        both = {**branch, tag: 'tag-id'}
        states = [both, branch, both, branch, both]
        with patch('source.targets', return_value=both), patch('source.head', return_value=COMMIT), \
             patch('source.refs', side_effect=states) as read, patch('source.porcelain.push') as write:
            write.return_value.ref_status = {}
            source.sync(Mock(), COMMIT, TAG)
            write.assert_called_once()
            self.assertEqual(write.call_args.kwargs['refspecs'], [f'{tag}:{tag}'])
            self.assertFalse(write.call_args.kwargs['force'])
            self.assertEqual(read.call_count, len(states))
