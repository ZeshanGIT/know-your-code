import hashlib
import errno
import json
import os
import sqlite3
import subprocess
import sys
import stat
from types import SimpleNamespace
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import service_engine as service


def git(root,*args):
    env={**os.environ,'GIT_AUTHOR_NAME':'Test','GIT_AUTHOR_EMAIL':'test@example.com','GIT_COMMITTER_NAME':'Test','GIT_COMMITTER_EMAIL':'test@example.com'}
    result=subprocess.run(['git','-C',str(root),*args],capture_output=True,env=env)
    if result.returncode: raise AssertionError(result.stderr.decode())
    return result.stdout.decode().strip()

class Fixture:
    def __init__(self,tmp):
        self.base=Path(tmp); self.repos=[]
        for name in ('one','two'):
            root=self.base/name; root.mkdir(); git(root,'init','-b','dev'); self.repos.append(root)
        self.commit_file(0,'src/α.rs','fn alpha() {}\n')
        self.commit_file(1,'notes.txt','hello\n\nworld\n')
        self.ctx=self.context('project_a','ledger_a')
    def commit_file(self,i,path,content):
        root=self.repos[i]; target=root/path; target.parent.mkdir(parents=True,exist_ok=True)
        target.write_text(content,encoding='utf-8'); git(root,'add','--all'); git(root,'commit','-m','change')
        return git(root,'rev-parse','HEAD')
    def context(self,project,ledger):
        sources=[]
        for i,root in enumerate(self.repos):
            name=f's{i+1}'; sources.append({'id':name,'repository_id':f'r{i+1}','root':str(root),'development_ref':'refs/heads/dev','review_ref':f'refs/heads/review-tracker/{project}/{ledger}/{name}/baseline','include':['**/*'],'exclude':[],'line_policy':'text-v1','structure':'auto'})
        return {'project_id':project,'project_name':project,'ledger_id':ledger,'ledger_path':str(self.base/f'{ledger}.sqlite'),'data_dir':str(self.base/'data'),'snapshot_root':str(self.base/'snapshots'),'config_digest':'config-a','reviewer':'Reviewer','sources':sources,'repositories':{}}
    def req(self,ctx=None,**extra):
        ctx=ctx or self.ctx
        return {'_context':ctx,'project_id':ctx['project_id'],'ledger_id':ctx['ledger_id'],'config_digest':ctx['config_digest'],**extra}
    def preview(self,ctx=None):
        ctx=ctx or self.ctx; baseline=service.main('status',{'_context':ctx})['baseline']
        return service.main('advance_preview',self.req(ctx,baseline=baseline['id'] if baseline else None,revision=baseline['revision'] if baseline else None))
    def apply(self,plan,ctx=None):
        return service.main('advance',self.req(ctx,plan_id=plan['plan_id'],baseline=plan['baseline'],revision=plan['revision'],actor='Reviewer'))

