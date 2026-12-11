import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from test_service_engine import Fixture, service


class AnnotationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.f = Fixture(self.tmp.name)
        self.f.commit_file(0, 'src/α.rs', 'pub fn alpha() {\n let a=1;\n}\n\npub fn beta() {\n let b=2;\n}\n\npub fn gamma() {}\n')
        self.f.apply(self.f.preview())
        self.path = 's1/src/α.rs'

    def status(self):
        return service.main('status', {'_context': self.f.ctx})

    def call(self, action='annotation_add', **values):
        base = self.status()['baseline']
        return service.main(action, self.f.req(baseline=base['id'], revision=base['revision'], actor='Reviewer', **values))

    def add(self, **values):
        return self.call(client_id='comment-1', path=self.path, start=1, end=3, comment='Check **ownership**.', **values)

    def review_projection(self):
        with sqlite3.connect(self.f.ctx['ledger_path']) as con:
            return {table: con.execute('SELECT * FROM '+table).fetchall() for table in ('marks','staged_ranges','events','flags','pending_evidence')}

    def test_persistence_does_not_grant_credit_and_retry_is_idempotent(self):
        before = self.review_projection()
        base = self.status()['baseline']
        req = self.f.req(baseline=1, revision=0, actor='Reviewer', client_id='comment-1', path=self.path, start=1, end=3, comment='Check **ownership**.')
        first = service.main('annotation_add', req)['annotation']
        retry = service.main('annotation_add', req)
        self.assertTrue(retry['duplicate'])
        self.assertEqual(retry['annotation'], first)
        self.assertEqual(first['ranges'], [[1, 3]])
        self.assertIn('1: pub fn alpha()', first['excerpt'])
        self.assertEqual(first['baseline_commit'], base['commit_id'])
        self.assertEqual(self.status()['annotations'], [first])
        self.assertEqual(self.status()['baseline']['revision'], 1)
        self.assertEqual(self.review_projection(), before)

    def test_edit_version_cas_audit_and_delete_tombstone(self):
        before = self.review_projection()
        first = self.add()['annotation']
        changed = self.call('annotation_update', id=first['id'], version=1, comment='Updated')['annotation']
        self.assertEqual(changed['version'], 2)
        with self.assertRaisesRegex(service.ServiceError, 'Annotation changed'):
            self.call('annotation_update', id=first['id'], version=1, comment='Lost edit')
        self.call('annotation_remove', id=first['id'], version=2)
        self.assertEqual(self.status()['annotations'], [])
        retry = self.add()
        self.assertTrue(retry['annotation']['deleted'])
        self.assertTrue(retry['duplicate'])
        self.assertEqual(self.status()['baseline']['revision'], 3)
        self.assertEqual(self.review_projection(), before)
        with sqlite3.connect(self.f.ctx['ledger_path']) as con:
            self.assertEqual([r[0] for r in con.execute('SELECT kind FROM annotation_events ORDER BY id')], ['created','edited','removed'])

    def test_conflicting_retry_and_concurrent_review_reject_without_partial_writes(self):
        self.add()
        with self.assertRaisesRegex(service.ServiceError, 'different content'):
            self.call(client_id='comment-1', path=self.path, start=2, end=3, comment='Changed')
        with self.assertRaisesRegex(service.ServiceError, 'Review state changed'):
            service.main('annotation_add', self.f.req(baseline=1, revision=0, actor='Reviewer', client_id='comment-2', path=self.path, start=1, end=2, comment='Stale'))
        self.assertEqual(len(self.status()['annotations']), 1)
        with self.assertRaisesRegex(service.ServiceError, 'Review state changed'):
            service.main('mark', self.f.req(baseline=1, revision=0, actor='Reviewer',path=self.path,start=1,end=1,kind='human'))
        self.assertEqual(self.review_projection()['marks'], [])

    def test_signature_union_and_plain_excluded_lines_are_exact(self):
        item = service.main('file', {'_context': self.f.ctx,'path':self.path})
        chosen = [u['ord'] for u in item['units'] if u['name'] in ('alpha','gamma')]
        saved = self.call(client_id='sigs',path=self.path,units=chosen,comment='Two declarations')['annotation']
        self.assertEqual(saved['ranges'], [[1,1],[9,9]])
        blank = self.call(client_id='blank',path=self.path,start=4,end=4,comment='Spacing')['annotation']
        self.assertEqual(blank['ranges'], [[4,4]])
        self.assertEqual(self.review_projection()['marks'], [])

    def test_historical_anchor_survives_advance_and_import_requires_commit(self):
        original = self.status()['baseline']['commit_id']
        first = self.add()['annotation']
        self.f.commit_file(0,'src/α.rs','// inserted\npub fn replacement() {}\n')
        self.f.apply(self.f.preview())
        self.assertEqual(self.status()['annotations'], [first])
        imported = self.call(client_id='old-draft', target_baseline=1, imported=True, import_commit=original, path=self.path,start=5,end=7,comment='Old draft')['annotation']
        self.assertEqual(imported['baseline'],1)
        self.assertIn('pub fn beta()', imported['excerpt'])
        with self.assertRaisesRegex(service.ServiceError, 'does not match'):
            self.call(client_id='wrong-commit', target_baseline=1, imported=True, import_commit='bad', path=self.path,start=1,end=1,comment='Wrong ledger')
        with self.assertRaisesRegex(service.ServiceError, 'explicit import'):
            self.call(client_id='implicit-old', target_baseline=1,path=self.path,start=1,end=1,comment='Wrong scope')
        self.assertEqual(len(self.status()['annotations']),2)

    def test_invalid_scope_identity_actor_and_size_leave_no_rows(self):
        invalid = [dict(start=True,end=3),dict(start=0,end=3),dict(start=1,end=100),dict(path='s1/../escape'),dict(comment=' '),dict(comment='😀'*4097),dict(units=[999]),dict(client_id='../escape'),dict(actor='')]
        for patch in invalid:
            values=dict(client_id='invalid',path=self.path,start=1,end=3,comment='Comment',actor='Reviewer',baseline=1,revision=0)
            values.update(patch)
            with self.subTest(patch=list(patch)):
                with self.assertRaises(service.ServiceError): service.main('annotation_add', self.f.req(**values))
        with self.assertRaisesRegex(service.ServiceError, 'identity changed'):
            service.main('annotation_add', {**self.f.req(), 'project_id':'other'})
        self.assertEqual(self.status()['annotations'],[])
        self.assertEqual(self.status()['baseline']['revision'],0)

    def test_git_lf_line_numbers_survive_embedded_control_characters(self):
        self.f.commit_file(1,'notes.txt','first\vinside\nsecond\n')
        self.f.apply(self.f.preview())
        result=self.call(client_id='lf-lines',path='s2/notes.txt',start=2,end=2,comment='Correct source')['annotation']
        self.assertEqual(result['excerpt'],'2: second')

    def test_explicit_import_preserves_legacy_ranges_without_comments(self):
        commit=self.status()['baseline']['commit_id']
        result=self.call(client_id='empty-legacy',imported=True,import_commit=commit,target_baseline=1,path=self.path,start=1,end=3,comment='')['annotation']
        self.assertEqual(result['comment'],'')
        self.assertEqual(result['ranges'],[[1,3]])
        self.assertEqual(self.review_projection()['marks'],[])

    def test_failed_annotation_transaction_rolls_back_rows_and_revision(self):
        with mock.patch.object(service,'annotation_view',side_effect=RuntimeError('injected failure')):
            with self.assertRaisesRegex(RuntimeError,'injected'):self.add()
        self.assertEqual(self.status()['annotations'],[])
        self.assertEqual(self.status()['baseline']['revision'],0)
        with sqlite3.connect(self.f.ctx['ledger_path']) as con:
            self.assertEqual(con.execute('SELECT count(*) FROM annotation_events').fetchone()[0],0)

    def test_explicit_schema_three_upgrade_preserves_every_old_table_and_private_backup(self):
        path = self.f.ctx['ledger_path']
        with sqlite3.connect(path) as con:
            con.execute('DROP TABLE annotation_events'); con.execute('DROP TABLE annotations')
            con.execute("UPDATE metadata SET value='3' WHERE key='schema'")
            tables=[r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")]
            before={t:con.execute('SELECT * FROM '+t).fetchall() for t in tables if t!='metadata'}
        self.assertTrue(self.status()['upgrade_required'])
        self.assertEqual(self.status()['annotations'],[])
        with self.assertRaisesRegex(service.ServiceError,'explicit offline'): self.add()
        backup=Path(self.tmp.name)/'upgrade.sqlite'
        result=service.main('upgrade',self.f.req(backup=str(backup)))
        self.assertEqual(result['schema'],'4')
        self.assertEqual(backup.stat().st_mode & 0o777,0o600)
        with sqlite3.connect(backup) as con: self.assertEqual(con.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()[0],'3')
        with sqlite3.connect(path) as con:
            self.assertEqual({t:con.execute('SELECT * FROM '+t).fetchall() for t in before},before)
        self.assertFalse(self.status()['upgrade_required'])
        self.add()

    def test_upgrade_refuses_existing_backup_without_changing_ledger(self):
        path=self.f.ctx['ledger_path']
        with sqlite3.connect(path) as con:
            con.execute('DROP TABLE annotation_events'); con.execute('DROP TABLE annotations'); con.execute("UPDATE metadata SET value='3' WHERE key='schema'")
        backup=Path(self.tmp.name)/'occupied';backup.write_text('keep')
        with self.assertRaises(FileExistsError): service.main('upgrade',self.f.req(backup=str(backup)))
        self.assertEqual(backup.read_text(),'keep')
        self.assertTrue(self.status()['upgrade_required'])

    def test_failed_upgrade_rolls_back_ddl_and_preserves_complete_backup(self):
        path=self.f.ctx['ledger_path']
        with sqlite3.connect(path) as con:
            con.execute('DROP TABLE annotation_events');con.execute('DROP TABLE annotations');con.execute("UPDATE metadata SET value='3' WHERE key='schema'")
        backup=Path(self.tmp.name)/'failed-upgrade.sqlite'
        with mock.patch.object(service,'ANNOTATION_SQL',(service.ANNOTATION_SQL[0],'INVALID SQL')):
            with self.assertRaises(sqlite3.OperationalError):service.main('upgrade',self.f.req(backup=str(backup)))
        with sqlite3.connect(path) as con:
            self.assertEqual(con.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()[0],'3')
            self.assertEqual(con.execute("SELECT name FROM sqlite_master WHERE name='annotations'").fetchall(),[])
        with sqlite3.connect(backup) as con:
            self.assertEqual(con.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()[0],'3')
