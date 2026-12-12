#!/usr/bin/env python3
"""Project-scoped review engine. Git and SQLite operations use explicit context."""
import collections
import contextlib
import fcntl
import hashlib
import json
import os
import re
import sqlite3
import stat
import subprocess
import sys
import tempfile
import uuid
from bisect import bisect_left, bisect_right
from unidiff import PatchSet
from unidiff.errors import UnidiffParseError
from pathlib import Path

import engine as rust

MAX_BLOB = 2 * 1024 * 1024
SCHEMA = '4'

class ServiceError(ValueError):
    def __init__(self, message, code='invalid'):
        super().__init__(message)
        self.code = code

def fail(message, code='invalid'):
    raise ServiceError(message, code)

def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))

def digest(value):
    return hashlib.sha256(canonical(value).encode('utf-8')).hexdigest()

def require_context(payload):
    ctx = payload.get('_context')
    keys = ('project_id', 'ledger_id', 'ledger_path', 'data_dir', 'snapshot_root', 'config_digest', 'sources')
    if not isinstance(ctx, dict) or any(not ctx.get(key) for key in keys):
        fail('Missing project context', 'invalid_context')
    if not isinstance(ctx['sources'], list) or not ctx['sources']:
        fail('Project must contain sources', 'invalid_context')
    for key in ('project_id', 'ledger_id'):
        if not re.fullmatch(r'[A-Za-z0-9_-]+', str(ctx[key])):
            fail('Invalid project or ledger identity', 'invalid_context')
    seen = set()
    for source in ctx['sources']:
        if not isinstance(source, dict) or any(not source.get(k) for k in ('id','repository_id','root','development_ref','review_ref','include','line_policy','structure')):
            fail('Invalid source context', 'invalid_context')
        if not re.fullmatch(r'[A-Za-z0-9_-]+', str(source['id'])) or source['id'] in seen:
            fail('Invalid or duplicate source identity', 'invalid_context')
        seen.add(source['id'])
    return ctx