class ServiceTests(unittest.TestCase):
    def test_pending_unstages_only_selected_lines_and_preserves_split_provenance(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp)
            f.commit_file(0,'src/α.rs','pub fn alpha() {\n'+''.join(f' let value{n}={n};\n' for n in range(8))+'}\n')
            f.apply(f.preview())
            path='s1/src/α.rs'
            service.main('mark',f.req(baseline=1,revision=0,path=path,start=1,end=10,kind='human',actor='Reviewer'))
            first=service.main('stage_add',f.req(baseline=1,revision=1,path=path,start=1,end=10,actor='Original',note='keep original note'))
            second=service.main('stage_add',f.req(baseline=1,revision=2,path=path,start=3,end=8,actor='Other',note='overlap'))
            other=service.main('stage_add',f.req(baseline=1,revision=3,path='s2/notes.txt',start=1,end=3,actor='Untouched'))
            with sqlite3.connect(f.ctx['ledger_path']) as con:
                con.row_factory=sqlite3.Row
                before={r['id']:dict(r) for r in con.execute('SELECT * FROM staged_ranges')}
            result=service.main('mark',f.req(baseline=1,revision=4,path=path,start=4,end=6,kind='pending',actor='Resetter',note='review again',clear_staging=True))
            self.assertEqual(result,{'marked':3,'unstaged_lines':3})
            with sqlite3.connect(f.ctx['ledger_path']) as con:
                con.row_factory=sqlite3.Row
                after=[dict(r) for r in con.execute('SELECT * FROM staged_ranges ORDER BY id')]
                self.assertEqual(next(r for r in after if r['id']==other['id']),before[other['id']])
                for original in (first,second):
                    old=before[original['id']]
                    fragments=[r for r in after if r['path']==path and r['actor']==old['actor']]
                    self.assertEqual(len(fragments),2)
                    self.assertIn(old['id'],[r['id'] for r in fragments])
                    for fragment in fragments:
                        for key in ('baseline','path','actor','note','created'):
                            self.assertEqual(fragment[key],old[key])
                self.assertEqual({n for r in after if r['path']==path for n in range(r['start'],r['end']+1)},set(range(1,11))-{4,5,6})
                events=list(con.execute("SELECT * FROM events WHERE kind='unstaged'"))
                self.assertEqual(len(events),2)
                self.assertTrue(all((r['start'],r['end'],r['actor'])==(4,6,'Resetter') for r in events))
                self.assertIn('keep original note',events[0]['note'])
                self.assertEqual(con.execute('SELECT revision FROM baselines WHERE id=1').fetchone()[0],5)
            service.main('stage_commit',f.req(baseline=1,revision=5))
            marks=service.main('file',{'_context':f.ctx,'path':path})['marks']
            self.assertEqual(set(map(int,marks)),set(range(1,11))-{4,5,6})

    def test_pending_unstage_is_opt_in_and_signature_union_does_not_clear_middle(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp)
            f.commit_file(0,'src/α.rs','pub fn alpha() {\n let a=1;\n}\n\npub fn beta() {\n let b=2;\n}\n\npub fn gamma() {}\n')
            f.apply(f.preview());path='s1/src/α.rs'
            service.main('stage_add',f.req(baseline=1,revision=0,path=path,start=1,end=9,actor='Stager'))
            service.main('mark',f.req(baseline=1,revision=1,path=path,start=1,end=9,kind='pending',actor='Reviewer'))
            self.assertEqual(len(service.main('status',{'_context':f.ctx})['staged']),1)
            item=service.main('file',{'_context':f.ctx,'path':path})
            units=[u['ord'] for u in item['units'] if u['name'] in ('alpha','gamma')]
            self.assertEqual(len(units),2)
            result=service.main('mark',f.req(baseline=1,revision=2,path=path,units=units,kind='pending',actor='Reviewer',clear_staging=True))
            self.assertEqual(result,{'marked':2,'units':2,'unstaged_lines':2})
            state=service.main('status',{'_context':f.ctx})
            staged={n for r in state['staged'] for n in range(r['start'],r['end']+1)}
            self.assertNotIn(1,staged);self.assertNotIn(9,staged);self.assertIn(5,staged)
            service.main('stage_commit',f.req(baseline=1,revision=3))
            marks=service.main('file',{'_context':f.ctx,'path':path})['marks']
            self.assertNotIn('1',marks);self.assertNotIn('9',marks);self.assertEqual(marks['5'],'human')

    def test_pending_unstage_validation_stale_revision_and_event_failure_are_atomic(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.apply(f.preview());path='s1/src/α.rs'
            service.main('mark',f.req(baseline=1,revision=0,path=path,start=1,end=1,kind='human',actor='Reviewer'))
            service.main('stage_add',f.req(baseline=1,revision=1,path=path,start=1,end=1,actor='Stager'))
            def snapshot():
                with sqlite3.connect(f.ctx['ledger_path']) as con:return '\n'.join(con.iterdump())
            before=snapshot()
            for extra in ({'clear_staging':'yes'},{'clear_staging':True,'kind':'human'},{'clear_staging':True,'revision':1},{'clear_staging':True,'start':2,'end':2}):
                request={'baseline':1,'revision':2,'path':path,'start':1,'end':1,'kind':'pending','actor':'Reviewer',**extra}
                with self.assertRaises(service.ServiceError):service.main('mark',f.req(**request))
                self.assertEqual(snapshot(),before)
            with sqlite3.connect(f.ctx['ledger_path']) as con:
                con.execute("CREATE TRIGGER reject_pending BEFORE INSERT ON events WHEN NEW.kind='pending' BEGIN SELECT RAISE(ABORT,'injected pending failure'); END")
            before=snapshot()
            with self.assertRaises(sqlite3.IntegrityError):
                service.main('mark',f.req(baseline=1,revision=2,path=path,start=1,end=1,kind='pending',actor='Reviewer',clear_staging=True))
            self.assertEqual(snapshot(),before)

    def test_pending_unstage_preserves_old_baseline_queue_and_discards_excluded_fragments(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.commit_file(0,'src/α.rs','pub fn alpha() {}\n\n\n');f.apply(f.preview());path='s1/src/α.rs'
            service.main('stage_add',f.req(baseline=1,revision=0,path=path,start=1,end=3,actor='Old stager'))
            with sqlite3.connect(f.ctx['ledger_path']) as con:
                old=con.execute('SELECT * FROM staged_ranges WHERE baseline=1').fetchall()
            f.commit_file(1,'notes.txt','hello again\n');f.apply(f.preview())
            service.main('stage_add',f.req(baseline=2,revision=0,path=path,start=1,end=3,actor='New stager'))
            result=service.main('mark',f.req(baseline=2,revision=1,path=path,start=1,end=1,kind='pending',actor='Reviewer',clear_staging=True))
            self.assertEqual(result['unstaged_lines'],1)
            with sqlite3.connect(f.ctx['ledger_path']) as con:
                self.assertEqual(con.execute('SELECT * FROM staged_ranges WHERE baseline=1').fetchall(),old)
                self.assertEqual(con.execute('SELECT count(*) FROM staged_ranges WHERE baseline=2').fetchone()[0],0)

    def test_symbolic_review_ref_never_redirects_marks_or_advance(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview()); root=f.repos[0]; review=f.ctx['sources'][0]['review_ref']
            old=git(root,'rev-parse',review); git(root,'branch','other',old)
            f.commit_file(0,'src/α.rs','fn changed() {}\n'); plan=f.preview()
            git(root,'symbolic-ref',review,'refs/heads/other')
            with self.assertRaisesRegex(service.ServiceError,'symbolic'):
                service.main('mark',f.req(baseline=1,revision=0,path='s1/src/α.rs',start=1,end=1,actor='Reviewer',kind='human'))
            with self.assertRaisesRegex(service.ServiceError,'symbolic'): f.apply(plan)
            self.assertEqual(git(root,'rev-parse','refs/heads/other'),old)
            with sqlite3.connect(f.ctx['ledger_path']) as con:
                self.assertEqual(con.execute('SELECT count(*) FROM marks').fetchone()[0],0)
                self.assertEqual(con.execute('SELECT count(*) FROM baselines').fetchone()[0],1)

    def test_symbolic_ref_race_cannot_move_other_branch_in_transaction(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview()); root=f.repos[0]; review=f.ctx['sources'][0]['review_ref']
            old=git(root,'rev-parse',review); git(root,'branch','other',old)
            f.commit_file(0,'src/α.rs','fn changed() {}\n'); plan=f.preview(); original=service.git; triggered=[]
            def race(repo,args,**kwargs):
                if args[:2]==['update-ref','--no-deref'] and Path(repo).resolve()==root.resolve() and not triggered:
                    git(root,'symbolic-ref',review,'refs/heads/other'); triggered.append(True)
                return original(repo,args,**kwargs)
            with mock.patch.object(service,'git',side_effect=race):
                try: f.apply(plan)
                except service.ServiceError: pass
            self.assertTrue(triggered)
            self.assertEqual(git(root,'rev-parse','refs/heads/other'),old)

    def test_symbolic_retention_ref_is_rejected_without_moving_other_branch(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); plan=f.preview(); target=next(t for t in plan['targets'] if t['source_id']=='s1'); root=f.repos[0]
            git(root,'branch','other',target['commit_id']); retain=service.retention_ref(f.ctx,target)
            git(root,'symbolic-ref',retain,'refs/heads/other')
            with self.assertRaisesRegex(service.ServiceError,'symbolic'): f.apply(plan)
            self.assertEqual(git(root,'rev-parse','refs/heads/other'),target['commit_id'])
            for mode in ('finish','rollback'):
                with self.assertRaisesRegex(service.ServiceError,'symbolic'):
                    service.main('recover',f.req(plan_id=plan['plan_id'],mode=mode))
            self.assertEqual(git(root,'rev-parse','refs/heads/other'),target['commit_id'])

    def test_checked_out_review_ref_blocks_mutations_and_advance(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.ctx['sources'][0]['review_ref']='refs/heads/review-test'; f.apply(f.preview())
            root=f.repos[0]; old=git(root,'rev-parse','review-test'); f.commit_file(0,'src/α.rs','fn changed() {}\n'); plan=f.preview()
            git(root,'worktree','add','--force',str(Path(tmp)/'review-worktree'),'review-test')
            with self.assertRaisesRegex(service.ServiceError,'multiple checkouts|checked out'):
                service.main('mark',f.req(baseline=1,revision=0,path='s1/src/α.rs',start=1,end=1,actor='Reviewer',kind='human'))
            with self.assertRaisesRegex(service.ServiceError,'multiple checkouts|checked out'): f.apply(plan)
            self.assertEqual(git(root,'rev-parse','review-test'),old)
            with sqlite3.connect(f.ctx['ledger_path']) as con:
                self.assertEqual(con.execute('SELECT count(*) FROM marks').fetchone()[0],0)
                self.assertEqual(con.execute('SELECT count(*) FROM baselines').fetchone()[0],1)

    def test_read_absent_does_not_create_database_or_registration(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); state=service.main('status',{'_context':f.ctx})
            self.assertIsNone(state['baseline']); self.assertFalse(Path(f.ctx['ledger_path']).exists()); self.assertFalse(service.registration_path(f.ctx).exists())

    def test_two_source_vector_selection_and_project_isolation(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); plan=f.preview(); self.assertEqual(plan['scope']['files'],2); result=f.apply(plan)
            self.assertTrue(result['vector']); state=service.main('status',{'_context':f.ctx})
            self.assertEqual([r['path'] for r in state['files']],['s1/src/α.rs','s2/notes.txt'])
            item=service.main('file',{'_context':f.ctx,'baseline':1,'path':'s2/notes.txt'})
            self.assertEqual(item['eligible'],[1,3]); self.assertEqual(item['line_count'],3)
            service.main('mark',f.req(baseline=1,revision=0,path='s2/notes.txt',start=1,end=3,actor='Reviewer',kind='human'))
            self.assertEqual(service.main('file',{'_context':f.ctx,'path':'s2/notes.txt'})['marks'],{'1':'human','3':'human'})
            other=f.context('project_b','ledger_b'); other_plan=f.preview(other); f.apply(other_plan,other)
            self.assertEqual(service.main('file',{'_context':other,'path':'s2/notes.txt'})['marks'],{})
            with self.assertRaisesRegex(service.ServiceError,'identity'):
                service.main('mark',f.req(baseline=1,revision=1,path='s2/notes.txt',start=1,end=1,actor='Reviewer',kind='agent',project_id='wrong'))

    def test_same_vector_is_noop_and_operation_status_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview()); plan=f.preview(); self.assertTrue(plan['noop'])
            result=f.apply(plan); self.assertTrue(result['noop']); self.assertEqual(result['baseline'],1)
            f.commit_file(0,'src/α.rs','fn newer_after_success() {}\n')
            self.assertEqual(f.apply(plan),result)
            self.assertEqual(service.main('operation_status',{'_context':f.ctx,'plan_id':plan['plan_id']})['status'],'complete')
            self.assertEqual(service.main('status',{'_context':f.ctx})['baseline']['id'],1)

    def test_darwin_system_path_aliases_are_narrow_and_verified(self):
        def entry(mode,uid=0): return SimpleNamespace(st_mode=mode,st_uid=uid)
        entries={'/var':entry(stat.S_IFLNK),'/private':entry(stat.S_IFDIR),'/private/var':entry(stat.S_IFDIR)}
        with mock.patch.object(service.sys,'platform','darwin'), mock.patch.object(service.os,'lstat',side_effect=lambda p: entries[str(p)]), mock.patch.object(service.os,'readlink',return_value='private/var'):
            self.assertEqual(service.trusted_darwin_path('/var/folder/project'),Path('/private/var/folder/project'))
            self.assertEqual(service.trusted_darwin_path('/various/folder'),Path('/various/folder'))
            with mock.patch.object(service.os,'readlink',return_value='somewhere/else'):
                with self.assertRaisesRegex(service.ServiceError,'Untrusted'): service.trusted_darwin_path('/var/folder')
            entries['/var']=entry(stat.S_IFLNK,uid=501)
            with self.assertRaisesRegex(service.ServiceError,'Untrusted'): service.trusted_darwin_path('/var/folder')
        with mock.patch.object(service.sys,'platform','linux'):
            self.assertEqual(service.trusted_darwin_path('/var/folder'),Path('/var/folder'))

    def test_worktree_system_alias_preserves_nofollow_and_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            # Keep this simulated alias independent of macOS's own /var alias.
            base=Path(tmp).resolve();physical=base/'physical';physical.mkdir();alias=base/'alias';alias.symlink_to(physical,target_is_directory=True)
            f=Fixture(physical)
            f.ctx['data_dir']=str(alias/'data');f.ctx['ledger_path']=str(alias/'ledger_a.sqlite')
            actual_lstat=service.os.lstat
            def lstat(p,*args,**kwargs):
                if str(p)=='/private': return SimpleNamespace(st_mode=stat.S_IFDIR,st_uid=0)
                if str(p)==str(alias): return SimpleNamespace(st_mode=stat.S_IFLNK,st_uid=0)
                if str(p)==str(physical): return SimpleNamespace(st_mode=stat.S_IFDIR,st_uid=0)
                return actual_lstat(p,*args,**kwargs)
            with mock.patch.object(service.sys,'platform','darwin'), mock.patch.object(service,'DARWIN_SYSTEM_PATH_ALIASES',{str(alias):str(physical)}), mock.patch.object(service.os,'lstat',side_effect=lstat):
                result=f.apply(f.preview());self.assertTrue(result['vector'])
                for source in f.ctx['sources']:
                    worktree=service.owned_worktree(f.ctx,source)
                    self.assertTrue(worktree.is_relative_to(physical))
                other=f.context('project_b','ledger_b');other['data_dir']=str(alias/'data');other['ledger_path']=str(alias/'ledger_b.sqlite')
                outside=base/'outside';outside.mkdir();managed=physical/'data'/'review-worktrees'/'project_b';managed.symlink_to(outside,target_is_directory=True)
                with self.assertRaises((OSError,service.ServiceError)): f.apply(f.preview(other),other)
                self.assertEqual(list(outside.iterdir()),[])

    def test_worktree_refuses_symlink_ancestor(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); outside=Path(tmp)/'outside';outside.mkdir();workroot=Path(f.ctx['data_dir'])/'review-worktrees';workroot.parent.mkdir(parents=True);workroot.symlink_to(outside,target_is_directory=True)
            with self.assertRaises((OSError,service.ServiceError)): f.apply(f.preview())
            self.assertEqual(list(outside.iterdir()),[])

    def test_scope_change_at_same_commit_and_history_survives(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview()); f.ctx['sources'][1]['exclude']=['notes.txt']; f.ctx['config_digest']='config-b'
            plan=f.preview(); self.assertEqual(plan['counts']['removed'],1); f.apply(plan)
            self.assertEqual([r['path'] for r in service.main('status',{'_context':f.ctx})['files']],['s1/src/α.rs'])
            self.assertEqual(service.main('file',{'_context':f.ctx,'baseline':1,'path':'s2/notes.txt'})['content'],'hello\n\nworld\n')

    def test_recovery_finishes_partial_ref_updates_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); plan=f.preview(); real=service.update_group; counter=[0]
            def interrupted(ctx,group,mode):
                counter[0]+=1
                if counter[0]==2: raise service.ServiceError('injected')
                return real(ctx,group,mode)
            with mock.patch.object(service,'update_group',side_effect=interrupted):
                with self.assertRaisesRegex(service.ServiceError,'injected'): f.apply(plan)
            self.assertTrue(service.main('status',{'_context':f.ctx})['needs_recovery'])
            with self.assertRaisesRegex(service.ServiceError,'recovery'):
                service.main('mark',f.req(baseline=None,revision=None,path='s1/src/α.rs',start=1,end=1,kind='human',actor='Reviewer'))
            result=service.main('recover',f.req(plan_id=plan['plan_id'],mode='finish'))
            self.assertEqual(result['baseline'],1); self.assertFalse(service.main('status',{'_context':f.ctx})['needs_recovery'])
            self.assertEqual(f.apply(plan),result)
            self.assertEqual(service.main('operation_status',{'_context':f.ctx,'plan_id':plan['plan_id']})['status'],'complete')

    def test_recovery_rollback_and_external_move_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); plan=f.preview(); real=service.update_group; calls=[0]
            def fail_second(ctx,group,mode):
                calls[0]+=1
                if calls[0]==2: raise service.ServiceError('injected')
                return real(ctx,group,mode)
            with mock.patch.object(service,'update_group',side_effect=fail_second):
                with self.assertRaises(service.ServiceError): f.apply(plan)
            result=service.main('recover',f.req(plan_id=plan['plan_id'],mode='rollback'))
            self.assertEqual(result['status'],'rolled_back'); self.assertIsNone(service.main('status',{'_context':f.ctx})['baseline'])


    def test_registration_missing_and_bad_identity_are_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview()); Path(f.ctx['ledger_path']).unlink()
            with self.assertRaisesRegex(service.ServiceError,'ledger is missing'): service.main('status',{'_context':f.ctx})
            other=f.context('project_a','another_ledger')
            with self.assertRaisesRegex(service.ServiceError,'identity mismatch'): service.main('status',{'_context':other})

    def test_late_development_commit_never_applies_an_unpreviewed_target(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); plan=f.preview(); f.commit_file(0,'src/α.rs','fn later() {}\n')
            with self.assertRaises(service.ServiceError): f.apply(plan)
            self.assertTrue(service.main('status',{'_context':f.ctx})['needs_recovery'])
            for target in plan['targets']:
                ref=service.ref_value(target['root'],target['review_ref'])
                self.assertIn(ref,(None,target['commit_id']))
            service.main('recover',f.req(plan_id=plan['plan_id'],mode='rollback'))
            self.assertIsNone(service.main('status',{'_context':f.ctx})['baseline'])

    def test_stale_context_all_and_units_credit_only_signature(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.commit_file(0,'src/α.rs','pub fn first() {\n let a=1;\n}\npub fn second() {\n let b=2;\n}\n'); f.apply(f.preview())
            item=service.main('file',{'_context':f.ctx,'path':'s1/src/α.rs'}); ords=[u['ord'] for u in item['units'] if u['kind']=='function']; self.assertEqual(len(ords),2)
            service.main('mark',f.req(baseline=1,revision=0,path='s1/src/α.rs',units=ords,actor='Reviewer',kind='human'))
            self.assertEqual(service.main('file',{'_context':f.ctx,'path':'s1/src/α.rs'})['marks'],{'1':'human','4':'human'})
            f.commit_file(0,'src/α.rs','pub fn first() {\n let a=2;\n}\npub fn second() {\n let b=2;\n}\n'); plan=f.preview(); f.apply(plan)
            state=service.main('status',{'_context':f.ctx}); flagged=[r['path'] for r in state['files'] if r['flag']]; self.assertEqual(flagged,[])
            with self.assertRaisesRegex(service.ServiceError,'no longer supported'): service.main('context_all',f.req(baseline=2,revision=0,paths=['s1/src/α.rs'],actor='Reviewer'))
            self.assertEqual(service.main('file',{'_context':f.ctx,'path':'s1/src/α.rs'})['marks'],{'1':'human','4':'human'})

    def test_every_review_mutation_rejects_externally_moved_owned_ref(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview())
            stage=service.main('stage_add',f.req(baseline=1,revision=0,path='s1/src/α.rs',start=1,end=1,actor='Reviewer'))
            con=sqlite3.connect(f.ctx['ledger_path']);con.execute('INSERT INTO flags(baseline,path) VALUES(?,?)',(1,'s1/src/α.rs'));con.commit();con.close()
            new=f.commit_file(0,'src/α.rs','fn external() {}\n'); git(f.repos[0],'update-ref',f.ctx['sources'][0]['review_ref'],new)
            actions=[('mark',{'path':'s1/src/α.rs','start':1,'end':1,'kind':'human','actor':'Reviewer'}),('stage_add',{'path':'s1/src/α.rs','start':1,'end':1,'actor':'Reviewer'}),('stage_remove',{'id':stage['id']}),('stage_commit',{})]
            for action,fields in actions:
                with self.subTest(action=action):
                    with self.assertRaisesRegex(service.ServiceError,'Review ref does not match'): service.main(action,f.req(baseline=1,revision=1,**fields))
            state=service.main('status',{'_context':f.ctx});self.assertFalse(state['development']['ref_matches']);self.assertEqual(state['baseline']['revision'],1);self.assertEqual(len(state['staged']),1)
            self.assertEqual(service.main('file',{'_context':f.ctx,'path':'s1/src/α.rs'})['marks'],{})
            self.assertFalse(next(item['flag'] for item in state['files'] if item['path']=='s1/src/α.rs'))

    def test_failed_database_commit_retains_intent_and_rollback_restores_refs(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview()); old=[service.ref_value(src['root'],src['review_ref']) for src in f.ctx['sources']]
            f.commit_file(0,'src/α.rs','fn changed() {}\n'); plan=f.preview()
            con=sqlite3.connect(f.ctx['ledger_path'])
            con.execute("CREATE TRIGGER reject_advance BEFORE INSERT ON events WHEN NEW.kind='advance' BEGIN SELECT RAISE(ABORT,'injected commit failure'); END")
            con.commit();con.close()
            with self.assertRaisesRegex(sqlite3.IntegrityError,'injected commit failure'): f.apply(plan)
            status=service.main('status',{'_context':f.ctx}); self.assertEqual(status['baseline']['id'],1); self.assertTrue(status['needs_recovery'])
            self.assertEqual(status['recovery']['plan_id'],plan['plan_id'])
            service.main('recover',f.req(plan_id=plan['plan_id'],mode='rollback'))
            self.assertEqual([service.ref_value(src['root'],src['review_ref']) for src in f.ctx['sources']],old)
            self.assertFalse(service.main('status',{'_context':f.ctx})['needs_recovery'])

    def test_scope_removal_does_not_ignore_moved_retired_source_ref(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview()); removed=f.ctx['sources'][0]
            f.ctx['sources']=f.ctx['sources'][1:]; f.ctx['config_digest']='new-scope'; plan=f.preview()
            new=f.commit_file(0,'src/α.rs','fn external() {}\n'); git(removed['root'],'update-ref',removed['review_ref'],new)
            with self.assertRaisesRegex(service.ServiceError,'Review ref does not match'): f.apply(plan)
            self.assertFalse(service.intent_path(f.ctx).exists()); self.assertEqual(service.main('status',{'_context':f.ctx})['baseline']['id'],1)
            with self.assertRaisesRegex(service.ServiceError,'Review ref does not match'): f.preview()

    def test_sources_in_separate_worktrees_share_one_git_transaction(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); sibling=Path(tmp)/'one-worktree'; git(f.repos[0],'worktree','add','--detach',str(sibling),'dev')
            second=dict(f.ctx['sources'][0]); second.update(id='sibling',root=str(sibling),repository_id='r-sibling',review_ref='refs/heads/review-tracker/project_a/ledger_a/sibling/baseline')
            f.ctx['sources']=[f.ctx['sources'][0],second]
            plan=f.preview(); result=f.apply(plan); self.assertTrue(result['vector'])
            self.assertEqual(service.ref_value(sibling,second['review_ref']),plan['targets'][1]['commit_id'])

    def test_text_policy_keeps_test_signature_and_scope_pending(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.commit_file(0,'src/α.rs','#[test]\nfn test_item() {}\n'); f.apply(f.preview())
            item=service.main('file',{'_context':f.ctx,'path':'s1/src/α.rs'}); self.assertEqual(item['eligible'],[1,2]); self.assertTrue(any(u['kind']=='function' for u in item['units']))
            self.assertFalse(service.main('status',{'_context':f.ctx})['scope_pending'])
            f.ctx['sources'][0]['exclude']=['src/**']; f.ctx['config_digest']='different'
            self.assertTrue(service.main('status',{'_context':f.ctx})['scope_pending'])

    def test_rename_carries_review_and_staging_then_reopens_removed_lines(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.commit_file(0,'src/α.rs','fn first() {}\nfn second() {}\n'); f.apply(f.preview())
            service.main('mark',f.req(baseline=1,revision=0,path='s1/src/α.rs',start=2,end=2,kind='human',actor='Reviewer'))
            service.main('stage_add',f.req(baseline=1,revision=1,path='s1/src/α.rs',start=1,end=1,actor='Reviewer'))
            root=f.repos[0]; git(root,'mv','src/α.rs','src/renamed.rs'); (root/'src/renamed.rs').write_text('fn inserted() {}\nfn first() {}\nfn second() {}\n'); git(root,'add','--all');git(root,'commit','-m','rename')
            plan=f.preview(); f.apply(plan); current=service.main('file',{'_context':f.ctx,'path':'s1/src/renamed.rs'})
            self.assertEqual(current['marks'],{'3':'human'}); self.assertEqual(current['previous'],'fn first() {}\nfn second() {}\n')
            state=service.main('status',{'_context':f.ctx}); self.assertFalse(next(r['flag'] for r in state['files'] if r['path']=='s1/src/renamed.rs'))
            self.assertEqual([(e['start'],e['end']) for e in state['staged'] if e['baseline']==2],[(2,2)])
            f.commit_file(0,'src/renamed.rs','fn inserted() {}\nfn first() {}\n'); plan=f.preview(); self.assertEqual(plan['counts']['reopened'],1); f.apply(plan)
            item=service.main('file',{'_context':f.ctx,'path':'s1/src/renamed.rs'}); self.assertEqual(item['marks'],{}); self.assertTrue(any(e['kind']=='reopened' and e['note']=='1' for e in item['history']))

    def test_missing_initialized_ledger_cannot_be_hidden_by_noop_receipt(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview()); plan=f.preview(); f.apply(plan); Path(f.ctx['ledger_path']).unlink()
            with self.assertRaisesRegex(service.ServiceError,'ledger is missing'): service.main('operation_status',{'_context':f.ctx,'plan_id':plan['plan_id']})
            with self.assertRaisesRegex(service.ServiceError,'ledger is missing'): f.apply(plan)

    def test_bindings_include_historically_removed_source_and_reads_do_not_create(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); before=service.main('bindings',{'_context':f.ctx}); self.assertEqual(before,{'review_refs':[],'needs_recovery':False}); self.assertFalse(Path(f.ctx['ledger_path']).exists())
            f.apply(f.preview()); f.ctx['sources']=f.ctx['sources'][1:]; f.ctx['config_digest']='changed'; f.apply(f.preview())
            binding=service.main('bindings',{'_context':f.ctx}); self.assertEqual({r['source_id'] for r in binding['review_refs']},{'s1','s2'}); self.assertFalse(binding['needs_recovery'])

    def test_structure_only_credit_change_flags_the_surviving_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview()); f.ctx['sources'][0]['structure']='off'; f.ctx['config_digest']='changed'
            plan=f.preview(); self.assertEqual(plan['counts']['context'],0); f.apply(plan)
            state=service.main('status',{'_context':f.ctx}); self.assertFalse(next(item['flag'] for item in state['files'] if item['path']=='s1/src/α.rs'))

    def test_text_policy_parse_failure_yields_durable_notice(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.commit_file(0,'src/α.rs','fn broken( {\n'); plan=f.preview()
            self.assertEqual(plan['notices'][0]['path'],'src/α.rs'); f.apply(plan)
            item=service.main('file',{'_context':f.ctx,'path':'s1/src/α.rs'}); self.assertEqual(item['eligible'],[1]); self.assertEqual(item['units'],[]); self.assertIn('structure unavailable',item['notice'])

    def test_historical_materialize_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.apply(f.preview());f.commit_file(1,'notes.txt','changed\n');f.apply(f.preview())
            with self.assertRaisesRegex(service.ServiceError,'Historical baseline'):service.main('materialize',f.req(baseline=1,path='s2/notes.txt'))

    def test_fractional_and_boolean_line_inputs_are_rejected_without_mutation(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview())
            for bad in (True,1.9,'1e0'):
                with self.subTest(start=bad):
                    with self.assertRaises(service.ServiceError): service.main('mark',f.req(baseline=1,revision=0,path='s2/notes.txt',start=bad,end=3,kind='human',actor='Reviewer'))
            self.assertEqual(service.main('status',{'_context':f.ctx})['baseline']['revision'],0)
            self.assertEqual(service.main('file',{'_context':f.ctx,'path':'s2/notes.txt'})['marks'],{})

    def test_non_utf8_path_is_reported_and_rename_does_not_abort_preview(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); root=f.repos[0]; bad=os.fsencode(root)+b'/invalid-\xff.txt'; new=os.fsencode(root)+b'/renamed-\xff.txt'
            try:
                fd=os.open(bad,os.O_CREAT|os.O_WRONLY,0o600)
            except OSError as error:
                if error.errno!=errno.EILSEQ: raise
                # APFS rejects such filenames, but Git can store their raw bytes
                # in its index and tree without creating an invalid working file.
                blob=subprocess.run(['git','-C',str(root),'hash-object','-w','--stdin'],input=b'file content\n',stdout=subprocess.PIPE,check=True).stdout.strip()
                def index_update(entries):
                    subprocess.run(['git','-C',str(root),'update-index','--index-info'],input=entries,check=True)
                index_update(b'100644 '+blob+b'\tinvalid-\xff.txt\n')
                git(root,'commit','-m','bad tree path')
                self.assertTrue(any(item['reason']=='non-UTF-8 path' for item in f.preview()['skipped']))
                index_update(b'0 '+b'0'*len(blob)+b'\tinvalid-\xff.txt\n100644 '+blob+b'\trenamed-\xff.txt\n')
                git(root,'commit','-m','rename bad tree path')
                self.assertTrue(any(item['reason']=='non-UTF-8 path' for item in f.preview()['skipped']))
            else:
                with os.fdopen(fd,'wb') as file: file.write(b'file content\n')
                git(root,'add','--all');git(root,'commit','-m','bad path'); plan=f.preview();self.assertTrue(any(item['reason']=='non-UTF-8 path' for item in plan['skipped']));f.apply(plan)
                os.rename(bad,new);git(root,'add','--all');git(root,'commit','-m','rename bad path'); plan=f.preview()
                self.assertTrue(any(item['reason']=='non-UTF-8 path' for item in plan['skipped']));f.apply(plan)

    def test_non_utf8_git_tree_preview_when_filesystem_rejects_name(self):
        real_open=os.open
        def open_with_apfs_rules(file,*args,**kwargs):
            if isinstance(file,bytes) and file.endswith(b'/invalid-\xff.txt'):
                raise OSError(errno.EILSEQ,'Illegal byte sequence')
            return real_open(file,*args,**kwargs)
        with mock.patch.object(os,'open',side_effect=open_with_apfs_rules):
            self.test_non_utf8_path_is_reported_and_rename_does_not_abort_preview()

    def test_valid_utf8_rename_does_not_abort_preview(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.apply(f.preview());root=f.repos[0]
            git(root,'mv','src/α.rs','src/renamed.rs');git(root,'commit','-m','rename valid path')
            plan=f.preview();f.apply(plan)
            self.assertIn('s1/src/renamed.rs',[item['path'] for item in service.main('status',{'_context':f.ctx})['files']])

    def test_existing_ledger_reads_are_read_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview()); db=Path(f.ctx['ledger_path'])
            before=hashlib.sha256(db.read_bytes()).hexdigest(); before_listing=sorted(p.name for p in db.parent.iterdir())
            service.main('status',{'_context':f.ctx}); service.main('file',{'_context':f.ctx,'baseline':1,'path':'s2/notes.txt'})
            self.assertEqual(before,hashlib.sha256(db.read_bytes()).hexdigest()); self.assertEqual(before_listing,sorted(p.name for p in db.parent.iterdir()))

    def test_same_ledger_identifier_in_distinct_projects_has_isolated_intents(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); other=f.context('project_b','ledger_a'); other['ledger_path']=str(Path(tmp)/'other.sqlite')
            plan=f.preview(); real=service.update_group; calls=[0]
            def fail_second(ctx,group,mode):
                calls[0]+=1
                if calls[0]==2: raise service.ServiceError('injected')
                return real(ctx,group,mode)
            with mock.patch.object(service,'update_group',side_effect=fail_second):
                with self.assertRaises(service.ServiceError): f.apply(plan)
            self.assertTrue(service.main('status',{'_context':f.ctx})['needs_recovery'])
            self.assertFalse(service.main('status',{'_context':other})['needs_recovery'])
            f.apply(f.preview(other),other)
            self.assertTrue(service.main('status',{'_context':f.ctx})['needs_recovery'])
            service.main('recover',f.req(plan_id=plan['plan_id'],mode='rollback'))

    def test_unexpected_external_ref_change_fails_recovery_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); plan=f.preview(); real=service.update_group; calls=[0]
            def fail_second(ctx,group,mode):
                calls[0]+=1
                if calls[0]==2: raise service.ServiceError('injected')
                return real(ctx,group,mode)
            with mock.patch.object(service,'update_group',side_effect=fail_second):
                with self.assertRaises(service.ServiceError): f.apply(plan)
            changed=next(t for t in plan['targets'] if service.ref_value(t['root'],t['review_ref'])==t['commit_id'])
            index=next(i for i,root in enumerate(f.repos) if root.resolve()==Path(changed['root']).resolve())
            new=f.commit_file(index,'external.txt','external\n'); git(changed['root'],'update-ref',changed['review_ref'],new)
            with self.assertRaisesRegex(service.ServiceError,'unexpected value|changed externally'):
                service.main('recover',f.req(plan_id=plan['plan_id'],mode='rollback'))
            self.assertTrue(service.main('status',{'_context':f.ctx})['needs_recovery'])
            self.assertIsNone(service.main('status',{'_context':f.ctx})['baseline'])

    def test_simultaneous_retries_publish_only_one_baseline(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); plan=f.preview(); payload=json.dumps(f.req(plan_id=plan['plan_id'],baseline=None,revision=None,actor='Reviewer'))
            script=str(Path(service.__file__).resolve()); procs=[subprocess.Popen([sys.executable,script,'advance'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True) for _ in range(2)]
            outcomes=[p.communicate(payload,timeout=30) for p in procs]
            self.assertTrue(all(p.returncode==0 for p in procs),outcomes)
            results=[json.loads(output) for output,_ in outcomes]; self.assertEqual(results[0],results[1])
            con=sqlite3.connect(f.ctx['ledger_path']); self.assertEqual(con.execute('SELECT count(*) FROM baselines').fetchone()[0],1); self.assertEqual(con.execute("SELECT count(*) FROM events WHERE kind='advance'").fetchone()[0],1); con.close()

    def test_globs_utf8_skips_and_materialize(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); root=f.repos[0]
            (root/'root.txt').write_text('a\n',encoding='utf-8'); (root/'binary.bin').write_bytes(b'x\0x'); (root/'invalid.txt').write_bytes(b'\xff'); (root/'symbol').symlink_to('root.txt')
            git(root,'add','--all'); git(root,'commit','-m','more')
            f.ctx['sources'][0]['exclude']=['src/**']; plan=f.preview(); reasons={r['reason'] for r in plan['skipped']}; self.assertTrue({'binary file','non-UTF-8 file','not a regular file'}<=reasons)
            f.apply(plan); item=service.main('materialize',f.req(baseline=1,path='s1/root.txt'))
            self.assertEqual((Path(item['worktree_path'])/item['repo_path']).read_text(),'a\n'); self.assertEqual(item['line_count'],1)
            self.assertTrue(service.in_scope('root.txt',{'include':['**/*.txt'],'exclude':[]}))
            self.assertFalse(service.in_scope('x/y/a.txt',{'include':['*.txt'],'exclude':[]}))
            self.assertFalse(service.in_scope('foo/x/bar.txt',{'include':['foo**bar.txt'],'exclude':[]}))

if __name__=='__main__': unittest.main()

class WorktreeAndHighlightTests(unittest.TestCase):
    def test_highlight_immutable_and_selection_review_does_not_change_marks(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.apply(f.preview())
            args=f.req(baseline=1,revision=0,highlights=[{'file':'s2/notes.txt','start':1,'end':3,'comment':'**note**'}])
            created=service.main('highlight_create',args);result=service.main('highlight',{'_context':f.ctx,'id':created['id']})
            self.assertEqual(result['highlights'][0]['comment'],'**note**');self.assertEqual(result['baseline'],1)
            self.assertEqual(service.main('file',{'_context':f.ctx,'path':'s2/notes.txt'})['marks'],{})
            with self.assertRaises(service.ServiceError):service.main('highlight_create',{**args,'operation_id':created['id'],'highlights':[{'file':'s2/notes.txt','start':2}]})
            target=service.main('materialize',f.req(baseline=1,path='s2/notes.txt'))
            self.assertEqual(target['root'],'review');self.assertEqual((Path(target['worktree_path'])/'notes.txt').read_text(),'hello\n\nworld\n')

    def test_reopened_evidence_carries_and_review_clears_only_selection(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.commit_file(0,'src/α.rs','first\nsecond\nthird\n');f.apply(f.preview())
            service.main('mark',f.req(baseline=1,revision=0,path='s1/src/α.rs',start=1,end=2,actor='Reviewer',kind='human'))
            f.commit_file(0,'src/α.rs','changed one\nchanged two\nthird\n'); result=f.apply(f.preview())
            first=service.main('highlight',{'_context':f.ctx,'id':result['highlight_id']});self.assertEqual(result['reopened']['newly_reopened'],2)
            self.assertEqual({i['start'] for i in first['highlights']},{1,2})
            f.commit_file(1,'notes.txt','unrelated\n');result=f.apply(f.preview())
            second=service.main('highlight',{'_context':f.ctx,'id':result['highlight_id']});self.assertEqual({i['start'] for i in second['highlights']},{1,2});self.assertEqual(result['reopened']['outstanding_carried'],2)
            service.main('mark',f.req(baseline=3,revision=0,path='s1/src/α.rs',start=1,end=1,actor='Reviewer',kind='agent'))
            f.commit_file(1,'notes.txt','unrelated again\n');result=f.apply(f.preview())
            third=service.main('highlight',{'_context':f.ctx,'id':result['highlight_id']});self.assertEqual([i['start'] for i in third['highlights']],[2])
            self.assertEqual(service.main('highlight',{'_context':f.ctx,'id':first['id']}),first)

    def test_worktree_dirty_and_untracked_conflict_never_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.apply(f.preview());tree=service.worktree_path(f.ctx,f.ctx['sources'][0]);path=tree/'src/α.rs'
            f.commit_file(0,'src/α.rs','fn changed() {}\n');plan=f.preview();path.write_text('local edits\n')
            with self.assertRaisesRegex(service.ServiceError,'modified'): f.apply(plan)
            self.assertEqual(path.read_text(),'local edits\n')
            path.write_text('fn alpha() {}\n'); (tree/'new.rs').write_text('untracked\n')
            f.commit_file(0,'new.rs','new tracked\n'); plan=f.preview()
            with self.assertRaisesRegex(service.ServiceError,'conflicts'): f.apply(plan)
            self.assertEqual((tree/'new.rs').read_text(),'untracked\n')

class UpgradeAndRecoveryTests(unittest.TestCase):
    def test_schema_two_read_only_and_explicit_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.apply(f.preview())
            con=sqlite3.connect(f.ctx['ledger_path']);con.execute('DROP TABLE annotation_events');con.execute('DROP TABLE annotations');con.execute('DROP TABLE highlight_sets');con.execute('DROP TABLE pending_evidence');con.execute("UPDATE metadata SET value='2' WHERE key='schema'");con.execute("INSERT INTO flags VALUES(1,'s1/src/α.rs')");con.commit();con.close()
            self.assertTrue(service.main('status',{'_context':f.ctx})['upgrade_required'])
            with self.assertRaisesRegex(service.ServiceError,'explicit offline'):f.preview()
            backup=Path(tmp)/'backup.sqlite';out=service.main('upgrade',f.req(backup=str(backup)))
            self.assertTrue(out['upgraded']);self.assertEqual(backup.stat().st_mode & 0o777,0o600)
            with sqlite3.connect(backup) as old: self.assertEqual(old.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()[0],'2');self.assertEqual(old.execute('SELECT count(*) FROM flags').fetchone()[0],1)
            self.assertFalse(service.main('status',{'_context':f.ctx})['upgrade_required'])
            with sqlite3.connect(f.ctx['ledger_path']) as new:self.assertEqual(new.execute('SELECT count(*) FROM flags').fetchone()[0],1)

    def test_schema_two_hidden_ref_upgrade_fails_without_backup(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.apply(f.preview());hidden='refs/review-tracker/old/baseline';root=f.repos[0]
            git(root,'update-ref',hidden,git(root,'rev-parse',f.ctx['sources'][0]['review_ref']))
            con=sqlite3.connect(f.ctx['ledger_path']);con.execute('DROP TABLE annotation_events');con.execute('DROP TABLE annotations');con.execute('DROP TABLE highlight_sets');con.execute('DROP TABLE pending_evidence');con.execute("UPDATE metadata SET value='2' WHERE key='schema'");con.execute("UPDATE baseline_sources SET review_ref=? WHERE source_id='s1'",(hidden,));con.commit();con.close()
            backup=Path(tmp)/'backup.sqlite'
            with self.assertRaisesRegex(service.ServiceError,'hidden-ref migration'):service.main('upgrade',f.req(backup=str(backup)))
            self.assertFalse(backup.exists())

    def test_interrupted_advance_rolls_back_ref_and_worktree(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.apply(f.preview());source=f.ctx['sources'][0];old=git(source['root'],'rev-parse',source['review_ref']);tree=service.worktree_path(f.ctx,source)
            f.commit_file(0,'src/α.rs','fn changed() {}\n');plan=f.preview()
            with mock.patch.object(service,'commit_plan',side_effect=service.ServiceError('injected')):
                with self.assertRaisesRegex(service.ServiceError,'injected'):f.apply(plan)
            self.assertEqual((tree/'src/α.rs').read_text(),'fn changed() {}\n');self.assertTrue(service.intent_path(f.ctx).exists())
            service.main('recover',f.req(plan_id=plan['plan_id'],mode='rollback'))
            self.assertEqual((tree/'src/α.rs').read_text(),'fn alpha() {}\n');self.assertEqual(git(source['root'],'rev-parse',source['review_ref']),old)

    def test_pure_deletion_uses_old_baseline_evidence_and_deferred_not_revoked(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.commit_file(0,'src/α.rs','a\nb\nc\n');f.apply(f.preview())
            service.main('mark',f.req(baseline=1,revision=0,path='s1/src/α.rs',start=1,end=1,actor='Reviewer',kind='human'))
            service.main('mark',f.req(baseline=1,revision=1,path='s1/src/α.rs',start=2,end=2,actor='Reviewer',kind='deferred'))
            f.commit_file(0,'src/α.rs','c\n');result=f.apply(f.preview());record=service.main('highlight',{'_context':f.ctx,'id':result['highlight_id']})
            self.assertEqual(record['highlights'],[]);self.assertEqual(result['reopened']['newly_reopened'],1)
            self.assertEqual([(d['baseline'],d['start']) for d in record['deleted']],[(1,1)])

    def test_ignored_collision_preserves_file_and_unrelated_build_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.commit_file(0,'.gitignore','build/\n'); f.apply(f.preview())
            source=f.ctx['sources'][0];tree=service.worktree_path(f.ctx,source);(tree/'build').mkdir();(tree/'build'/'keep').write_text('local build')
            f.commit_file(0,'src/α.rs','fn safe() {}\n'); f.apply(f.preview());self.assertEqual((tree/'build'/'keep').read_text(),'local build')
            git(f.repos[0],'add','-f','--','build/keep') if (f.repos[0]/'build'/'keep').exists() else None
            (f.repos[0]/'build').mkdir(exist_ok=True);(f.repos[0]/'build'/'keep').write_text('tracked replacement');git(f.repos[0],'add','-f','build/keep');git(f.repos[0],'commit','-m','introduce tracked build file')
            plan=f.preview()
            with self.assertRaisesRegex(service.ServiceError,'conflicts'): f.apply(plan)
            self.assertEqual((tree/'build'/'keep').read_text(),'local build');self.assertTrue(service.intent_path(f.ctx).exists())

    def test_final_vector_verification_rejects_earlier_repo_external_move(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp); f.apply(f.preview());f.commit_file(0,'src/α.rs','fn changed_one() {}\n');f.commit_file(1,'notes.txt','changed two\n');plan=f.preview()
            groups=service.group_targets(plan['targets']); first=groups[0][0]; original=service.update_group; count=[0]
            def external(ctx,group,mode):
                result=original(ctx,group,mode);count[0]+=1
                if count[0]==len(groups): git(first['root'],'update-ref',first['review_ref'],first['expected_review'])
                return result
            with mock.patch.object(service,'update_group',side_effect=external):
                with self.assertRaisesRegex(service.ServiceError,'changed during advance'):f.apply(plan)
            self.assertTrue(service.intent_path(f.ctx).exists())
            with sqlite3.connect(f.ctx['ledger_path']) as con:self.assertEqual(con.execute('SELECT count(*) FROM baselines').fetchone()[0],1)

    def test_git_operation_state_blocks_materialize_and_advance(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.apply(f.preview());source=f.ctx['sources'][0];tree=service.worktree_path(f.ctx,source)
            f.commit_file(0,'src/α.rs','fn changed() {}\n');plan=f.preview()
            operation=Path(git(tree,'rev-parse','--path-format=absolute','--git-path','MERGE_HEAD'));operation.write_text('operation in progress\n')
            with self.assertRaisesRegex(service.ServiceError,'unfinished Git operation'):service.main('materialize',f.req(baseline=1,path='s1/src/α.rs'))
            with self.assertRaisesRegex(service.ServiceError,'unfinished Git operation'):f.apply(plan)
            self.assertTrue(operation.exists());self.assertEqual((tree/'src/α.rs').read_text(),'fn alpha() {}\n')

    def test_replacement_origins_deduplicate_and_mark_then_pending_restores_them(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.commit_file(0,'src/α.rs','old\n');f.apply(f.preview())
            service.main('mark',f.req(baseline=1,revision=0,path='s1/src/α.rs',start=1,end=1,actor='Reviewer',kind='human'))
            f.commit_file(0,'src/α.rs','new one\nnew two\n');f.apply(f.preview())
            f.commit_file(0,'src/α.rs','second one\nsecond two\n');result=f.apply(f.preview())
            record=service.main('highlight',{'_context':f.ctx,'id':result['highlight_id']})
            self.assertEqual(len(record['highlights']),2)
            self.assertTrue(all(len(item['origins'])==1 for item in record['highlights']))
            service.main('mark',f.req(baseline=3,revision=0,path='s1/src/α.rs',start=1,end=1,actor='Reviewer',kind='human'))
            service.main('mark',f.req(baseline=3,revision=1,path='s1/src/α.rs',start=1,end=1,actor='Reviewer',kind='pending'))
            f.commit_file(1,'notes.txt','unrelated\n');result=f.apply(f.preview())
            record=service.main('highlight',{'_context':f.ctx,'id':result['highlight_id']})
            self.assertEqual({item['start'] for item in record['highlights']},{1,2});self.assertTrue(all(len(item['origins'])==1 for item in record['highlights']))

    def test_bootstrap_rollback_then_new_tip_reuses_clean_owned_detached_worktree(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);plan=f.preview();original=service.update_group;calls=[0]
            def fail_second(ctx,group,mode):
                calls[0]+=1
                if calls[0]==2:raise service.ServiceError('injected')
                return original(ctx,group,mode)
            with mock.patch.object(service,'update_group',side_effect=fail_second):
                with self.assertRaisesRegex(service.ServiceError,'injected'):f.apply(plan)
            service.main('recover',f.req(plan_id=plan['plan_id'],mode='rollback'))
            f.commit_file(0,'src/α.rs','fn newer() {}\n');new=f.preview();result=f.apply(new)
            self.assertEqual(result['baseline'],1);tree=service.worktree_path(f.ctx,f.ctx['sources'][0]);self.assertEqual((tree/'src/α.rs').read_text(),'fn newer() {}\n')

    def test_bootstrap_external_detached_head_movement_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);plan=f.preview();original=service.update_group;calls=[0]
            def fail_second(ctx,group,mode):
                calls[0]+=1
                if calls[0]==2:raise service.ServiceError('injected')
                return original(ctx,group,mode)
            with mock.patch.object(service,'update_group',side_effect=fail_second):
                with self.assertRaisesRegex(service.ServiceError,'injected'):f.apply(plan)
            service.main('recover',f.req(plan_id=plan['plan_id'],mode='rollback'))
            newer=f.commit_file(0,'src/α.rs','fn externally_moved() {}\n');tree=service.worktree_path(f.ctx,f.ctx['sources'][0]);git(tree,'checkout','--detach',newer)
            plan=f.preview()
            with self.assertRaisesRegex(service.ServiceError,'changed externally'):f.apply(plan)
            self.assertEqual((tree/'src/α.rs').read_text(),'fn externally_moved() {}\n')

    def test_malformed_unified_diff_has_clear_validation_error(self):
        from types import SimpleNamespace
        malformed=b'diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,2 +1,2 @@\n-only one line\n'
        with mock.patch.object(service,'git',return_value=SimpleNamespace(stdout=malformed)):
            with self.assertRaisesRegex(service.ServiceError,'Invalid diff'):service.diff_hunks('/unused','a','b')

    def test_restore_identical_worktree_bytes_needs_no_manual_git_status(self):
        with tempfile.TemporaryDirectory() as tmp:
            f=Fixture(tmp);f.apply(f.preview());tree=service.worktree_path(f.ctx,f.ctx['sources'][0]);path=tree/'src/α.rs';old=path.read_bytes()
            path.write_bytes(b'external edit\n');path.write_bytes(old)
            f.commit_file(0,'src/α.rs','fn changed() {}\n');plan=f.preview();result=f.apply(plan)
            self.assertEqual(result['baseline'],2);self.assertEqual(path.read_text(),'fn changed() {}\n')
