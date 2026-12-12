import hashlib
import fcntl
import os
import subprocess
import sys
import time
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path

import service_engine as service
from tests.test_service_engine import Fixture, git


def fixture_with_config(tmp, *, baseline=True):
    fixture = Fixture(tmp)
    config = Path(tmp) / 'config.toml'
    config.write_text('# disposable config\n', encoding='utf-8')
    fixture.ctx['config_path'] = str(config)
    fixture.ctx['config_digest'] = hashlib.sha256(config.read_bytes()).hexdigest()
    # The second source still owns a baseline worktree even with no eligible files.
    fixture.ctx['sources'][1]['exclude'] = ['**/*']
    if baseline:
        fixture.apply(fixture.preview())
    return fixture, config


def request(fixture, **values):
    return fixture.req(baseline=1, revision=0, **values)


class ReviewRootsTests(unittest.TestCase):
    def test_returns_all_verified_roots_without_ledger_or_ref_mutations(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture, _ = fixture_with_config(tmp)
            before_db = Path(fixture.ctx['ledger_path']).read_bytes()
            refs = [git(root, 'show-ref') for root in fixture.repos]
            with sqlite3.connect(fixture.ctx['ledger_path']) as con:
                self.assertEqual(con.execute("SELECT count(*) FROM files WHERE source_id='s2'").fetchone()[0], 0)
            first = service.main('review_roots', request(fixture))
            second = service.main('review_roots', request(fixture))
            self.assertEqual(first, second)
            self.assertEqual({k: first[k] for k in ('project_id','ledger_id','config_digest','baseline','revision')},
                             {'project_id':'project_a','ledger_id':'ledger_a','config_digest':fixture.ctx['config_digest'],'baseline':1,'revision':0})
            self.assertEqual([row['source_id'] for row in first['roots']], ['s1','s2'])
            for source, row in zip(fixture.ctx['sources'], first['roots']):
                self.assertEqual(row['repository_id'], source['repository_id'])
                self.assertEqual(row['review_ref'], source['review_ref'])
                self.assertEqual(row['commit_id'], git(source['root'], 'rev-parse', source['review_ref']))
                self.assertEqual(Path(row['path']), service.worktree_path(fixture.ctx, source))
                self.assertTrue(Path(row['path']).is_absolute())
            self.assertEqual(Path(fixture.ctx['ledger_path']).read_bytes(), before_db)
            self.assertEqual([git(root, 'show-ref') for root in fixture.repos], refs)

    def test_cli_request_uses_existing_project_identity_and_config_lock(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture=Fixture(tmp)
            fixture.ctx['sources'][1]['exclude']=['**/*']
            config=Path(tmp)/'config.toml'
            q=json.dumps
            sections=['version = 2', '[service]', 'id = "service1"',
                      'data_dir = '+q(fixture.ctx['data_dir']),
                      'snapshots = '+q(fixture.ctx['snapshot_root']),
                      '[repositories.r1]', 'path = '+q(str(fixture.repos[0])),
                      '[repositories.r2]', 'path = '+q(str(fixture.repos[1])),
                      '[projects.project_a]', 'name = "Project A"', 'ledger_id = "ledger_a"',
                      'ledger = '+q(fixture.ctx['ledger_path'])]
            sources=[]
            for source in fixture.ctx['sources']:
                sources.append('{id='+q(source['id'])+',repository='+q(source['repository_id'])+
                               ',development_ref='+q(source['development_ref'])+',review_ref='+q(source['review_ref'])+
                               ',include='+q(source['include'])+',exclude='+q(source['exclude'])+
                               ',line_policy='+q(source['line_policy'])+',structure='+q(source['structure'])+'}')
            sections.append('sources = ['+','.join(sources)+']')
            config.write_text('\n'.join(sections)+'\n',encoding='utf-8')
            fixture.ctx['config_path']=str(config)
            fixture.ctx['config_digest']=hashlib.sha256(config.read_bytes()).hexdigest()
            fixture.apply(fixture.preview())
            app=Path(service.__file__).resolve().parent
            env={**os.environ,'REVIEW_TRACKER_HOME':str(app),'REVIEW_TRACKER_PYTHON':sys.executable}
            proc=subprocess.run(['node',str(app/'review-tracker.mjs'),'request','--config',str(config),
                                 '--project','project_a','--action','review_roots'],
                                input=json.dumps({'baseline':1,'revision':0}),text=True,
                                stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=env,timeout=15)
            self.assertEqual(proc.returncode,0,proc.stderr)
            result=json.loads(proc.stdout)
            self.assertEqual(result['config_digest'],fixture.ctx['config_digest'])
            self.assertEqual([source['source_id'] for source in result['roots']],['s1','s2'])

    def test_no_baseline_or_missing_config_path_does_not_create_ledger(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture, _ = fixture_with_config(tmp, baseline=False)
            with self.assertRaisesRegex(service.ServiceError, 'No baseline'):
                service.main('review_roots', fixture.req(baseline=None, revision=None))
            self.assertFalse(Path(fixture.ctx['ledger_path']).exists())
            self.assertFalse(service.registration_path(fixture.ctx).exists())
            del fixture.ctx['config_path']
            with self.assertRaisesRegex(service.ServiceError, 'Configuration path is required'):
                service.main('review_roots', request(fixture))

    def test_identity_revision_and_on_disk_config_are_guarded(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture, config = fixture_with_config(tmp)
            for patch in ({'ledger_id':'wrong'}, {'project_id':'wrong'}, {'config_digest':'stale'},
                          {'baseline':2}, {'revision':1}, {'baseline':True}, {'revision':False}, {'baseline':None}, {'revision':None}):
                body = request(fixture); body.update(patch)
                with self.subTest(patch=patch), self.assertRaises(service.ServiceError):
                    service.main('review_roots', body)
            for omitted in ('baseline','revision'):
                body=request(fixture);del body[omitted]
                with self.subTest(omitted=omitted), self.assertRaisesRegex(service.ServiceError, 'Review state changed'):
                    service.main('review_roots', body)
            config.write_text('# externally changed\n', encoding='utf-8')
            with self.assertRaisesRegex(service.ServiceError, 'Configuration changed'):
                service.main('review_roots', request(fixture))

    def test_scope_drift_and_recovery_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture, _ = fixture_with_config(tmp)
            fixture.ctx['sources'][0]['exclude'] = ['src/**']
            with self.assertRaisesRegex(service.ServiceError, 'scope changed'):
                service.main('review_roots', request(fixture))
            fixture.ctx['sources'][0]['exclude'] = []
            fixture.ctx['sources'].pop()
            with self.assertRaisesRegex(service.ServiceError, 'scope changed'):
                service.main('review_roots', request(fixture))
        with tempfile.TemporaryDirectory() as tmp:
            fixture, _ = fixture_with_config(tmp)
            pending=service.intent_path(fixture.ctx);pending.parent.mkdir(parents=True,exist_ok=True)
            pending.write_text('{}', encoding='utf-8')
            with self.assertRaisesRegex(service.ServiceError, 'recovery'):
                service.main('review_roots', request(fixture))

    def test_waiting_reader_rechecks_config_after_acquiring_lock(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture, config = fixture_with_config(tmp)
            with open(str(config)+'.lock','a+b') as held:
                fcntl.flock(held,fcntl.LOCK_EX)
                child=subprocess.Popen([sys.executable,service.__file__,'review_roots'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
                try:
                    child.stdin.write(json.dumps(request(fixture)).encode());child.stdin.close();child.stdin=None
                    time.sleep(.2);self.assertIsNone(child.poll())
                    config.write_text('# changed while waiting\n',encoding='utf-8')
                    fcntl.flock(held,fcntl.LOCK_UN)
                    _,err=child.communicate(timeout=10)
                    self.assertNotEqual(child.returncode,0)
                    self.assertEqual(json.loads(err)['code'],'stale_config')
                finally:
                    if child.poll() is None:
                        os.killpg(child.pid,9);child.wait(timeout=5)

    def test_tampered_marker_and_moved_ref_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            fixture, _ = fixture_with_config(tmp)
            marker=service.worktree_marker(fixture.ctx,fixture.ctx['sources'][0])
            item=json.loads(marker.read_text());item['ledger_id']='foreign'
            marker.write_text(json.dumps(item), encoding='utf-8')
            with self.assertRaisesRegex(service.ServiceError, 'ownership mismatch'):
                service.main('review_roots', request(fixture))
        with tempfile.TemporaryDirectory() as tmp:
            fixture, _ = fixture_with_config(tmp)
            new=fixture.commit_file(0,'new.rs','fn different() {}\n')
            git(fixture.repos[0], 'update-ref', fixture.ctx['sources'][0]['review_ref'], new)
            with self.assertRaises(service.ServiceError):
                service.main('review_roots', request(fixture))