def git(root, args, allowed=(0,), data=None):
    result = subprocess.run(['git','-C',str(root),*args], input=data, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if result.returncode not in allowed:
        fail(result.stderr.decode('utf-8','replace').strip() or 'Git command failed', 'git_error')
    return result

def ref_value(root, ref):
    if git(root,['symbolic-ref','-q',ref],allowed=(0,1)).returncode == 0:
        fail('Owned ref must not be symbolic', 'invalid_ref')
    p = git(root,['rev-parse','--verify','--quiet','--end-of-options',ref], allowed=(0,1))
    return p.stdout.decode('ascii').strip() or None

# macOS ships these system-owned aliases at the filesystem root. Never resolve
# arbitrary configured descendants: the secure walk must inspect each one.
DARWIN_SYSTEM_PATH_ALIASES = {'/var':'/private/var','/tmp':'/private/tmp','/etc':'/private/etc'}

def trusted_darwin_path(path):
    path=Path(path).absolute()
    if sys.platform!='darwin': return path
    for alias,target in DARWIN_SYSTEM_PATH_ALIASES.items():
        try: suffix=path.relative_to(alias)
        except ValueError: continue
        try:
            link=os.lstat(alias)
            if not stat.S_ISLNK(link.st_mode): return path
            private=os.lstat('/private')
            destination=os.lstat(target)
            expected=os.path.normpath(os.path.join('/',os.readlink(alias)))
            if (link.st_uid!=0 or private.st_uid!=0 or destination.st_uid!=0 or
                not stat.S_ISDIR(private.st_mode) or not stat.S_ISDIR(destination.st_mode) or
                expected!=target):
                fail('Untrusted macOS system path alias','invalid_context')
        except OSError: fail('Cannot verify macOS system path alias','invalid_context')
        return Path(target)/suffix
    return path

def worktree_path(ctx, source):
    source=dict(source)
    root=trusted_darwin_path(ctx.get('worktree_root') or Path(ctx['data_dir'])/'review-worktrees')
    expected=root/ctx['project_id']/ctx['ledger_id']/source['source_id' if 'source_id' in source else 'id']
    supplied=source.get('worktree_path')
    if supplied and trusted_darwin_path(supplied)!=expected: fail('Review worktree path does not match project identity','invalid_context')
    return expected

def worktree_marker(ctx, source):
    return state_dir(ctx,'worktrees')/(source.get('source_id') or source['id'])

def owned_worktree(ctx,source,allow_absent=False):
    source=dict(source)
    root=Path(source['root']); path=worktree_path(ctx,source); marker=worktree_marker(ctx,source)
    identity={'project_id':ctx['project_id'],'ledger_id':ctx['ledger_id'],'source_id':source.get('source_id') or source['id'],'root':str(root.resolve()),'path':str(path),'review_ref':source['review_ref']}
    if marker.exists():
        record=load_json(marker)
        if any(record.get(key)!=value for key,value in identity.items()): fail('Review worktree ownership mismatch','invalid_context')
    elif path.exists() or path.is_symlink(): fail('Unregistered review worktree path exists','invalid_context')
    elif allow_absent: return None
    else: fail('Owned review worktree is missing','needs_recovery')
    if not path.exists():
        if allow_absent: return None
        fail('Owned review worktree is missing','needs_recovery')
    if path.is_symlink() or path.resolve()!=path: fail('Review worktree path contains a symlink','invalid_context')
    common=lambda p: Path(git(p,['rev-parse','--path-format=absolute','--git-common-dir']).stdout.decode().strip()).resolve()
    if common(path)!=common(root): fail('Review worktree belongs to another repository','invalid_context')
    if any(ord(c)<32 or c in (chr(92),chr(34)) for c in str(path)): fail('Review worktree path cannot be safely verified','invalid_context')
    registrations=git(root,['-c','core.quotePath=false','worktree','list','--porcelain']).stdout.decode('utf-8','strict').splitlines()
    if 'worktree '+str(path) not in registrations: fail('Review worktree is not registered','invalid_context')
    actual=git(path,['rev-parse','--show-toplevel']).stdout.decode().strip()
    if Path(actual).resolve()!=path: fail('Review worktree registration mismatch','invalid_context')
    return path

def require_not_checked_out(ctx,source):
    root=source['root']; ref=source['review_ref']; expected=worktree_path(ctx,source)
    # Git quotes unusual path names in porcelain; compare using its registration via
    # common git directory and verify the single allowed worktree below.
    entries=git(root,['worktree','list','--porcelain']).stdout.decode('utf-8','surrogateescape').split('\n\n')
    for entry in entries:
        lines=entry.splitlines()
        if 'branch '+ref not in lines: continue
        path=owned_worktree(ctx,source)
        if path!=expected or git(path,['symbolic-ref','-q','HEAD'],allowed=(0,1)).stdout.decode().strip()!=ref:
            fail('Review ref is checked out in a foreign worktree','invalid_ref')
        # A branch cannot normally be checked out twice; reject registration anomalies.
        if len([e for e in entries if 'branch '+ref in e.splitlines()])!=1:
            fail('Review ref has multiple checkouts','invalid_ref')

def refresh_worktree_state(path):
    for name in ('MERGE_HEAD','CHERRY_PICK_HEAD','REVERT_HEAD','REBASE_HEAD','rebase-apply','rebase-merge','sequencer','BISECT_LOG','MERGE_AUTOSTASH'):
        operation=git(path,['rev-parse','--path-format=absolute','--git-path',name]).stdout.decode('utf-8').strip()
        if Path(operation).exists(): fail('Review worktree has an unfinished Git operation','worktree_dirty')
    flags=git(path,['ls-files','-v','-z']).stdout.split(b'\0')
    if any(entry and not entry.startswith(b'H ') for entry in flags): fail('Review worktree has skip-worktree or assume-unchanged entries','worktree_dirty')
    # Refresh only index stat metadata; never change staged content or worktree files.
    if git(path,['update-index','-q','--refresh'],allowed=(0,1)).returncode:
        fail('Review worktree has modified or conflicted files','worktree_dirty')
    if git(path,['diff-files','--quiet'],allowed=(0,1)).returncode:
        fail('Review worktree has modified or conflicted files','worktree_dirty')

def require_clean_worktree(path,commit):
    refresh_worktree_state(path)
    tree=git(path,['rev-parse',commit+'^{tree}']).stdout.strip()
    index=git(path,['write-tree']).stdout.strip()
    if index!=tree: fail('Review worktree has staged or conflicted files','worktree_dirty')

def move_worktree(path,old,new):
    require_clean_worktree(path,old)
    target=git(path,['ls-tree','-r','--name-only','-z','--full-tree',new]).stdout.split(b'\0')
    untracked=git(path,['ls-files','--others','-z','--exclude-standard']).stdout.split(b'\0')
    ignored=git(path,['ls-files','--others','--ignored','-z','--exclude-standard']).stdout.split(b'\0')
    for u in (x for x in untracked+ignored if x):
        if any(t and (u==t or u.startswith(t+b'/') or t.startswith(u+b'/')) for t in target):
            fail('Untracked or ignored path conflicts with target baseline','worktree_dirty')
    git(path,['read-tree','-u','-m',old,new])
    require_clean_worktree(path,new)

def provision_worktree(ctx,target):
    path=worktree_path(ctx,target); marker=worktree_marker(ctx,target)
    existing=owned_worktree(ctx,target,allow_absent=True)
    if existing:return existing
    identity={'project_id':ctx['project_id'],'ledger_id':ctx['ledger_id'],'source_id':target['source_id'],'root':str(Path(target['root']).resolve()),'path':str(path),'review_ref':target['review_ref']}
    fd=ensure_dir_nofollow(path.parent); os.close(fd)
    if path.exists() or path.is_symlink(): fail('Unregistered review worktree path exists','invalid_context')
    if not marker.exists():
        identity.update(provision_commit=target['commit_id'],operation_id=target.get('plan_id'))
        atomic_json(marker,identity)
    git(target['root'],['worktree','add','--detach',str(path),target['commit_id']])
    return owned_worktree(ctx,target)

def direct_commit(root, ref):
    if git(root,['symbolic-ref','-q',ref],allowed=(0,1)).returncode == 0:
        fail('Development ref must not be symbolic', 'invalid_ref')
    p = git(root,['rev-parse','--verify','--end-of-options',ref+'^{commit}'])
    commit=p.stdout.decode('ascii').strip()
    if ref_value(root,ref)!=commit: fail('Development ref must directly name a commit','invalid_ref')
    return commit

def git_blob(root, oid):
    if not isinstance(oid,str) or not re.fullmatch(r'(?:[0-9a-f]{40}|[0-9a-f]{64})',oid): fail('Invalid Git blob identity','ledger_mismatch')
    return git(root,['cat-file','blob',oid]).stdout

def glob_regex(pattern):
    out=''; i=0
    while i<len(pattern):
        c=pattern[i]
        if c=='*':
            if i+1<len(pattern) and pattern[i+1]=='*' and (i==0 or pattern[i-1]=='/') and (i+2==len(pattern) or pattern[i+2]=='/'):
                i+=2
                if i<len(pattern) and pattern[i]=='/': out+='(?:.*/)?'; i+=1
                else: out+='.*'
                continue
            out+='[^/]*'
        elif c=='?': out+='[^/]'
        else: out+=re.escape(c)
        i+=1
    return re.compile('^'+out+'$')

def in_scope(path, source):
    return any(glob_regex(p).fullmatch(path) for p in source['include']) and not any(glob_regex(p).fullmatch(path) for p in source.get('exclude',[]))

def split_lines(data):
    text=data.decode('utf-8','strict')
    return text, rust.text_lines(text)

def scope_of(source):
    return {key:source.get(key, [] if key=='exclude' else None) for key in ('include','exclude','line_policy','structure')}

def classify(data, path, source):
    text, lines = split_lines(data)
    is_rust=path.endswith('.rs')
    language='rust' if is_rust else 'text'
    policy=source['line_policy']; structure=source['structure']
    if policy=='text-v1': eligible=[n for n,line in enumerate(lines,1) if line.strip()]
    elif policy=='rust-production-v1': eligible=rust.eligible(data)
    else: fail('Unsupported line policy', 'invalid_context')
    units=[]; notice=None
    if structure=='rust' or (structure=='auto' and is_rust):
        try:
            if policy=='rust-production-v1': units=rust.extract_units(data)
            else:
                tree, source_lines, _, _=rust.parse_source(data)
                units=rust._extract(tree,data,source_lines,eligible,set())
        except ValueError:
            if policy=='rust-production-v1': raise
            notice='Rust structure unavailable; showing lines only.'
    elif structure not in ('off','auto'):
        fail('Unsupported structure mode', 'invalid_context')
    return {'eligible':eligible,'units':units,'line_count':len(lines),'language':language,'notice':notice}

def enumerate_source(source, commit):
    root=source['root']; p=git(root,['ls-tree','-r','-z','--full-tree',commit]); files=[]; skipped=[]
    for raw in p.stdout.split(b'\0'):
        if not raw: continue
        meta, rawpath=raw.split(b'\t',1); mode,kind,oid=meta.split(b' ',2)
        try: path=rawpath.decode('utf-8','strict')
        except UnicodeDecodeError:
            skipped.append({'path':rawpath.decode('utf-8','replace'),'reason':'non-UTF-8 path'}); continue
        if not in_scope(path,source): continue
        if mode not in (b'100644',b'100755') or kind!=b'blob':
            skipped.append({'path':path,'reason':'not a regular file'}); continue
        oid=oid.decode('ascii')
        size=int(git(root,['cat-file','-s',oid]).stdout)
        if size>MAX_BLOB: skipped.append({'path':path,'reason':'file exceeds 2 MiB'}); continue
        data=git_blob(root,oid)
        if b'\0' in data: skipped.append({'path':path,'reason':'binary file'}); continue
        try: info=classify(data,path,source)
        except UnicodeDecodeError:
            skipped.append({'path':path,'reason':'non-UTF-8 file'}); continue
        files.append({'path':source['id']+'/'+path,'source_id':source['id'],'repo_path':path,'blob':oid,**info})
    return files,skipped

ANNOTATION_SQL = (
    'CREATE TABLE annotations(id TEXT PRIMARY KEY, baseline INTEGER NOT NULL, path TEXT NOT NULL, ranges TEXT NOT NULL, actor TEXT NOT NULL, comment TEXT NOT NULL, excerpt TEXT NOT NULL, request_hash TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, deleted INTEGER NOT NULL DEFAULT 0, created TEXT DEFAULT CURRENT_TIMESTAMP, updated TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(baseline,path) REFERENCES files(baseline,path))',
    'CREATE TABLE annotation_events(id INTEGER PRIMARY KEY, annotation_id TEXT NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, payload TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(annotation_id) REFERENCES annotations(id))',
)

SCHEMA_SQL='''
PRAGMA foreign_keys=ON;
CREATE TABLE baselines(id INTEGER PRIMARY KEY, commit_id TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP, revision INTEGER NOT NULL DEFAULT 0, vector_id TEXT, vector_json TEXT);
CREATE TABLE files(baseline INTEGER NOT NULL, path TEXT NOT NULL, blob TEXT NOT NULL, eligible TEXT NOT NULL, units_cached INTEGER NOT NULL DEFAULT 0, source_id TEXT, repo_path TEXT, line_count INTEGER, language TEXT, notice TEXT, PRIMARY KEY(baseline,path), FOREIGN KEY(baseline) REFERENCES baselines(id));
CREATE TABLE units(baseline INTEGER NOT NULL, path TEXT NOT NULL, ord INTEGER NOT NULL, parent INTEGER, kind TEXT NOT NULL, name TEXT NOT NULL, owner TEXT NOT NULL, visibility TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, lines TEXT NOT NULL, doc TEXT NOT NULL, header TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(baseline,path,ord), FOREIGN KEY(baseline,path) REFERENCES files(baseline,path));
CREATE TABLE marks(baseline INTEGER NOT NULL, path TEXT NOT NULL, line INTEGER NOT NULL, kind TEXT NOT NULL, PRIMARY KEY(baseline,path,line));
CREATE TABLE flags(baseline INTEGER NOT NULL, path TEXT NOT NULL, PRIMARY KEY(baseline,path));
CREATE TABLE staged_ranges(id INTEGER PRIMARY KEY, baseline INTEGER NOT NULL, path TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, actor TEXT NOT NULL, note TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(baseline,path) REFERENCES files(baseline,path));
CREATE TABLE events(id INTEGER PRIMARY KEY, created TEXT DEFAULT CURRENT_TIMESTAMP, baseline INTEGER NOT NULL, path TEXT NOT NULL, start INTEGER, end INTEGER, kind TEXT, actor TEXT, note TEXT);
CREATE TABLE metadata(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE baseline_sources(baseline INTEGER NOT NULL,source_id TEXT NOT NULL,repository_id TEXT NOT NULL,commit_id TEXT NOT NULL,object_format TEXT NOT NULL,scope_json TEXT NOT NULL,review_ref TEXT NOT NULL,root TEXT NOT NULL,PRIMARY KEY(baseline,source_id),FOREIGN KEY(baseline) REFERENCES baselines(id));
CREATE TABLE applied_plans(plan_id TEXT PRIMARY KEY,baseline INTEGER NOT NULL,created TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE highlight_sets(id TEXT PRIMARY KEY, baseline INTEGER NOT NULL, payload TEXT NOT NULL, created TEXT DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY(baseline) REFERENCES baselines(id));
CREATE TABLE pending_evidence(baseline INTEGER NOT NULL,path TEXT NOT NULL,line INTEGER NOT NULL,origins TEXT NOT NULL,PRIMARY KEY(baseline,path,line));
'''

def db_open(ctx, write=False, create=False):
    path=Path(ctx['ledger_path'])
    if not path.exists():
        if not create: return None
        path.parent.mkdir(parents=True,exist_ok=True)
        fd=os.open(path,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600); os.close(fd)
        con=sqlite3.connect(path,timeout=30); con.row_factory=sqlite3.Row
        con.executescript(SCHEMA_SQL)
        for statement in ANNOTATION_SQL: con.execute(statement)
        con.executemany('INSERT INTO metadata(key,value) VALUES(?,?)', [('schema',SCHEMA),('project_id',ctx['project_id']),('ledger_id',ctx['ledger_id'])]); con.commit()
        return con
    con=sqlite3.connect(path.resolve().as_uri()+('?mode=rw' if write else '?mode=ro'),uri=True,timeout=30); con.row_factory=sqlite3.Row
    try:
        meta={r['key']:r['value'] for r in con.execute('SELECT key,value FROM metadata')}
        if meta.get('schema') not in ('2','3',SCHEMA) or meta.get('project_id')!=ctx['project_id'] or meta.get('ledger_id')!=ctx['ledger_id']:
            fail('Ledger schema or identity mismatch', 'ledger_mismatch')
        if meta.get('schema')!=SCHEMA and write: fail('Ledger requires explicit offline schema upgrade','upgrade_required')
        required={'baselines':{'vector_id','vector_json'},'files':{'source_id','repo_path','line_count','language','notice'},'baseline_sources':{'source_id','commit_id'},'applied_plans':{'plan_id','baseline'}}
        if meta.get('schema')==SCHEMA:
            required.update({'annotations':{'id','baseline','path','ranges','version','deleted','request_hash','excerpt'},'annotation_events':{'annotation_id','payload'}})
        for table,cols in required.items():
            if not cols.issubset({row['name'] for row in con.execute('PRAGMA table_info('+table+')')}): fail('Unsupported ledger schema','ledger_mismatch')
        con.execute('PRAGMA foreign_keys=ON')
        return con
    except Exception:
        con.close(); raise

def current_baseline(con):
    return con.execute('SELECT * FROM baselines ORDER BY id DESC LIMIT 1').fetchone() if con else None

def state_dir(ctx, kind):
    return Path(ctx['data_dir'])/kind/ctx['project_id']/ctx['ledger_id']

def intent_path(ctx):
    return state_dir(ctx,'intents')/'pending.json'

def atomic_json(path, value):
    path.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(prefix='.tmp-',dir=path.parent)
    try:
        with os.fdopen(fd,'w',encoding='utf-8') as out:
            os.fchmod(out.fileno(),0o600); out.write(canonical(value)); out.flush(); os.fsync(out.fileno())
        os.replace(tmp,path)
        parent=os.open(path.parent,os.O_RDONLY)
        try: os.fsync(parent)
        finally: os.close(parent)
    except BaseException:
        if os.path.exists(tmp): os.unlink(tmp)
        raise

def load_json(path):
    with open(path,encoding='utf-8') as inp: return json.load(inp)

@contextlib.contextmanager
def project_lock(ctx):
    directory=state_dir(ctx,'locks'); directory.mkdir(parents=True,exist_ok=True)
    with open(directory/'project.lock','a+b') as f:
        fcntl.flock(f,fcntl.LOCK_EX)
        try: yield
        finally: fcntl.flock(f,fcntl.LOCK_UN)

def require_digest(ctx,x):
    if x.get('config_digest')!=ctx['config_digest']: fail('Configuration changed; reload before writing','stale_config')

def require_revision(current,x):
    actual_id=current['id'] if current else None; actual_rev=current['revision'] if current else None
    if 'baseline' not in x or 'revision' not in x or (current is not None and (type(x['baseline']) is not int or type(x['revision']) is not int)) or x.get('baseline')!=actual_id or x.get('revision')!=actual_rev:
        fail('Review state changed; reload before marking','stale_revision')

def source_map(ctx): return {s['id']:s for s in ctx['sources']}

def source_vector(con, baseline):
    return [dict(row) for row in con.execute('SELECT * FROM baseline_sources WHERE baseline=? ORDER BY source_id',(baseline,))] if baseline else []

def require_owned_refs(ctx,con,baseline):
    for source in source_vector(con,baseline):
        review=ref_value(source['root'],source['review_ref'])
        require_not_checked_out(ctx,source)
        ref_value(source['root'],retention_ref(ctx,source))
        path=owned_worktree(ctx,source)
        head=git(path,['symbolic-ref','-q','HEAD'],allowed=(0,1))
        if head.returncode or head.stdout.decode().strip()!=source['review_ref']: fail('Review worktree branch mismatch','needs_recovery')
        require_clean_worktree(path,source['commit_id'])
        if review!=source['commit_id']:
            fail('Review ref does not match the current baseline; reload before writing','ref_mismatch')

def vector_id(sources):
    return digest([{'source_id':s['source_id'],'repository_id':s['repository_id'],'commit_id':s['commit_id'],'scope_json':s['scope_json'],'review_ref':s['review_ref']} for s in sorted(sources,key=lambda item:item['source_id'])])

def baseline_view(con,row):
    if not row: return None
    sources=source_vector(con,row['id']); result=dict(row)
    result.update(vector=len(sources)>1,vector_id=row['vector_id'],sources=sources)
    return result

def registration_path(ctx):
    return Path(ctx['data_dir'])/'projects'/ctx['project_id']/'registration.json'

def registration(ctx):
    path=registration_path(ctx)
    if not path.exists(): return None
    item=load_json(path)
    if item.get('project_id')!=ctx['project_id'] or item.get('ledger_id')!=ctx['ledger_id'] or item.get('ledger_path')!=str(Path(ctx['ledger_path']).resolve()):
        fail('Project registration identity mismatch','ledger_mismatch')
    return item

def ensure_registration(ctx, initialized=False):
    item=registration(ctx)
    if item is None:
        item={'project_id':ctx['project_id'],'ledger_id':ctx['ledger_id'],'ledger_path':str(Path(ctx['ledger_path']).resolve()),'initialized':False}
    if initialized: item['initialized']=True
    atomic_json(registration_path(ctx),item)
    return item

def open_existing(ctx,write=False):
    item=registration(ctx)
    if not Path(ctx['ledger_path']).exists():
        if item and item.get('initialized'): fail('Initialized project ledger is missing','ledger_missing')
        return None
    if item is None: fail('Project ledger has no registration','ledger_mismatch')
    return db_open(ctx,write=write)

def assert_identity(ctx,x):
    if x.get('project_id')!=ctx['project_id'] or x.get('ledger_id')!=ctx['ledger_id']:
        fail('Project or ledger identity changed; reload','identity_mismatch')
    require_digest(ctx,x)

def operation_status(ctx,x):
    plan_id=valid_plan_id(x.get('plan_id'))
    receipt=state_dir(ctx,'operations')/(plan_id+'.json')
    con=open_existing(ctx)
    try:
        if receipt.exists():
            saved=load_json(receipt)
            if saved.get('project_id')!=ctx['project_id'] or saved.get('ledger_id')!=ctx['ledger_id']: fail('Operation identity mismatch','ledger_mismatch')
            return {'plan_id':plan_id,'status':'complete','baseline':saved['result']['baseline']}
        if con:
            row=con.execute('SELECT baseline FROM applied_plans WHERE plan_id=?',(plan_id,)).fetchone()
            if row: return {'plan_id':plan_id,'status':'complete','baseline':row['baseline']}
        if intent_path(ctx).exists():
            intent=load_json(intent_path(ctx))
            if intent.get('plan_id')==plan_id: return {'plan_id':plan_id,'status':'needs_recovery'}
        if (state_dir(ctx,'plans')/(plan_id+'.json')).exists(): return {'plan_id':plan_id,'status':'previewed'}
        return {'plan_id':plan_id,'status':'unknown'}
    finally:
        if con: con.close()

def valid_plan_id(value):
    try:
        parsed=uuid.UUID(str(value))
        if str(parsed)!=str(value): raise ValueError()
    except (ValueError,TypeError,AttributeError): fail('Invalid plan ID','invalid_plan')
    return str(value)

def bindings(ctx):
    con=open_existing(ctx)
    try:
        rows=[]; seen=set()
        if con:
            for row in con.execute('SELECT source_id,repository_id,root,review_ref,commit_id FROM baseline_sources ORDER BY baseline DESC'):
                item=dict(row); key=tuple(item[k] for k in ('source_id','repository_id','root','review_ref'))
                if key not in seen: seen.add(key); rows.append(item)
        return {'review_refs':rows,'needs_recovery':intent_path(ctx).exists()}
    finally:
        if con: con.close()

def source_metadata(source, commit):
    fmt=git(source['root'],['rev-parse','--show-object-format']).stdout.decode('ascii').strip()
    policy=scope_of(source)
    policy['implementation']='review-tracker-v2'; policy['development_ref']=source['development_ref']; policy['max_blob_bytes']=MAX_BLOB
    policy['regular_modes']=['100644','100755']; policy['encoding']='utf-8'; policy['line_separator']='LF'
    return {'source_id':source['id'],'repository_id':source['repository_id'],'commit_id':commit,'object_format':fmt,'scope_json':canonical(policy),'review_ref':source['review_ref'],'root':str(Path(source['root']).resolve())}

def development(ctx,con,current):
    old={r['source_id']:r for r in source_vector(con,current['id'])} if current else {}
    result=[]
    for source in ctx['sources']:
        tip=direct_commit(source['root'],source['development_ref']); item=source_metadata(source,tip)
        prev=old.get(source['id']); ahead=0
        if prev:
            proc=git(source['root'],['rev-list','--count',prev['commit_id']+'..'+tip])
            ahead=int(proc.stdout.decode('ascii').strip() or '0')
        status=git(source['root'],['--no-optional-locks','status','--porcelain','-z','--untracked-files=all']).stdout
        item.update(ahead=ahead,dirty=bool(status),ref_matches=ref_value(source['root'],source['review_ref'])==(prev['commit_id'] if prev else None))
        result.append(item)
    owned_ok=all(ref_value(item['root'],item['review_ref'])==item['commit_id'] for item in old.values())
    vid=vector_id(result); return {'commit_id':result[0]['commit_id'] if len(result)==1 else vid,'ahead':sum(x['ahead'] for x in result),'dirty':any(x['dirty'] for x in result),'ref_matches':owned_ok and all(x['ref_matches'] for x in result),'sources':result,'vector':len(result)>1,'vector_id':vid}

def show_status(ctx):
    con=open_existing(ctx)
    try:
        baseline=current_baseline(con); files=[]; stages=[]; activity=[]
        if baseline:
            for row in con.execute('SELECT * FROM files WHERE baseline=? ORDER BY path',(baseline['id'],)):
                marks={r['line']:r['kind'] for r in con.execute('SELECT line,kind FROM marks WHERE baseline=? AND path=?',(baseline['id'],row['path']))}
                counts=collections.Counter(marks.values())
                units=load_units(con,baseline['id'],row['path'],ctx); sig=rust.signature_counts(units,marks)
                files.append({'path':row['path'],'source_id':row['source_id'],'repo_path':row['repo_path'],'total':len(json.loads(row['eligible'])),'human':counts['human'],'agent':counts['agent'],'deferred':counts['deferred'],'flag':False,'sig_total':sig['total'],'sig_human':sig['human'],'sig_agent':sig['agent'],'sig_deferred':sig['deferred']})
            stages=[dict(row) for row in con.execute('SELECT * FROM staged_ranges ORDER BY id')]
            activity=rust.review_activity(con)
        schema=con.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()['value'] if con else SCHEMA
        upgrade_needed=schema!=SCHEMA
        annotations=[annotation_view(con,row) for row in con.execute('SELECT * FROM annotations WHERE deleted=0 ORDER BY created DESC,id')] if con and schema==SCHEMA else []
        dev=development(ctx,con,baseline)
        old={s['source_id']:s for s in source_vector(con,baseline['id'])} if baseline else {}
        scope_pending=bool(baseline) and (set(old)!={s['source_id'] for s in dev['sources']} or any(s['source_id'] not in old or any(s[k]!=old[s['source_id']][k] for k in ('repository_id','scope_json','review_ref')) for s in dev['sources']))
        dev['scope_pending']=scope_pending
        pending=load_json(intent_path(ctx)) if intent_path(ctx).exists() else None
        recovery={'plan_id':pending['plan_id'],'phase':pending.get('phase','prepared')} if pending else None
        last_advance=None
        if baseline and schema!='2':
            last=con.execute('SELECT h.id,h.payload FROM highlight_sets h JOIN applied_plans a ON a.plan_id=h.id WHERE a.baseline=?',(baseline['id'],)).fetchone()
            if last: last_advance={'highlight_id':last['id'],'reopened':json.loads(last['payload']).get('reopened',{})}
        return {'annotations':annotations,'schema':schema,'last_advance':last_advance,'project_id':ctx['project_id'],'project_name':ctx.get('project_name',''),'ledger_id':ctx['ledger_id'],'config_digest':ctx['config_digest'],'baseline':baseline_view(con,baseline),'development':dev,'files':files,'staged':stages,'activity':activity,'scope_pending':scope_pending,'needs_recovery':bool(pending),'recovery':recovery,'upgrade_required':upgrade_needed}
    finally:
        if con: con.close()

def load_units(con,baseline,path,ctx=None):
    file=con.execute('SELECT * FROM files WHERE baseline=? AND path=?',(baseline,path)).fetchone()
    if file and not file['units_cached'] and ctx is not None:
        _,root=source_for_file(ctx,con,file)
        return rust.extract_units(git_blob(root,file['blob']))
    result=[]
    for row in con.execute('SELECT ord,parent,kind,name,owner,visibility,start,end,lines,doc,header,body FROM units WHERE baseline=? AND path=? ORDER BY ord',(baseline,path)):
        item=dict(row); item['lines']=json.loads(item['lines']); result.append(item)
    return result

def rename_map(root,old,new):
    raw=git(root,['diff','-M','--name-status','-z','--no-ext-diff','--no-textconv',old,new]).stdout.split(b'\0'); index=0; result={}
    while index<len(raw) and raw[index]:
        status=raw[index].decode('ascii'); index+=1
        if status.startswith(('R','C')):
            a,b=raw[index],raw[index+1]; index+=2
            try: a=a.decode('utf-8','strict'); b=b.decode('utf-8','strict')
            except UnicodeDecodeError: continue
            if status.startswith('R'): result[b]=a
        else: index+=1
    return result

def diff_details(root,old,new):
    data=git(root,['diff','--no-ext-diff','--no-textconv','--no-color','--histogram','-U0',old,new],allowed=(0,1)).stdout
    try:
        patch=PatchSet(data.decode('utf-8','strict'))
        if len(patch)!=1 or patch[0].is_binary_file: fail('Binary or invalid diff cannot be mapped')
        return [(h.source_start,h.source_length,h.target_start,h.target_length) for h in patch[0]]
    except (UnicodeDecodeError,ValueError,UnidiffParseError) as exc: fail('Invalid diff: '+str(exc))

def diff_hunks(root,old,new):
    return [(a,b,d) for a,b,c,d in diff_details(root,old,new)]

def make_preview(ctx,x):
    assert_identity(ctx,x)
    if intent_path(ctx).exists(): fail('An advance requires recovery','needs_recovery')
    con=open_existing(ctx)
    try:
        current=current_baseline(con); require_revision(current,x)
        if con and con.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()['value']!=SCHEMA: fail('Ledger requires explicit offline schema upgrade','upgrade_required')
        if current: require_owned_refs(ctx,con,current['id'])
        oldsources={r['source_id']:r for r in source_vector(con,current['id'])} if current else {}
        oldfiles={(r['source_id'],r['repo_path']):dict(r) for r in con.execute('SELECT * FROM files WHERE baseline=?',(current['id'],))} if current else {}
        marks=collections.defaultdict(dict); flags=set(); staged=[]
        if current:
            for row in con.execute('SELECT path,line,kind FROM marks WHERE baseline=?',(current['id'],)): marks[row['path']][row['line']]=row['kind']
            flags={r['path'] for r in con.execute('SELECT path FROM flags WHERE baseline=?',(current['id'],))}
            staged=[dict(r) for r in con.execute('SELECT * FROM staged_ranges WHERE baseline=?',(current['id'],))]
        pending=collections.defaultdict(dict); deleted=[]
        if current:
            for row in con.execute('SELECT path,line,origins FROM pending_evidence WHERE baseline=?',(current['id'],)):
                if marks[row['path']].get(row['line']) not in ('human','agent'): pending[row['path']][row['line']]=json.loads(row['origins'])
            previous=con.execute('SELECT payload FROM highlight_sets WHERE baseline=? AND id IN (SELECT plan_id FROM applied_plans WHERE baseline=?)',(current['id'],current['id'])).fetchone()
            if previous: deleted=json.loads(previous['payload']).get('deleted',[])
        targets=[]; candidates=[]; skipped=[]; reopened=[]; kept_old=set(); counts={'added':0,'removed':0,'carried':0,'reopened':0,'context':0,'staged_ranges':0}
        for source in ctx['sources']:
            root=source['root']; require_not_checked_out(ctx,source); tip=direct_commit(root,source['development_ref']); old=oldsources.get(source['id']); review=ref_value(root,source['review_ref'])
            if old:
                if old['repository_id']!=source['repository_id'] or old['review_ref']!=source['review_ref']: fail('Source identity or review ref changed','invalid_context')
                if review!=old['commit_id']: fail('Review ref does not match the current baseline','ref_mismatch')
                if git(root,['merge-base','--is-ancestor',old['commit_id'],tip],allowed=(0,1)).returncode: fail('Development history was rewritten','non_fast_forward')
            elif review is not None: fail('Review ref already exists for an uninitialized source','ref_mismatch')
            info=source_metadata(source,tip); info.update(development_ref=source['development_ref'],expected_review=review,old_commit=old['commit_id'] if old else None,worktree_path=str(worktree_path(ctx,source)))
            targets.append(info)
            files,omitted=enumerate_source(source,tip)
            skipped.extend({'source_id':source['id'],**item} for item in omitted)
            renames=rename_map(root,old['commit_id'],tip) if old and old['commit_id']!=tip else {}
            for item in files:
                key=(source['id'],renames.get(item['repo_path'],item['repo_path'])); prior=oldfiles.get(key)
                item['marks']={}; item['staged']=[]; item['flag']=False; item['pending']={}
                if not prior: counts['added']+=1; candidates.append(item); continue
                # Preserve legacy alias if imported, and preserve identity across renames only for the old file when unchanged path.
                if prior['repo_path']==item['repo_path']: item['path']=prior['path']
                kept_old.add(prior['path']); valid=set(item['eligible']); oldmask=set(json.loads(prior['eligible'])); changed=prior['blob']!=item['blob']; details=diff_details(root,prior['blob'],item['blob']) if changed else []; hunks=[(a,b,d) for a,b,c,d in details]
                lost=0
                for line,kind in marks[prior['path']].items():
                    mapped=rust.map_line(line,hunks) if changed else line
                    if mapped is not None and mapped in valid: item['marks'][str(mapped)]=kind; counts['carried']+=1
                    else:
                        if kind in ('human','agent'): counts['reopened']+=1
                        lost+=1
                def preserve_evidence(line,origins,newly):
                    mapped=rust.map_line(line,hunks) if changed else line
                    if mapped is not None and mapped in valid:
                        for target_line in [mapped]: item['pending'].setdefault(str(target_line),[]).extend(origins)
                        return
                    hunk=next((h for h in details if h[1] and h[0]<=line<h[0]+h[1]),None)
                    targets=[n for n in range(hunk[2],hunk[2]+hunk[3]) if n in valid] if hunk else []
                    if targets:
                        for n in targets: item['pending'].setdefault(str(n),[]).extend(origins)
                    else: deleted.append({'baseline':current['id'],'file':prior['path'],'start':line,'end':line,'origins':origins})
                for line,origins in pending[prior['path']].items(): preserve_evidence(line,origins,False)
                revoked=0
                for line,kind in marks[prior['path']].items():
                    if kind not in ('human','agent'): continue
                    mapped=rust.map_line(line,hunks) if changed else line
                    if mapped is None or mapped not in valid:
                        revoked+=1; preserve_evidence(line,[{'baseline':current['id'],'file':prior['path'],'line':line,'kind':kind,'type':'revoked'}],True)
                if revoked: reopened.append({'path':item['path'],'count':revoked})
                structure_changed=not changed and canonical(load_units(con,current['id'],prior['path'],ctx))!=canonical(item['units'])
                item['flag']=False
                if item['flag']: counts['context']+=1
                for entry in staged:
                    if entry['path']!=prior['path']: continue
                    survivors=[]
                    for line in oldmask:
                        if entry['start']<=line<=entry['end']:
                            mapped=rust.map_line(line,hunks) if changed else line
                            if mapped is not None and mapped in valid: survivors.append(mapped)
                    for start,end in rust.contiguous(survivors): item['staged'].append({'start':start,'end':end,'actor':entry['actor'],'note':entry['note']}); counts['staged_ranges']+=1
                candidates.append(item)
        for prior in oldfiles.values():
            if prior['path'] not in kept_old:
                counts['removed']+=1; counts['reopened']+=sum(kind in ('human','agent') for kind in marks[prior['path']].values())
                reviewed=[(n,k) for n,k in marks[prior['path']].items() if k in ('human','agent')]
                for n,k in reviewed: deleted.append({'baseline':current['id'],'file':prior['path'],'start':n,'end':n,'origins':[{'baseline':current['id'],'file':prior['path'],'line':n,'kind':k,'type':'revoked'}]})
                for n,origins in pending[prior['path']].items(): deleted.append({'baseline':current['id'],'file':prior['path'],'start':n,'end':n,'origins':origins})
                if reviewed: reopened.append({'path':prior['path'],'count':len(reviewed)})
        vid=vector_id(targets); plan_id=str(uuid.uuid4())
        for target in targets: target['plan_id']=plan_id
        plan={'plan_id':plan_id,'project_id':ctx['project_id'],'ledger_id':ctx['ledger_id'],'config_digest':ctx['config_digest'],'baseline':current['id'] if current else None,'revision':current['revision'] if current else None,'vector_id':vid,'targets':targets,'files':candidates,'counts':counts,'skipped':skipped,'reopened':reopened,'deleted':deleted,'noop':bool(current and current['vector_id']==vid)}
        atomic_json(state_dir(ctx,'plans')/(plan_id+'.json'),plan)
        return {'plan_id':plan_id,'targets':targets,'counts':counts,'scope':{'files':len(candidates),'sources':len(targets)},'skipped':skipped,'notices':[{'source_id':item['source_id'],'path':item['repo_path'],'message':item['notice']} for item in candidates if item['notice']],'baseline':plan['baseline'],'revision':plan['revision'],'noop':plan['noop']}
    finally:
        if con: con.close()

def plan_file(ctx,plan_id): return state_dir(ctx,'plans')/(valid_plan_id(plan_id)+'.json')

def read_plan(ctx,plan_id):
    path=plan_file(ctx,plan_id)
    if not path.exists(): fail('Advance plan not found','invalid_plan')
    plan=load_json(path)
    if plan.get('plan_id')!=plan_id or plan.get('project_id')!=ctx['project_id'] or plan.get('ledger_id')!=ctx['ledger_id'] or plan.get('config_digest')!=ctx['config_digest']:
        fail('Advance plan does not match project configuration','invalid_plan')
    return plan

def retention_ref(ctx,target):
    return f"refs/review-tracker/{ctx['project_id']}/{ctx['ledger_id']}/{target['source_id']}/commits/{target['commit_id']}"

def group_targets(targets):
    groups={}
    for item in targets:
        root=item['root']; common=git(root,['rev-parse','--path-format=absolute','--git-common-dir']).stdout.decode('utf-8').strip()
        groups.setdefault(str(Path(common).resolve()),[]).append(item)
    return [groups[key] for key in sorted(groups)]

def old_is_bootstrap(target): return target['expected_review'] is None

def update_group(ctx,group,mode):
    root=group[0]['root']; commands=['start']; new_count=0; verified={}
    def verify(ref,oid):
        if ref in verified:
            if verified[ref]!=oid: fail('Conflicting ref expectations','invalid_context')
            return
        verified[ref]=oid; commands.append(f'verify {ref} {oid}')
    for target in group:
        require_not_checked_out(ctx,target)
        if not target['review_ref'].startswith('refs/heads/'): fail('Review worktree requires refs/heads; explicit ref migration is required','invalid_ref')
        tree=provision_worktree(ctx,target) if old_is_bootstrap(target) else owned_worktree(ctx,target)
        head=git(tree,['symbolic-ref','-q','HEAD'],allowed=(0,1))
        if head.returncode==0 and head.stdout.decode().strip()!=target['review_ref']: fail('Review worktree branch mismatch','needs_recovery')
        if head.returncode!=0 and target['expected_review'] is not None: fail('Review worktree unexpectedly detached','needs_recovery')
        refresh_worktree_state(tree)
        index=git(tree,['write-tree']).stdout.strip()
        new_tree=git(tree,['rev-parse',target['commit_id']+'^{tree}']).stdout.strip()
        old_commit=target['expected_review']
        if old_commit is None:
            old_commit=git(tree,['rev-parse','--verify','HEAD^{commit}']).stdout.decode('ascii').strip()
            marker=worktree_marker(ctx,target); record=load_json(marker)
            allowed={record.get('provision_commit')}
            if record.get('pending_operation')==target.get('plan_id'): allowed.add(record.get('pending_commit'))
            if old_commit not in allowed: fail('Detached review worktree commit was changed externally','needs_recovery')
            record.update(pending_commit=target['commit_id'],pending_operation=target.get('plan_id'))
            atomic_json(marker,record)
        old_tree=git(tree,['rev-parse',old_commit+'^{tree}']).stdout.strip()
        if index not in (old_tree,new_tree): fail('Review worktree index is in an unknown state','needs_recovery')
        if mode=='finish' and index==old_tree and old_tree!=new_tree: move_worktree(tree,old_commit,target['commit_id'])
        if mode=='rollback' and target['expected_review'] is not None and index==new_tree and old_tree!=new_tree: move_worktree(tree,target['commit_id'],target['expected_review'])
        if mode=='rollback' and target['expected_review'] is None:
            if index==new_tree:
                require_clean_worktree(tree,target['commit_id'])
                git(tree,['update-ref','--no-deref','HEAD',target['commit_id'],old_commit])
            elif head.returncode==0:
                fail('Bootstrap worktree index differs from its branch','needs_recovery')
        retain=retention_ref(ctx,target)
        if retain in (target['development_ref'],target['review_ref']): fail('Retention ref collides with configured ref','invalid_context')
        existing=ref_value(root,retain)
        review=ref_value(root,target['review_ref']); old=target['expected_review']; new=target['commit_id']
        if mode=='finish':
            if direct_commit(root,target['development_ref'])!=new: fail('Development ref changed since preview','stale_plan')
            verify(target['development_ref'],new)
            if review==old and old!=new:
                commands.append(f"update {target['review_ref']} {new} {old}" if old else f"create {target['review_ref']} {new}"); new_count+=1
            elif review==new:
                verify(target['review_ref'],new)
            else: fail('Review ref has unexpected value','needs_recovery')
            if existing is None: commands.append(f'create {retain} {new}'); new_count+=1
            elif existing==new: verify(retain,new)
            else: fail('Retention ref has unexpected value','needs_recovery')
        else:
            if review==new and old!=new:
                commands.append(f"update {target['review_ref']} {old} {new}" if old else f"delete {target['review_ref']} {new}"); new_count+=1
            elif review==old:
                if old: verify(target['review_ref'],old)
                else: verify(target['review_ref'],'0'*len(new))
            else: fail('Review ref has unexpected value','needs_recovery')
    commands.extend(['prepare','commit'])
    git(root,['update-ref','--no-deref','--stdin'],data=('\n'.join(commands)+'\n').encode('utf-8'))
    if mode=='finish':
        for target in group:
            tree=owned_worktree(ctx,target)
            head=git(tree,['symbolic-ref','-q','HEAD'],allowed=(0,1))
            if head.returncode:
                if target['expected_review'] is not None: fail('Review worktree unexpectedly detached','needs_recovery')
                git(tree,['symbolic-ref','HEAD',target['review_ref']])
            elif head.stdout.decode().strip()!=target['review_ref']: fail('Review worktree branch mismatch','needs_recovery')
            require_clean_worktree(tree,target['commit_id'])
            if old_is_bootstrap(target):
                marker=worktree_marker(ctx,target); record=load_json(marker); record.update(provision_commit=target['commit_id'],operation_id=target.get('plan_id'));record.pop('pending_commit',None);record.pop('pending_operation',None);atomic_json(marker,record)
    else:
        for target in group:
            if old_is_bootstrap(target):
                tree=owned_worktree(ctx,target); commit=git(tree,['rev-parse','--verify','HEAD^{commit}']).stdout.decode('ascii').strip()
                marker=worktree_marker(ctx,target); record=load_json(marker); record.update(provision_commit=commit,operation_id=target.get('plan_id'));record.pop('pending_commit',None);record.pop('pending_operation',None);atomic_json(marker,record)
    return new_count

def verify_final_targets(ctx,targets):
    for target in targets:
        require_not_checked_out(ctx,target)
        if ref_value(target['root'],target['review_ref'])!=target['commit_id']:
            fail('Review ref changed during advance','needs_recovery')
        if ref_value(target['root'],retention_ref(ctx,target))!=target['commit_id']:
            fail('Retention ref changed during advance','needs_recovery')
        if direct_commit(target['root'],target['development_ref'])!=target['commit_id']:
            fail('Development ref changed during advance','needs_recovery')
        tree=owned_worktree(ctx,target)
        head=git(tree,['symbolic-ref','-q','HEAD'],allowed=(0,1))
        if head.returncode or head.stdout.decode().strip()!=target['review_ref']:
            fail('Review worktree branch changed during advance','needs_recovery')
        require_clean_worktree(tree,target['commit_id'])

def remove_intent(ctx):
    path=intent_path(ctx)
    if path.exists():
        path.unlink(); fd=os.open(path.parent,os.O_RDONLY)
        try: os.fsync(fd)
        finally: os.close(fd)

def commit_plan(con,plan,actor):
    if not isinstance(actor,str): fail('Invalid actor')
    current=current_baseline(con)
    if (current['id'] if current else None)!=plan['baseline'] or (current['revision'] if current else None)!=plan['revision']:
        fail('Review state changed; reload before advancing','stale_revision')
    vid=plan['vector_id']; targets=plan['targets']; commit=targets[0]['commit_id'] if len(targets)==1 else vid
    con.execute('BEGIN IMMEDIATE')
    try:
        fresh=current_baseline(con)
        if (fresh['id'] if fresh else None)!=plan['baseline'] or (fresh['revision'] if fresh else None)!=plan['revision']:
            fail('Review state changed; reload before advancing','stale_revision')
        sid=con.execute('INSERT INTO baselines(commit_id,vector_id,vector_json) VALUES(?,?,?)',(commit,vid,canonical(targets))).lastrowid
        for target in targets:
            con.execute('INSERT INTO baseline_sources(baseline,source_id,repository_id,commit_id,object_format,scope_json,review_ref,root) VALUES(?,?,?,?,?,?,?,?)',(sid,*[target[k] for k in ('source_id','repository_id','commit_id','object_format','scope_json','review_ref','root')]))
        for item in plan['files']:
            path=item['path']; con.execute('INSERT INTO files(baseline,path,blob,eligible,units_cached,source_id,repo_path,line_count,language,notice) VALUES(?,?,?,?,1,?,?,?,?,?)',(sid,path,item['blob'],canonical(item['eligible']),item['source_id'],item['repo_path'],item['line_count'],item['language'],item['notice']))
            for n,origins in item.get('pending',{}).items():
                unique=list({canonical(origin):origin for origin in origins}.values())
                item['pending'][n]=unique
                con.execute('INSERT INTO pending_evidence(baseline,path,line,origins) VALUES(?,?,?,?)',(sid,path,int(n),canonical(unique)))
            for n,kind in item['marks'].items(): con.execute('INSERT INTO marks(baseline,path,line,kind) VALUES(?,?,?,?)',(sid,path,int(n),kind))
            if item['flag']: con.execute('INSERT INTO flags(baseline,path) VALUES(?,?)',(sid,path))
            for entry in item['staged']: con.execute('INSERT INTO staged_ranges(baseline,path,start,end,actor,note) VALUES(?,?,?,?,?,?)',(sid,path,entry['start'],entry['end'],entry['actor'],entry['note']))
            for unit in item['units']:
                con.execute('INSERT INTO units(baseline,path,ord,parent,kind,name,owner,visibility,start,end,lines,doc,header,body) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(sid,path,unit['ord'],unit['parent'],unit['kind'],unit['name'],unit['owner'],unit['visibility'],unit['start'],unit['end'],canonical(unit['lines']),unit['doc'],unit['header'],unit['body']))
        con.execute("INSERT INTO events(baseline,path,kind,actor,note) VALUES(?,?,?,?,?)",(sid,'','advance',actor,f'plan: {plan["plan_id"]}'))
        for entry in plan.get('reopened',[]):
            con.execute("INSERT INTO events(baseline,path,kind,actor,note) VALUES(?,?,?,?,?)",(sid,entry['path'],'reopened',actor,str(entry['count'])))
        highlights=[{'file':item['path'],'start':int(line),'end':int(line),'origins':origins} for item in plan['files'] for line,origins in item.get('pending',{}).items()]
        summary={'newly_reopened':sum(entry['count'] for entry in plan.get('reopened',[])),'outstanding_carried':sum(any(origin.get('baseline')!=plan['baseline'] for origin in item['origins']) for item in highlights),'outstanding':len(highlights),'deleted':len(plan.get('deleted',[]))}
        payload={'highlights':highlights,'deleted':plan.get('deleted',[]),'reopened':summary}
        con.execute('INSERT INTO highlight_sets(id,baseline,payload) VALUES(?,?,?)',(plan['plan_id'],sid,canonical(payload)))
        con.execute('INSERT INTO applied_plans(plan_id,baseline) VALUES(?,?)',(plan['plan_id'],sid)); con.commit()
        return {'baseline':sid,'commit_id':commit,'vector_id':vid,'vector':len(targets)>1,'noop':False,'plan_id':plan['plan_id'],'highlight_id':plan['plan_id'],'reopened':summary}
    except BaseException:
        con.rollback(); raise

def already_applied(con,plan_id):
    row=con.execute('SELECT baseline FROM applied_plans WHERE plan_id=?',(plan_id,)).fetchone()
    if not row: return None
    baseline=con.execute('SELECT * FROM baselines WHERE id=?',(row['baseline'],)).fetchone()
    sources=source_vector(con,row['baseline'])
    payload=con.execute('SELECT payload FROM highlight_sets WHERE id=?',(plan_id,)).fetchone()
    return {'baseline':baseline['id'],'commit_id':baseline['commit_id'],'vector_id':baseline['vector_id'],'vector':len(sources)>1,'noop':False,'plan_id':plan_id,'highlight_id':plan_id,'reopened':json.loads(payload['payload'])['reopened'] if payload else {}}

def advance_apply(ctx,x):
    assert_identity(ctx,x); plan_id=valid_plan_id(x.get('plan_id'))
    with project_lock(ctx):
        receipt=state_dir(ctx,'operations')/(plan_id+'.json')
        con=open_existing(ctx,write=True)
        try:
            if receipt.exists():
                saved=load_json(receipt)
                if saved.get('project_id')!=ctx['project_id'] or saved.get('ledger_id')!=ctx['ledger_id']: fail('Operation identity mismatch','ledger_mismatch')
                return saved['result']
            if con:
                result=already_applied(con,plan_id)
                if result:
                    ensure_registration(ctx,initialized=True)
                    if intent_path(ctx).exists() and load_json(intent_path(ctx)).get('plan_id')==plan_id: remove_intent(ctx)
                    return result
            if intent_path(ctx).exists(): fail('An advance requires recovery','needs_recovery')
            plan=read_plan(ctx,plan_id); current=current_baseline(con); require_revision(current,x)
            if current: require_owned_refs(ctx,con,current['id'])
            if x.get('baseline')!=plan['baseline'] or x.get('revision')!=plan['revision']: fail('Preview is stale','stale_revision')
            actor=x.get('actor','')
            if not isinstance(actor,str): fail('Invalid actor')
            if plan['noop']:
                for target in plan['targets']:
                    if direct_commit(target['root'],target['development_ref'])!=target['commit_id'] or ref_value(target['root'],target['review_ref'])!=target['expected_review']:
                        fail('Refs changed since preview','stale_plan')
                current=current_baseline(con)
                result={'baseline':current['id'],'commit_id':current['commit_id'],'vector_id':current['vector_id'],'vector':len(plan['targets'])>1,'noop':True,'plan_id':plan_id}
                atomic_json(receipt,{'project_id':ctx['project_id'],'ledger_id':ctx['ledger_id'],'result':result})
                return result
            ensure_registration(ctx)
            if con is None: con=db_open(ctx,write=True,create=True)
            intent={'plan_id':plan_id,'actor':actor,'project_id':ctx['project_id'],'ledger_id':ctx['ledger_id'],'config_digest':ctx['config_digest'],'phase':'prepared'}
            atomic_json(intent_path(ctx),intent)
            for group in group_targets(plan['targets']): update_group(ctx,group,'finish')
            verify_final_targets(ctx,plan['targets'])
            result=commit_plan(con,plan,actor)
            ensure_registration(ctx,initialized=True); remove_intent(ctx)
            return result
        finally:
            if con: con.close()

def recover(ctx,x):
    assert_identity(ctx,x); plan_id=valid_plan_id(x.get('plan_id')); mode=x.get('mode')
    if mode not in ('finish','rollback'): fail('Recovery mode must be finish or rollback')
    with project_lock(ctx):
        if not intent_path(ctx).exists(): fail('No pending advance','invalid_plan')
        intent=load_json(intent_path(ctx))
        if intent.get('plan_id')!=plan_id or intent.get('project_id')!=ctx['project_id'] or intent.get('ledger_id')!=ctx['ledger_id'] or intent.get('config_digest')!=ctx['config_digest']:
            fail('Recovery intent does not match current configuration','invalid_plan')
        plan=read_plan(ctx,plan_id); con=open_existing(ctx,write=True)
        if con is None: fail('Recovery ledger is missing','ledger_missing')
        try:
            existing=already_applied(con,plan_id)
            if existing:
                if mode=='rollback': fail('Published baseline cannot be rolled back through recovery','needs_recovery')
                ensure_registration(ctx,initialized=True); remove_intent(ctx); return existing
            current=current_baseline(con)
            if (current['id'] if current else None)!=plan['baseline'] or (current['revision'] if current else None)!=plan['revision']:
                fail('Review state changed during recovery','needs_recovery')
            for group in group_targets(plan['targets']): update_group(ctx,group,mode)
            if mode=='rollback': remove_intent(ctx); return {'plan_id':plan_id,'status':'rolled_back'}
            verify_final_targets(ctx,plan['targets'])
            result=commit_plan(con,plan,intent['actor']); ensure_registration(ctx,initialized=True); remove_intent(ctx); return result
        finally: con.close()

def source_for_file(ctx,con,row):
    source=con.execute('SELECT * FROM baseline_sources WHERE baseline=? AND source_id=?',(row['baseline'],row['source_id'])).fetchone()
    if not source: fail('File source metadata is missing','ledger_mismatch')
    active=source_map(ctx).get(row['source_id'])
    if active and active['repository_id']==source['repository_id']: root=active['root']
    else: root=source['root']
    return source,root

def file_record(con,baseline,path):
    row=con.execute('SELECT * FROM files WHERE baseline=? AND path=?',(baseline,path)).fetchone()
    if not row: fail('File not found in baseline','not_found')
    return row

def read_file(ctx,x):
    con=open_existing(ctx)
    if not con: fail('No baseline exists','not_found')
    try:
        current=current_baseline(con)
        if not current: fail('No baseline exists','not_found')
        sid=x.get('baseline',current['id']); row=file_record(con,sid,x.get('path'))
        source,root=source_for_file(ctx,con,row); content=git_blob(root,row['blob']).decode('utf-8','strict'); previous=None
        old=con.execute('SELECT MAX(id) AS id FROM baselines WHERE id<?',(sid,)).fetchone()['id']
        if old:
            previous_source=con.execute('SELECT * FROM baseline_sources WHERE baseline=? AND source_id=?',(old,row['source_id'])).fetchone()
            if previous_source and previous_source['repository_id']==source['repository_id']:
                oldpath=row['repo_path']
                if previous_source['commit_id']!=source['commit_id']:
                    oldpath=rename_map(root,previous_source['commit_id'],source['commit_id']).get(oldpath,oldpath)
                oldfile=con.execute('SELECT * FROM files WHERE baseline=? AND source_id=? AND repo_path=?',(old,row['source_id'],oldpath)).fetchone()
                if oldfile:
                    oldtext=git_blob(root,oldfile['blob']).decode('utf-8','strict')
                    if oldtext!=content: previous=oldtext
        marks={r['line']:r['kind'] for r in con.execute('SELECT line,kind FROM marks WHERE baseline=? AND path=?',(sid,row['path']))}
        return {'previous':previous,'content':content,'eligible':json.loads(row['eligible']),'marks':{str(k):v for k,v in marks.items()},'units':rust.present_units(load_units(con,sid,row['path'],ctx),marks),'history':[dict(r) for r in con.execute('SELECT * FROM events WHERE path=? ORDER BY id DESC LIMIT 30',(row['path'],))],'source_id':row['source_id'],'repository_id':source['repository_id'],'repo_path':row['repo_path'],'commit_id':source['commit_id'],'blob_id':row['blob'],'line_count':row['line_count'],'language':row['language'],'notice':row['notice']}
    finally: con.close()

def actor_note(x):
    actor=x.get('actor',''); note=x.get('note','')
    if not isinstance(actor,str) or not actor.strip() or not isinstance(note,str): fail('Actor and note are invalid')
    return actor,note

def selected_units(ctx,con,sid,row,x):
    if x.get('unit') is not None and x.get('units') is not None: fail('Specify unit or units, not both')
    ords=rust._unit_ords(x)
    if ords is None and x.get('unit') is not None: ords=[rust._parse_ord(x['unit'])]
    if ords is None: return None
    byord={u['ord']:u for u in load_units(con,sid,row['path'],ctx)}; chosen=[]; valid=set(json.loads(row['eligible']))
    for n in ords:
        if n not in byord: fail('Unit not found')
        unit=byord[n]
        if not unit['lines'] or any(line not in valid for line in unit['lines']): fail('No eligible code lines selected')
        chosen.append(unit)
    return chosen

def integer_input(value):
    if type(value) is int: return value
    if isinstance(value,str) and re.fullmatch(r'[0-9]+',value): return int(value)
    fail('Invalid integer')

def chosen_scope(ctx,con,sid,row,x):
    units=selected_units(ctx,con,sid,row,x)
    if units is not None:
        return sorted({line for unit in units for line in unit['lines']}),units
    try: start=integer_input(x['start']); end=integer_input(x['end'])
    except (KeyError,TypeError,ValueError): fail('Invalid line range')
    if start<1 or end<start or end>row['line_count']: fail('Invalid line range')
    lines=[n for n in json.loads(row['eligible']) if start<=n<=end]
    if not lines: fail('No eligible code lines selected')
    return lines,None

def clear_selected_staging(con, sid, row, lines, actor, note):
    """Subtract eligible selected lines, retaining unrelated queue provenance.

    The caller holds the revision-checked write transaction. Untouched rows are
    not rewritten; a surviving fragment retains the original queue ID.
    """
    selected = sorted(set(lines))
    eligible = sorted(json.loads(row['eligible']))
    entries = con.execute(
        'SELECT * FROM staged_ranges WHERE baseline=? AND path=? AND end>=? AND start<=? ORDER BY id',
        (sid, row['path'], selected[0], selected[-1]),
    ).fetchall()
    removed = set()
    for entry in entries:
        cuts = selected[bisect_left(selected, entry['start']):bisect_right(selected, entry['end'])]
        if not cuts:
            continue
        removed.update(cuts)
        cursor = entry['start']
        fragments = []
        for start, end in rust.contiguous(cuts):
            if cursor < start:
                fragments.append((cursor, start - 1))
            cursor = end + 1
        if cursor <= entry['end']:
            fragments.append((cursor, entry['end']))
        # Never leave a queue fragment that stage_commit cannot review.
        fragments = [
            (start, end) for start, end in fragments
            if (index := bisect_left(eligible, start)) < len(eligible) and eligible[index] <= end
        ]
        if fragments:
            con.execute('UPDATE staged_ranges SET start=?,end=? WHERE id=?', (*fragments[0], entry['id']))
            for start, end in fragments[1:]:
                con.execute(
                    'INSERT INTO staged_ranges(baseline,path,start,end,actor,note,created) VALUES(?,?,?,?,?,?,?)',
                    (sid, row['path'], start, end, entry['actor'], entry['note'], entry['created']),
                )
        else:
            con.execute('DELETE FROM staged_ranges WHERE id=?', (entry['id'],))
        detail = (
            f"Removed staging #{entry['id']} (lines {entry['start']}–{entry['end']}), "
            f"originally recorded by {entry['actor']} at {entry['created']}."
        )
        if entry['note']:
            detail += '\nOriginal staging note:\n' + entry['note']
        if note:
            detail += '\nAction note:\n' + note
        for start, end in rust.contiguous(cuts):
            con.execute(
                'INSERT INTO events(baseline,path,start,end,kind,actor,note) VALUES(?,?,?,?,?,?,?)',
                (sid, row['path'], start, end, 'unstaged', actor, detail),
            )
    return len(removed)

def mutation(ctx,action,x):
    assert_identity(ctx,x)
    with project_lock(ctx):
        if intent_path(ctx).exists(): fail('An advance requires recovery','needs_recovery')
        con=open_existing(ctx,write=True)
        if not con: fail('No baseline exists','not_found')
        try:
            con.execute('BEGIN IMMEDIATE'); current=current_baseline(con); require_revision(current,x)
            if not current: fail('No baseline exists','not_found')
            require_owned_refs(ctx,con,current['id'])
            sid=current['id']; path=x.get('path')
            if action in ('mark','stage_add'):
                row=file_record(con,sid,path); lines,units=chosen_scope(ctx,con,sid,row,x); actor,note=actor_note(x)
                if action=='mark':
                    kind=x.get('kind')
                    if kind not in ('human','agent','deferred','pending'): fail('Invalid review action')
                    clear_staging = x.get('clear_staging', False)
                    if type(clear_staging) is not bool or (clear_staging and kind != 'pending'):
                        fail('clear_staging must be a boolean and is only supported for pending review')
                    unstaged_lines = clear_selected_staging(con, sid, row, lines, actor, note) if clear_staging else 0
                    for n in lines:
                        con.execute('DELETE FROM marks WHERE baseline=? AND path=? AND line=?',(sid,path,n))
                        if kind!='pending': con.execute('INSERT INTO marks(baseline,path,line,kind) VALUES(?,?,?,?)',(sid,path,n,kind))
                    if units:
                        for u in units: con.execute('INSERT INTO events(baseline,path,start,end,kind,actor,note) VALUES(?,?,?,?,?,?,?)',(sid,path,min(u['lines']),max(u['lines']),kind,actor,rust.signature_note(u['kind'],u['name'],note)))
                    else: con.execute('INSERT INTO events(baseline,path,start,end,kind,actor,note) VALUES(?,?,?,?,?,?,?)',(sid,path,int(x['start']),int(x['end']),kind,actor,note))
                    result={'marked':len(lines)}
                    if clear_staging: result['unstaged_lines']=unstaged_lines
                    if units: result['units']=len(units)
                else:
                    ranges=rust.contiguous(lines) if units else [(int(x['start']),int(x['end']))]; ids=[]
                    for start,end in ranges:
                        owners=[unit for unit in units if any(start<=line<=end for line in unit['lines'])] if units else []
                        entry_note=rust._range_note(owners,note) if owners else note
                        ids.append(con.execute('INSERT INTO staged_ranges(baseline,path,start,end,actor,note) VALUES(?,?,?,?,?,?)',(sid,path,start,end,actor,entry_note)).lastrowid)
                    result={'id':ids[0]}
                    if units: result.update(ids=ids,ranges=len(ids),lines=len(lines))
            elif action=='context':
                actor,note=actor_note(x); file_record(con,sid,path)
                if not con.execute('DELETE FROM flags WHERE baseline=? AND path=?',(sid,path)).rowcount: fail('No context check is pending')
                con.execute("INSERT INTO events(baseline,path,kind,actor,note) VALUES(?,?,?,?,?)",(sid,path,'context checked',actor,note)); result={'ok':True}
            elif action=='context_all':
                actor,note=actor_note(x); paths=x.get('paths')
                if not isinstance(paths,list) or not paths or any(not isinstance(p,str) or not p for p in paths) or len(set(paths))!=len(paths): fail('Invalid context-check paths')
                flagged={r['path'] for r in con.execute('SELECT path FROM flags WHERE baseline=?',(sid,))}
                if set(paths)!=flagged: fail('Context flags changed; reload before marking','stale_revision')
                for p in sorted(paths):
                    con.execute('DELETE FROM flags WHERE baseline=? AND path=?',(sid,p)); con.execute("INSERT INTO events(baseline,path,kind,actor,note) VALUES(?,?,?,?,?)",(sid,p,'context checked',actor,note))
                result={'checked':len(paths)}
            elif action=='stage_remove':
                if not con.execute('DELETE FROM staged_ranges WHERE id=?',(integer_input(x.get('id')),)).rowcount: fail('Staged range not found')
                result={'removed':x['id']}
            elif action=='stage_commit':
                entries=con.execute('SELECT * FROM staged_ranges WHERE baseline=? ORDER BY id',(sid,)).fetchall()
                if not entries: fail('No ranges staged for this baseline')
                marked=set()
                for entry in entries:
                    row=file_record(con,sid,entry['path']); valid=[n for n in json.loads(row['eligible']) if entry['start']<=n<=entry['end']]
                    if not valid: fail('Staged range has no eligible lines')
                    for n in valid:
                        con.execute('INSERT OR REPLACE INTO marks(baseline,path,line,kind) VALUES(?,?,?,?)',(sid,entry['path'],n,'human')); marked.add((entry['path'],n))
                    con.execute('INSERT INTO events(baseline,path,start,end,kind,actor,note) VALUES(?,?,?,?,?,?,?)',(sid,entry['path'],entry['start'],entry['end'],'human',entry['actor'],entry['note']))
                con.execute('DELETE FROM staged_ranges WHERE baseline=?',(sid,)); result={'ranges':len(entries),'lines':len(marked)}
            else: fail('Unknown action')
            con.execute('UPDATE baselines SET revision=revision+1 WHERE id=?',(sid,)); con.commit(); return result
        except BaseException:
            con.rollback(); raise
        finally: con.close()

def ensure_dir_nofollow(path):
    path=Path(path).absolute()
    fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY)
    try:
        for part in path.parts[1:]:
            if part in ('','.', '..'): fail('Invalid snapshot path')
            try: os.mkdir(part,0o700,dir_fd=fd)
            except FileExistsError: pass
            child=os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
            os.close(fd); fd=child
        return fd
    except BaseException:
        os.close(fd); raise

def review_roots(ctx,x):
    """Return verified current review worktrees under config then project locks."""
    assert_identity(ctx,x)
    with project_lock(ctx):
        if intent_path(ctx).exists(): fail('An advance requires recovery','needs_recovery')
        con=open_existing(ctx)
        if con is None: fail('No baseline exists','not_found')
        try:
            # Hold one read snapshot through identity and ownership validation.
            con.execute('BEGIN')
            current=current_baseline(con)
            if current is None: fail('No baseline exists','not_found')
            require_revision(current,x)
            schema=con.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()['value']
            if schema!=SCHEMA: fail('Ledger requires explicit offline schema upgrade','upgrade_required')
            sources=source_vector(con,current['id'])
            configured=source_map(ctx)
            if set(configured)!={source['source_id'] for source in sources}:
                fail('Configured review scope changed; update the baseline first','scope_mismatch')
            for source in sources:
                configured_source=configured[source['source_id']]
                candidate=source_metadata(configured_source,source['commit_id'])
                if any(candidate[key]!=source[key] for key in ('repository_id','root','review_ref','scope_json','object_format')):
                    fail('Configured review scope changed; update the baseline first','scope_mismatch')
            require_owned_refs(ctx,con,current['id'])
            roots=[{'source_id':source['source_id'],'repository_id':source['repository_id'],
                    'commit_id':source['commit_id'],'review_ref':source['review_ref'],
                    'path':str(owned_worktree(ctx,source))} for source in sources]
            return {'project_id':ctx['project_id'],'ledger_id':ctx['ledger_id'],
                    'config_digest':ctx['config_digest'],'baseline':current['id'],
                    'revision':current['revision'],'roots':roots}
        finally:
            con.close()


def materialize(ctx,x):
    assert_identity(ctx,x)
    if intent_path(ctx).exists(): fail('An advance requires recovery','needs_recovery')
    con=open_existing(ctx)
    if con is None: fail('No baseline exists','not_found')
    try:
        current=current_baseline(con)
        if not current or x.get('baseline')!=current['id']: fail('Historical baseline has no current review worktree','historical_baseline')
        row=file_record(con,current['id'],x.get('path')); source,root=source_for_file(ctx,con,row)
        require_owned_refs(ctx,con,current['id'])
        repo=Path(row['repo_path'])
        if repo.is_absolute() or not repo.parts or any(part in ('','.','..') for part in repo.parts): fail('Invalid repository path')
        path=worktree_path(ctx,source)
        segments=[ctx['project_id'],ctx['ledger_id'],row['source_id'],*repo.parts]
        return {'path':'/'.join(segments),'relative_segments':segments,'root':'review','worktree_path':str(path),'source_id':row['source_id'],'repository_id':source['repository_id'],'repo_path':row['repo_path'],'commit_id':source['commit_id'],'blob_id':row['blob'],'line_count':row['line_count']}
    finally: con.close()


def highlight_create(ctx,x):
    assert_identity(ctx,x)
    values=x.get('highlights')
    if not isinstance(values,list) or not values: fail('At least one highlight is required')
    if len(canonical(values).encode('utf-8'))>2*1024*1024: fail('Highlight payload exceeds 2 MiB')
    identifier=valid_plan_id(x.get('operation_id') or str(uuid.uuid4()))
    with project_lock(ctx):
        if intent_path(ctx).exists(): fail('An advance requires recovery','needs_recovery')
        con=open_existing(ctx,write=True)
        if not con: fail('No baseline exists','not_found')
        try:
            con.execute('BEGIN IMMEDIATE'); current=current_baseline(con); require_revision(current,x)
            if not current: fail('No baseline exists','not_found')
            require_owned_refs(ctx,con,current['id']); clean=[]
            for entry in values:
                if not isinstance(entry,dict) or set(entry)-{'file','start','end','comment'}: fail('Invalid highlight')
                row=file_record(con,current['id'],entry.get('file')); start=integer_input(entry.get('start')); end=integer_input(entry.get('end',start)); comment=entry.get('comment','')
                if not isinstance(comment,str) or start<1 or end<start or end>row['line_count']: fail('Invalid highlight range or comment')
                clean.append({'file':row['path'],'start':start,'end':end,'comment':comment})
            payload=canonical({'highlights':clean,'deleted':[]}); existing=con.execute('SELECT baseline,payload FROM highlight_sets WHERE id=?',(identifier,)).fetchone()
            if existing and (existing['baseline']!=current['id'] or existing['payload']!=payload): fail('Highlight ID already exists with different contents','identity_mismatch')
            if not existing: con.execute('INSERT INTO highlight_sets(id,baseline,payload) VALUES(?,?,?)',(identifier,current['id'],payload))
            con.commit();return {'id':identifier,'highlight_id':identifier,'baseline':current['id'],'project_id':ctx['project_id'],'ledger_id':ctx['ledger_id'],'commit_id':current['commit_id']}
        except BaseException: con.rollback();raise
        finally:con.close()

def get_highlight(ctx,x):
    identifier=valid_plan_id(x.get('id')); con=open_existing(ctx)
    if not con: fail('Highlight not found','not_found')
    try:
        if con.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()['value'] not in ('3',SCHEMA): fail('Ledger requires explicit offline schema upgrade','upgrade_required')
        row=con.execute('SELECT * FROM highlight_sets WHERE id=?',(identifier,)).fetchone()
        if not row: fail('Highlight not found','not_found')
        baseline=con.execute('SELECT * FROM baselines WHERE id=?',(row['baseline'],)).fetchone()
        return {'id':identifier,'project_id':ctx['project_id'],'ledger_id':ctx['ledger_id'],'baseline':row['baseline'],'commit_id':baseline['commit_id'],**json.loads(row['payload'])}
    finally:con.close()

def annotation_view(con,row):
    item=dict(row)
    source=con.execute('SELECT f.source_id,f.repo_path,f.blob,s.commit_id,b.commit_id AS baseline_commit FROM files f JOIN baseline_sources s ON s.baseline=f.baseline AND s.source_id=f.source_id JOIN baselines b ON b.id=f.baseline WHERE f.baseline=? AND f.path=?',(item['baseline'],item['path'])).fetchone()
    if not source: fail('Annotation anchor is missing','ledger_mismatch')
    item.update(dict(source)); item['blob_id']=item.pop('blob')
    item['ranges']=json.loads(item['ranges']); item['deleted']=bool(item['deleted'])
    item.pop('request_hash',None)
    return item

def annotation_mutation(ctx,action,x):
    """Comments are immutable baseline anchors, never review credit or staging."""
    assert_identity(ctx,x)
    actor,_=actor_note(x)
    if len(actor)>256: fail('Reviewer name is too long')
    with project_lock(ctx):
        if intent_path(ctx).exists(): fail('An advance requires recovery','needs_recovery')
        con=open_existing(ctx,write=True)
        if not con: fail('No baseline exists','not_found')
        try:
            con.execute('BEGIN IMMEDIATE'); current=current_baseline(con)
            if not current: fail('No baseline exists','not_found')
            if action=='annotation_add':
                ident=x.get('client_id')
                if not isinstance(ident,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}',ident): fail('A stable annotation client_id is required')
                imported=x.get('imported',False)
                if type(imported) is not bool: fail('Invalid import flag')
                comment=x.get('comment')
                if not isinstance(comment,str) or (not imported and not comment.strip()) or len(comment.encode('utf-8'))>16384: fail('Annotation must contain 1 to 16384 UTF-8 bytes (imported ranges may be empty)')
                target=integer_input(x.get('target_baseline',x.get('baseline')))
                if target!=x.get('baseline') and not imported: fail('Historical annotations require explicit import')
                payload={key:x.get(key) for key in ('path','start','end','unit','units','import_commit')}
                payload.update(target_baseline=target,imported=imported,actor=actor,comment=comment)
                request_hash=digest(payload)
                prior=con.execute('SELECT * FROM annotations WHERE id=?',(ident,)).fetchone()
                if prior:
                    if prior['request_hash']!=request_hash: fail('Annotation identity was already used with different content','annotation_conflict')
                    return {'annotation':annotation_view(con,prior),'duplicate':True}
            require_revision(current,x)
            require_owned_refs(ctx,con,current['id'])
            if action=='annotation_add':
                row=file_record(con,target,x.get('path'))
                baseline=con.execute('SELECT commit_id FROM baselines WHERE id=?',(target,)).fetchone()
                if imported and (not isinstance(x.get('import_commit'),str) or not x['import_commit'] or x['import_commit']!=baseline['commit_id']):
                    fail('Local draft commit does not match this ledger baseline; export it for manual recovery','annotation_anchor_mismatch')
                if (x.get('unit') is not None or x.get('units') is not None) and ('start' in x or 'end' in x): fail('Specify signature units or a line range, not both')
                units=selected_units(ctx,con,target,row,x)
                if units is not None:
                    selected=sorted({line for unit in units for line in unit['lines']})
                else:
                    try: start=integer_input(x['start']); end=integer_input(x['end'])
                    except (KeyError,TypeError,ValueError): fail('Invalid line range')
                    if start<1 or end<start or end>row['line_count']: fail('Invalid line range')
                    selected=list(range(start,end+1))
                if not selected: fail('Select code to annotate')
                ranges=[]
                for line in selected:
                    if ranges and line==ranges[-1][1]+1: ranges[-1][1]=line
                    else: ranges.append([line,line])
                _,root=source_for_file(ctx,con,row)
                _,content=split_lines(git_blob(root,row['blob']))
                excerpt='\n'.join(f'{line}: {content[line-1]}' for line in selected)
                encoded=excerpt.encode('utf-8')
                if len(encoded)>65536: excerpt=encoded[:65536].decode('utf-8','ignore')+'\n[Preview truncated; original ranges remain intact]'
                con.execute('INSERT INTO annotations(id,baseline,path,ranges,actor,comment,excerpt,request_hash) VALUES(?,?,?,?,?,?,?,?)',(ident,target,row['path'],canonical(ranges),actor,comment,excerpt,request_hash))
                kind='imported' if imported else 'created'
            else:
                ident=x.get('id')
                if not isinstance(ident,str): fail('Invalid annotation identity')
                prior=con.execute('SELECT * FROM annotations WHERE id=? AND deleted=0',(ident,)).fetchone()
                if not prior: fail('Annotation not found','not_found')
                if type(x.get('version')) is not int or x['version']!=prior['version']: fail('Annotation changed; reload before editing','annotation_conflict')
                if action=='annotation_update':
                    comment=x.get('comment')
                    if not isinstance(comment,str) or not comment.strip() or len(comment.encode('utf-8'))>16384: fail('Annotation must contain 1 to 16384 UTF-8 bytes')
                    con.execute('UPDATE annotations SET comment=?,version=version+1,updated=CURRENT_TIMESTAMP WHERE id=?',(comment,ident))
                    kind='edited'
                else:
                    con.execute('UPDATE annotations SET deleted=1,version=version+1,updated=CURRENT_TIMESTAMP WHERE id=?',(ident,))
                    kind='removed'
            saved=annotation_view(con,con.execute('SELECT * FROM annotations WHERE id=?',(ident,)).fetchone())
            con.execute('INSERT INTO annotation_events(annotation_id,kind,actor,payload) VALUES(?,?,?,?)',(ident,kind,actor,canonical(saved)))
            con.execute('UPDATE baselines SET revision=revision+1 WHERE id=?',(current['id'],))
            con.commit()
            return {'annotation':saved}
        except BaseException:
            con.rollback(); raise
        finally: con.close()

def upgrade_schema(ctx,x):
    assert_identity(ctx,x)
    backup=x.get('backup')
    if not isinstance(backup,str) or not Path(backup).is_absolute(): fail('An absolute exclusive backup path is required')
    backup=Path(backup)
    with project_lock(ctx):
        if intent_path(ctx).exists(): fail('Recover pending advance before upgrade','needs_recovery')
        con=open_existing(ctx)
        if not con: fail('No ledger to upgrade','not_found')
        try:
            schema=con.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()['value']
            if schema not in ('2','3'): fail('Ledger does not require upgrade')
            current=current_baseline(con); sources=source_vector(con,current['id']) if current else []
            if any(not row['review_ref'].startswith('refs/heads/') for row in con.execute('SELECT review_ref FROM baseline_sources')):
                fail('Explicit hidden-ref migration is required before upgrade','invalid_ref')
            for source in sources:
                if not source['review_ref'].startswith('refs/heads/'): fail('Explicit hidden-ref migration is required before upgrade','invalid_ref')
                require_not_checked_out(ctx,source)
                if ref_value(source['root'],source['review_ref'])!=source['commit_id']: fail('Review ref differs from baseline','ref_mismatch')
            if backup.resolve()==Path(ctx['ledger_path']).resolve(): fail('Backup cannot replace ledger')
            backup.parent.mkdir(parents=True,exist_ok=True)
            fd=os.open(backup,os.O_CREAT|os.O_EXCL|os.O_WRONLY,0o600);os.close(fd)
            target=sqlite3.connect(backup)
            try: con.backup(target)
            finally: target.close()
        finally: con.close()
        for source in sources if schema=='2' else []:
            target={**source,'expected_review':None}; tree=provision_worktree(ctx,target)
            require_clean_worktree(tree,source['commit_id'])
            head=git(tree,['symbolic-ref','-q','HEAD'],allowed=(0,1))
            if head.returncode: git(tree,['symbolic-ref','HEAD',source['review_ref']])
            elif head.stdout.decode().strip()!=source['review_ref']: fail('Review worktree branch mismatch','needs_recovery')
        con=sqlite3.connect(ctx['ledger_path'],timeout=30)
        try:
            with con:
                con.execute('BEGIN IMMEDIATE')
                if con.execute("SELECT value FROM metadata WHERE key='schema'").fetchone()[0]!=schema:
                    fail('Ledger schema changed during upgrade','ledger_mismatch')
                if schema=='2':
                    con.execute('CREATE TABLE highlight_sets(id TEXT PRIMARY KEY,baseline INTEGER NOT NULL,payload TEXT NOT NULL,created TEXT DEFAULT CURRENT_TIMESTAMP,FOREIGN KEY(baseline) REFERENCES baselines(id))')
                    con.execute('CREATE TABLE pending_evidence(baseline INTEGER NOT NULL,path TEXT NOT NULL,line INTEGER NOT NULL,origins TEXT NOT NULL,PRIMARY KEY(baseline,path,line))')
                for statement in ANNOTATION_SQL: con.execute(statement)
                con.execute("UPDATE metadata SET value=? WHERE key='schema'",(SCHEMA,))
        finally: con.close()
        return {'upgraded':True,'backup_path':str(backup),'schema':SCHEMA}

def dispatch(action,x):
    ctx=require_context(x)
    if action=='status': return show_status(ctx)
    if action=='upgrade': return upgrade_schema(ctx,x)
    if action in ('annotation_add','annotation_update','annotation_remove'): return annotation_mutation(ctx,action,x)
    if action=='highlight_create': return highlight_create(ctx,x)
    if action=='highlight': return get_highlight(ctx,x)
    if action=='file': return read_file(ctx,x)
    if action=='operation_status': return operation_status(ctx,x)
    if action=='bindings': return bindings(ctx)
    if action=='advance_preview': return make_preview(ctx,x)
    if action=='advance': return advance_apply(ctx,x)
    if action=='recover': return recover(ctx,x)
    if action=='review_roots': return review_roots(ctx,x)
    if action=='materialize':
        with project_lock(ctx): return materialize(ctx,x)
    if action in ('context','context_all'): fail('Context checks are no longer supported','unsupported')
    if action in ('mark','stage_add','stage_remove','stage_commit'): return mutation(ctx,action,x)
    fail('Unknown action')

def main(action,x):
    # All installed config writes and review mutations share one kernel lock.
    # It releases on process death; a surviving engine retains its own lock.
    reads=('status','file','operation_status','bindings','highlight')
    filename=x.get('filename') if action=='config_save' else x.get('_context',{}).get('config_path')
    if action=='review_roots' and not filename: fail('Configuration path is required','invalid_context')
    if action not in reads and filename:
        lock=Path(filename+'.lock'); lock.parent.mkdir(parents=True,exist_ok=True,mode=0o700)
        with open(lock,'a+b') as handle:
            os.chmod(lock,0o600)
            fcntl.flock(handle,fcntl.LOCK_EX)
            if action=='config_save':
                env={**os.environ,'REVIEW_TRACKER_CONFIG_LOCK':str(Path(filename).resolve())}
                proc=subprocess.run([x['node'],x['runner']],input=json.dumps(x),text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE,env=env,pass_fds=(handle.fileno(),))
                if proc.returncode: fail(proc.stderr.strip() or 'Configuration save failed','config_error')
                return json.loads(proc.stdout)
            ctx=x['_context']
            if hashlib.sha256(Path(filename).read_bytes()).hexdigest()!=ctx['config_digest']:
                fail('Configuration changed; reload before writing','stale_config')
            return dispatch(action,x)
    if action=='config_save': fail('Configuration path is required')
    return dispatch(action,x)

if __name__=='__main__':
    try:
        if len(sys.argv)!=2: fail('Action is required')
        value=main(sys.argv[1],json.load(sys.stdin))
        print(json.dumps(value,ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({'error':str(exc),'code':getattr(exc,'code','internal')},ensure_ascii=False),file=sys.stderr)
        sys.exit(1)
